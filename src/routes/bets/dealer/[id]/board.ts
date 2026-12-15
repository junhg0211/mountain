import type { Area, Design } from '$lib/economy/dealer';
export function download(d: Design) {
	const link = document.createElement('a');
	link.href = URL.createObjectURL(new Blob([JSON.stringify(d)], { type: 'application/json' }));
	link.download = d.title + '.mountain';
	link.click();
	setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
export async function background(file: File) {
	const svgFile = /\.svg$/i.test(file.name) || file.type === 'image/svg+xml';
	const jpegFile = /\.jpe?g$/i.test(file.name) || file.type === 'image/jpeg';
	if (!svgFile && !jpegFile) throw Error('배경은 SVG 또는 JPEG 파일이어야 합니다.');
	if (file.size > (svgFile ? 262144 : 1048576))
		throw Error(
			svgFile ? '배경 SVG는 256 KiB 이하여야 합니다.' : '배경 JPEG는 1 MiB 이하여야 합니다.'
		);
	if (svgFile) {
		const svg = readSvg(await file.text());
		const box = svg.viewBox.baseVal;
		const width = box.width > 0 ? Math.min(2048, Math.round(box.width)) : svg.width.baseVal.value;
		const height =
			box.width > 0 && box.height > 0
				? Math.round((width * box.height) / box.width)
				: svg.height.baseVal.value;
		if (
			!Number.isInteger(width) ||
			!Number.isInteger(height) ||
			height <= 0 ||
			width > 2048 ||
			width < height ||
			width > 2 * height
		)
			throw Error(`배경(${width}×${height})의 가로세로 비율은 1:1~2:1이어야 합니다.`);
		// Keep the artwork as vector data and give percentage-sized exports an explicit viewport.
		svg.setAttribute('width', String(width));
		svg.setAttribute('height', String(height));
		const bytes = new TextEncoder().encode(new XMLSerializer().serializeToString(svg));
		if (bytes.length > 262144) throw Error('크기 정보를 추가한 배경 SVG가 256 KiB를 초과합니다.');
		const data = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');
		return { width, height, image: 'data:image/svg+xml;base64,' + btoa(data), areas: [] };
	}
	const img = new Image();
	img.src = URL.createObjectURL(new Blob([file], { type: 'image/jpeg' }));
	try {
		await img.decode().catch(() => {
			throw Error('JPEG 이미지를 읽을 수 없습니다.');
		});
		const width = img.naturalWidth,
			height = img.naturalHeight;
		if (width > 2048 || width < height || width > 2 * height)
			throw Error(`배경(${width}×${height})은 가로 2048px 이하, 비율 1:1~2:1이어야 합니다.`);
		const c = document.createElement('canvas');
		c.width = width;
		c.height = height;
		const ctx = c.getContext('2d')!;
		ctx.fillStyle = '#161e27';
		ctx.fillRect(0, 0, width, height);
		ctx.drawImage(img, 0, 0, width, height);
		for (const q of [0.9, 0.75, 0.55, 0.35]) {
			const image = c.toDataURL('image/jpeg', q);
			if (image.length < 360000) return { width, height, image, areas: [] };
		}
		throw Error('압축한 배경 JPEG가 설계 파일에 넣을 수 있는 크기를 초과합니다.');
	} finally {
		URL.revokeObjectURL(img.src);
	}
}
function readSvg(source: string): SVGSVGElement {
	const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
	if (!(doc.documentElement instanceof SVGSVGElement))
		throw Error('올바른 SVG 문서를 읽을 수 없습니다.');
	return doc.documentElement;
}

function areaMatrix(el: Element) {
	let matrix = new DOMMatrix();
	for (let node: Element | null = el; node; node = node.parentElement) {
		if (!node.hasAttribute('transform')) continue;
		if (!(node instanceof SVGGraphicsElement)) throw Error();
		const transforms = node.transform.baseVal;
		if (!transforms.numberOfItems) throw Error();
		for (let i = transforms.numberOfItems - 1; i >= 0; i--) {
			const { a, b, c, d, e, f } = transforms.getItem(i).matrix;
			matrix = new DOMMatrix([a, b, c, d, e, f]).multiply(matrix);
		}
	}
	return matrix;
}
export async function layout(file: File, d: Design) {
	if (file.size > 262144) throw Error('클릭 영역 SVG는 256 KiB 이하여야 합니다.');
	const svg = readSvg(await file.text());
	const v = svg.viewBox.baseVal;
	if (!v.width || !v.height || v.x || v.y)
		throw Error('클릭 영역 SVG의 viewBox 원점은 0,0이어야 합니다.');
	if (v.width * d.height !== v.height * d.width)
		throw Error(
			`클릭 영역(${v.width}×${v.height})과 배경(${d.width}×${d.height})의 비율이 달라요.`
		);
	if (svg.querySelector('svg,style,use,image,text,mask'))
		throw Error('클릭 영역에는 도형과 그룹만 사용해 주세요.');
	for (const group of svg.querySelectorAll('[clip-path]')) {
		const reference = /^url\(#([^)]+)\)$/.exec(group.getAttribute('clip-path') ?? '');
		const clip = reference ? svg.getElementById(reference[1]) : null;
		const rect = clip?.firstElementChild;
		if (
			clip?.localName !== 'clipPath' ||
			clip.childElementCount !== 1 ||
			clip.getAttribute('clipPathUnits') === 'objectBoundingBox' ||
			rect?.localName !== 'rect' ||
			rect.hasAttribute('transform') ||
			clip.hasAttribute('transform') ||
			rect.hasAttribute('rx') ||
			rect.hasAttribute('ry')
		)
			throw Error('클릭 영역 SVG는 전체 캔버스 크기의 사각형 클립만 지원합니다.');
		const { a, b, c, d: sy, e, f } = areaMatrix(group);
		const x = Number(rect.getAttribute('x'));
		const y = Number(rect.getAttribute('y'));
		if (
			b !== 0 ||
			c !== 0 ||
			a * x + e !== 0 ||
			sy * y + f !== 0 ||
			a * Number(rect.getAttribute('width')) !== v.width ||
			sy * Number(rect.getAttribute('height')) !== v.height
		)
			throw Error('클립 사각형이 SVG 캔버스 전체와 일치해야 합니다.');
	}
	const inlineFills = new Map<Element, string>();
	const inlineStrokes = new Map<Element, string>();
	for (const el of [svg, ...svg.querySelectorAll('[style]')]) {
		const style = el.getAttribute('style');
		if (!style?.trim()) continue;
		for (const declaration of style.split(';')) {
			const match = /^\s*fill\s*:\s*(.+?)\s*$/i.exec(declaration);
			if (match) inlineFills.set(el, match[1].toLowerCase());
			const stroke = /^\s*stroke\s*:\s*(.+?)\s*$/i.exec(declaration);
			if (stroke) inlineStrokes.set(el, stroke[1].toLowerCase());
			if (/^\s*(clip-path|mask)\s*:/i.test(declaration))
				throw Error('클릭 영역에서 CSS 클립이나 마스크는 지원하지 않습니다.');
			if (/^\s*transform\s*:/i.test(declaration)) throw Error();
		}
	}
	const areas: Area[] = [];
	for (const el of svg.querySelectorAll('path,rect,circle,ellipse,polygon')) {
		if (el.closest('defs,clipPath')) continue;
		let fill = '#000000';
		let stroke = 'none';
		for (let node: Element | null = el; node; node = node.parentElement) {
			const value = inlineFills.get(node) ?? node.getAttribute('fill');
			if (value === null) continue;
			fill = value.trim().toLowerCase();
			break;
		}
		for (let node: Element | null = el; node; node = node.parentElement) {
			const value = inlineStrokes.get(node) ?? node.getAttribute('stroke');
			if (value === null) continue;
			stroke = value.trim().toLowerCase();
			break;
		}
		if (
			(fill === 'none' || fill === 'transparent') &&
			(stroke === 'none' || stroke === 'transparent')
		)
			continue;
		const n = (key: string) => Number(el.getAttribute(key));
		const x = n('x'),
			y = n('y'),
			cx = n('cx'),
			cy = n('cy'),
			rx = n('rx') || n('r'),
			ry = n('ry') || n('r');
		let path = el.getAttribute('d') ?? '';
		if (el.localName === 'rect')
			path = 'M' + x + ' ' + y + 'h' + n('width') + 'v' + n('height') + 'H' + x + 'Z';
		if (['circle', 'ellipse'].includes(el.localName))
			path =
				'M' +
				(cx - rx) +
				' ' +
				cy +
				'a' +
				rx +
				' ' +
				ry +
				' 0 1 0 ' +
				2 * rx +
				' 0a' +
				rx +
				' ' +
				ry +
				' 0 1 0 -' +
				2 * rx +
				' 0Z';
		if (el.localName === 'polygon') path = 'M' + el.getAttribute('points') + 'Z';
		const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
		p.setAttribute('d', path);
		const len = p.getTotalLength();
		if (!len || !Number.isFinite(len)) throw Error();
		const matrix = areaMatrix(el);
		const points = Array.from({ length: 101 }, (_, i) =>
			matrix.transformPoint(p.getPointAtLength((len * i) / 100))
		);
		const mid = (a: number[]) => (Math.min(...a) + Math.max(...a)) / 2;
		areas.push({
			slot: null,
			path,
			x: mid(points.map((a) => a.x)),
			y: mid(points.map((a) => a.y)),
			matrix: matrix.isIdentity
				? undefined
				: [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f]
		});
	}
	if (!areas.length || areas.length > 512)
		throw Error('클릭 영역은 1개 이상, 512개 이하여야 합니다.');
	return { areas, width: v.width, height: v.height };
}

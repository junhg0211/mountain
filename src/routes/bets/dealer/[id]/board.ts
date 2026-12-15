import type { Area, Design } from '$lib/economy/dealer';
export function download(d: Design) {
	const link = document.createElement('a');
	link.href = URL.createObjectURL(new Blob([JSON.stringify(d)], { type: 'application/json' }));
	link.download = d.title + '.mountain';
	link.click();
	setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
export async function background(file: File) {
	if (
		!['image/jpeg', 'image/svg+xml'].includes(file.type) ||
		file.size > (file.type === 'image/jpeg' ? 1048576 : 262144)
	)
		throw Error();
	const img = new Image();
	img.src = URL.createObjectURL(file);
	try {
		await img.decode();
		const width = img.naturalWidth,
			height = img.naturalHeight;
		if (width > 2048 || width < height || width > 2 * height) throw Error();
		const c = document.createElement('canvas');
		c.width = width;
		c.height = height;
		const ctx = c.getContext('2d')!;
		ctx.fillStyle = '#161e27';
		ctx.fillRect(0, 0, width, height);
		ctx.drawImage(img, 0, 0);
		for (const q of [0.9, 0.75, 0.55, 0.35]) {
			const image = c.toDataURL('image/jpeg', q);
			if (image.length < 360000) return { width, height, image, areas: [] };
		}
		throw Error();
	} finally {
		URL.revokeObjectURL(img.src);
	}
}
function solidColor(fill: string) {
	const rgb = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/.exec(fill);
	if (rgb) {
		const channels = rgb.slice(1).map(Number);
		if (channels.some((channel) => channel > 255)) throw Error();
		return '#' + channels.map((channel) => channel.toString(16).padStart(2, '0')).join('');
	}
	if (/^#[a-f0-9]{3}$/.test(fill))
		return '#' + [...fill.slice(1)].map((channel) => channel + channel).join('');
	if (/^#[a-f0-9]{6}$/.test(fill)) return fill;
	throw Error();
}

export async function layout(file: File, d: Design) {
	if (file.size > 262144) throw Error();
	const doc = new DOMParser().parseFromString(await file.text(), 'image/svg+xml');
	const svg = doc.documentElement as unknown as SVGSVGElement;
	const v = svg.viewBox.baseVal;
	if (
		!v.width ||
		v.x ||
		v.y ||
		v.width * d.height !== v.height * d.width ||
		svg.querySelector('style,use,image,transform,text,[transform],mask,clipPath')
	)
		throw Error();
	const inlineFills = new Map<Element, string>();
	for (const el of [svg, ...svg.querySelectorAll('[style]')]) {
		const style = el.getAttribute('style');
		if (!style?.trim()) continue;
		const match = /^\s*fill\s*:\s*([^;]+?)\s*;?\s*$/i.exec(style);
		if (!match) throw Error();
		inlineFills.set(el, match[1].trim().toLowerCase());
	}
	const areas: Area[] = [];
	for (const el of svg.querySelectorAll('path,rect,circle,ellipse,polygon')) {
		let fill = '#000000';
		for (let node: Element | null = el; node; node = node.parentElement) {
			const value = inlineFills.get(node) ?? node.getAttribute('fill');
			if (value === null) continue;
			fill = value.trim().toLowerCase();
			break;
		}
		if (fill === 'none' || fill === 'transparent') continue;
		const color = solidColor(fill);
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
		const points = Array.from({ length: 101 }, (_, i) => p.getPointAtLength((len * i) / 100));
		const mid = (a: number[]) => (Math.min(...a) + Math.max(...a)) / 2;
		areas.push({ color, path, x: mid(points.map((a) => a.x)), y: mid(points.map((a) => a.y)) });
	}
	if (!areas.length || areas.length > 512) throw Error();
	return { areas, width: v.width, height: v.height };
}

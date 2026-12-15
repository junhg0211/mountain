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
		svg.querySelector('style,use,image,transform,text,[transform],[style],mask,clipPath')
	)
		throw Error();
	const areas: Area[] = [];
	for (const el of svg.querySelectorAll('path,rect,circle,ellipse,polygon')) {
		const fill = el.closest('[fill]')?.getAttribute('fill')?.toLowerCase() ?? '#000000';
		if (fill === 'none' || fill === 'transparent') continue;
		const color = fill.length === 4 ? '#' + [...fill.slice(1)].map((a) => a + a).join('') : fill;
		if (!/^#[a-f0-9]{6}$/.test(color)) throw Error();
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

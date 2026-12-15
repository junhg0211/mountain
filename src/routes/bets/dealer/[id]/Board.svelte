<script lang="ts">
	import { areaSlot, type Design } from '$lib/economy/dealer';
	let {
		d,
		click,
		labels = [],
		disabled = [],
		mine = [],
		avatars = [],
		marks = '',
		preview = false,
		selected = -1,
		selectedSlots,
		toggleMark = ''
	}: {
		d: Design;
		click: (i: number) => void;
		labels?: string[];
		disabled?: boolean[];
		mine?: boolean[];
		avatars?: { urls: string[]; extra: number }[];
		marks?: string;
		preview?: boolean;
		selected?: number;
		selectedSlots?: number[];
		toggleMark?: 'W' | 'R' | '';
	} = $props();
	let renderedWidth = $state(0);
	let renderedHeight = $state(0);
	const scale = $derived(Math.min(renderedWidth / d.width, renderedHeight / d.height));
	const labelSize = $derived(scale > 0 ? Math.max(d.width / 60, 14 / scale) : d.width / 60);
	const avatarSize = $derived(scale > 0 ? 13 / scale : d.width / 70);
</script>

<div class="board-frame" class:preview class:result-preview={preview && Boolean(toggleMark)}>
	<svg
		width={d.width}
		height={d.height}
		bind:clientWidth={renderedWidth}
		bind:clientHeight={renderedHeight}
		viewBox={'0 0 ' + d.width + ' ' + d.height}
		preserveAspectRatio="xMidYMid meet"
		aria-label="베팅 보드"
	>
		<image href={d.image} width={d.width} height={d.height} preserveAspectRatio="xMidYMid meet" />
		{#each d.areas as a, index}
			{@const i = areaSlot(d.slots, a)}
			{@const off = preview
				? Boolean((toggleMark || selectedSlots) && i < 0)
				: i < 0 || disabled[i]}
			{@const bulkSelected = selectedSlots?.includes(i) ?? false}
			{@const verdict = marks[i] === 'W' ? '승리' : marks[i] === 'R' ? '반환' : '패배'}
			{@const odds = d.slots[i]?.odds}
			{@const people = preview ? undefined : avatars[i]}
			{@const label = preview ? (!toggleMark ? odds : '') : labels[i]}
			{@const areaName =
				i < 0
					? `${index + 1}번 영역 · 미연결`
					: `${index + 1}번 영역 · ${i + 1}번 칸 · ${d.slots[i].name || '이름 없음'} · ×${odds}`}
			<g
				role="button"
				tabindex={off ? -1 : 0}
				aria-disabled={off}
				aria-pressed={off
					? undefined
					: selectedSlots
						? bulkSelected
						: toggleMark
							? marks[i] === toggleMark
							: undefined}
				aria-label={preview
					? areaName + (toggleMark && i >= 0 ? ` · ${verdict}` : '')
					: (d.slots[i]?.name ?? '') + ' ' + (labels[i] ?? '') + (mine[i] ? ' · 내 베팅 있음' : '')}
				onclick={() => !off && click(preview ? index : i)}
				onkeydown={(e) => {
					if (!off && (e.key === 'Enter' || e.key === ' ')) {
						e.preventDefault();
						if (!e.repeat) click(preview ? index : i);
					}
				}}
				data-mark={marks[i]}
				class:selected={preview && selected === index}
				class:linked={preview && i >= 0}
				class:my-stake={!preview && mine[i]}
				class:bulk-selected={preview && bulkSelected}
			>
				<title
					>{preview
						? areaName + (toggleMark && i >= 0 ? ` · ${verdict}` : '')
						: (d.slots[i]?.name ?? '') + (mine[i] ? ' · 내 베팅 있음' : '')}</title
				>
				<path d={a.path} transform={a.matrix ? `matrix(${a.matrix.join(' ')})` : undefined} />
				{#if label}<text x={a.x} y={a.y} font-size={labelSize}
						>{marks[i] === 'W'
							? '✓ '
							: marks[i] === 'L'
								? '× '
								: marks[i] === 'R'
									? '↩ '
									: ''}{label}</text
					>{/if}
				{#if people?.urls.length}
					{@const step = avatarSize * 0.83}
					{@const width =
						avatarSize + step * (people.urls.length - 1) + (people.extra ? avatarSize * 1.25 : 0)}
					{@const start = a.x - width / 2}
					{@const top = a.y + labelSize * 0.7}
					<g class="slot-avatars" aria-hidden="true">
						{#each people.urls as url, index}
							{@const x = start + index * step}
							<circle cx={x + avatarSize / 2} cy={top + avatarSize / 2} r={avatarSize / 2} />
							<image
								href={url}
								{x}
								y={top}
								width={avatarSize}
								height={avatarSize}
								preserveAspectRatio="xMidYMid slice"
							/>
						{/each}
						{#if people.extra}
							<text
								x={start + width - avatarSize * 0.55}
								y={top + avatarSize / 2}
								font-size={avatarSize * 0.78}>+{people.extra}</text
							>
						{/if}
					</g>
				{/if}
			</g>
		{/each}
	</svg>
</div>

<style>
	.board-frame {
		min-width: 0;
	}
	svg {
		display: block;
		width: 100%;
		height: auto;
		max-height: min(50vh, 400px);
		border-radius: 12px;
		-webkit-user-select: none;
		user-select: none;
	}
	.preview svg {
		max-height: min(45vh, 360px);
	}
	g {
		fill: #a0efc6;
		fill-opacity: 0.09;
		cursor: pointer;
		transition: fill-opacity 0.2s;
	}
	path {
		stroke: #fff9;
		vector-effect: non-scaling-stroke;
	}
	g[aria-disabled='true'] {
		cursor: default;
		fill-opacity: 0.03;
	}
	g[data-mark='W'] {
		fill: #31eb91;
		fill-opacity: 0.55;
	}
	g[data-mark='L'] {
		fill: #e04a57;
		fill-opacity: 0.3;
	}
	g[data-mark='R'] {
		fill: #68aeff;
		fill-opacity: 0.45;
	}
	g[aria-disabled='false']:is(:hover, :focus) {
		fill-opacity: 0.48;
	}
	g.my-stake:not([data-mark='W'], [data-mark='L'], [data-mark='R']) {
		fill: #9255d7;
		fill-opacity: 0.56;
	}
	g.my-stake path {
		stroke: #f7df9e;
		stroke-width: 2px;
	}
	.preview g {
		fill-opacity: 0.28;
	}
	.preview g.linked {
		fill-opacity: 0.12;
	}
	.preview g.selected {
		fill-opacity: 0.58;
	}
	.preview g.selected path {
		stroke: var(--accent);
		stroke-width: 2px;
	}
	.preview g.bulk-selected {
		fill: #c496ff;
		fill-opacity: 0.65;
	}
	.preview g.bulk-selected path {
		stroke: #e5caff;
		stroke-width: 2px;
	}
	.preview g[data-mark='W'] {
		fill: #31eb91;
		fill-opacity: 0.62;
	}
	.preview g[data-mark='R'] {
		fill: #68aeff;
		fill-opacity: 0.55;
	}
	.result-preview g[data-mark='L'] {
		fill-opacity: 0;
	}
	.result-preview path {
		stroke: #fff4;
	}
	.result-preview g[data-mark='W'] path {
		stroke: #31eb91;
	}
	.result-preview g[data-mark='R'] path {
		stroke: #68aeff;
	}
	.preview g[aria-disabled='false']:is(:hover, :focus-visible) path {
		stroke: white;
		stroke-width: 2px;
	}
	text {
		pointer-events: none;
		fill: white;
		fill-opacity: 1;
		stroke: #111b;
		stroke-width: 0.22em;
		paint-order: stroke;
		text-anchor: middle;
		dominant-baseline: middle;
		font-weight: 700;
	}
	.preview text {
		opacity: 0.28;
	}
	.slot-avatars {
		pointer-events: none;
		fill-opacity: 1;
	}
	.slot-avatars circle {
		fill: #22303c;
		stroke: #f1f5f9;
		vector-effect: non-scaling-stroke;
	}
	.slot-avatars image {
		clip-path: circle(48%);
	}
	.preview g:is(.selected, .bulk-selected, :hover, :focus-visible) text {
		opacity: 1;
	}
</style>

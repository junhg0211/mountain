<script lang="ts">
	import { areaSlot, type Design } from '$lib/economy/dealer';
	let {
		d,
		click,
		labels = [],
		disabled = [],
		marks = '',
		preview = false,
		selected = -1,
		toggleMark = ''
	}: {
		d: Design;
		click: (i: number) => void;
		labels?: string[];
		disabled?: boolean[];
		marks?: string;
		preview?: boolean;
		selected?: number;
		toggleMark?: 'W' | 'R' | '';
	} = $props();
	let renderedWidth = $state(0);
	let renderedHeight = $state(0);
	const scale = $derived(Math.min(renderedWidth / d.width, renderedHeight / d.height));
	const labelSize = $derived(scale > 0 ? Math.max(d.width / 60, 14 / scale) : d.width / 60);
</script>

<div class="board-frame" class:preview>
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
			{@const off = preview ? Boolean(toggleMark && i < 0) : i < 0 || disabled[i]}
			{@const label = preview ? String(index + 1) : labels[i]}
			<g
				role="button"
				tabindex={off ? -1 : 0}
				aria-disabled={off}
				aria-pressed={toggleMark && !off ? marks[i] === toggleMark : undefined}
				aria-label={preview
					? `영역 ${index + 1} · ${d.slots[i]?.name || '미연결'}`
					: (d.slots[i]?.name ?? '') + ' ' + (labels[i] ?? '')}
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
			>
				<title>{preview ? `영역 ${index + 1}` : d.slots[i]?.name}</title>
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
	.preview g[data-mark='W'] {
		fill: #31eb91;
		fill-opacity: 0.62;
	}
	.preview g[data-mark='R'] {
		fill: #68aeff;
		fill-opacity: 0.55;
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
</style>

<script lang="ts">
	import type { Design } from '$lib/economy/dealer';
	let {
		d,
		click,
		labels = [],
		disabled = [],
		marks = '',
		preview = false
	}: {
		d: Design;
		click: (i: number) => void;
		labels?: string[];
		disabled?: boolean[];
		marks?: string;
		preview?: boolean;
	} = $props();
</script>

<div
	class:preview
	style:--board-ratio={d.width / d.height}
	style:background-image={'url("' + d.image + '")'}
>
	<svg viewBox={'0 0 ' + d.width + ' ' + d.height} aria-label="베팅 보드">
		{#each d.areas as a}
			{@const i = d.slots.findIndex((s) => s.color === a.color)}
			{@const off = i < 0 || disabled[i]}
			<g
				role="button"
				tabindex={off ? -1 : 0}
				aria-disabled={off}
				aria-label={(d.slots[i]?.name ?? a.color) + ' ' + (labels[i] ?? '')}
				onclick={() => !off && click(i)}
				onkeydown={(e) => {
					if (!off && (e.key === 'Enter' || e.key === ' ')) {
						e.preventDefault();
						if (!e.repeat) click(i);
					}
				}}
				data-mark={marks[i]}
			>
				<title>{d.slots[i]?.name ?? a.color}</title>
				<path d={a.path} style:fill={preview ? a.color : undefined} />
				<text x={a.x} y={a.y} font-size={d.width / 60}
					>{marks[i] === 'W'
						? '✓ '
						: marks[i] === 'L'
							? '× '
							: marks[i] === 'R'
								? '↩ '
								: ''}{preview ? (d.slots[i]?.name ?? a.color) : labels[i]}</text
				>
			</g>
		{/each}
	</svg>
</div>

<style>
	div {
		position: relative;
		width: 100%;
		min-width: 0;
		aspect-ratio: var(--board-ratio);
		background-size: 100% 100%;
		background-repeat: no-repeat;
		border-radius: 12px;
		overflow: hidden;
	}
	div.preview {
		--preview-height: min(55vh, 420px);
		max-width: calc(var(--preview-height) * var(--board-ratio));
		max-height: var(--preview-height);
		justify-self: center;
		margin-inline: auto;
	}
	svg {
		position: absolute;
		inset: 0;
		display: block;
		width: 100%;
		height: 100%;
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

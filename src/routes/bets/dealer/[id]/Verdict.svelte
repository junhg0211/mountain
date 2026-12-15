<script lang="ts">
	let {
		name,
		value,
		choose,
		disabled = false
	}: { name: string; value: string; choose: (mark: string) => void; disabled?: boolean } = $props();
</script>

<div class="section-heading verdict" role="group" aria-label={name}>
	<strong>{name}</strong>
	<div class="choices">
		{#each [['W', '승리'], ['L', '패배'], ['R', '반환']] as [key, label]}
			<button
				type="button"
				{disabled}
				aria-pressed={value === key}
				data-mark={key}
				onclick={() => choose(key)}>{label}</button
			>
		{/each}
	</div>
</div>

<style>
	.verdict {
		padding: 12px 0;
		border-bottom: 1px solid var(--line);
		overflow-wrap: anywhere;
	}
	.choices {
		display: flex;
		gap: 6px;
		flex-wrap: wrap;
	}
	.choices button {
		min-width: 62px;
	}
	.choices button[aria-pressed='true'] {
		color: var(--tone, var(--accent));
		border-color: currentColor;
		background: color-mix(in srgb, currentColor 12%, var(--surface));
	}
	[data-mark='L'] {
		--tone: var(--danger);
	}
	[data-mark='R'] {
		--tone: #94cafa;
	}
</style>

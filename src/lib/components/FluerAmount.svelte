<script lang="ts">
	import { formatFluerNumber } from '$lib/economy/fluer-display';

	let {
		value,
		perTokun = false,
		prefix = ''
	}: { value: string; perTokun?: boolean; prefix?: string } = $props();
</script>

<span class="amount"
	>{prefix}{formatFluerNumber(value)}<span class="unit"
		>&nbsp;<span class="symbol">ƒ</span>{#if perTokun}/TOKUN{/if}</span
	></span
>

<style>
	.amount {
		font-variant-numeric: tabular-nums;
		overflow-wrap: anywhere;
	}
	.unit {
		white-space: nowrap;
	}
	.symbol {
		font-family: Arial, sans-serif;
		font-weight: 800;
		-webkit-text-stroke: 0.012em currentColor;
	}
</style>

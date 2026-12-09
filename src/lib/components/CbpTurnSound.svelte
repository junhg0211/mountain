<script lang="ts">
	import { onMount } from 'svelte';

	let { turn }: { turn: string | null } = $props();
	const preferenceKey = 'mountain:betting-turn-sound';
	let enabled = $state(false);
	let ready = $state(false);
	let unavailable = $state(false);
	let context: AudioContext | undefined;
	let lastTurn: string | null = null;
	let resuming = false;

	onMount(() => {
		try {
			enabled = localStorage.getItem(preferenceKey) === 'on';
		} catch {
			// Audio is still available for this page when browser storage is blocked.
		}
		return () => {
			const audio = context;
			context = undefined;
			if (audio) void audio.close().catch(() => {});
		};
	});

	function play(audio: AudioContext) {
		for (const [index, frequency] of [660, 880].entries()) {
			const start = audio.currentTime + 0.015 + index * 0.12;
			const tone = audio.createOscillator();
			const volume = audio.createGain();
			tone.type = 'sine';
			tone.frequency.value = frequency;
			volume.gain.setValueAtTime(0, start);
			volume.gain.linearRampToValueAtTime(0.16, start + 0.02);
			volume.gain.exponentialRampToValueAtTime(0.001, start + 0.2);
			tone.connect(volume).connect(audio.destination);
			tone.start(start);
			tone.stop(start + 0.21);
		}
	}

	function notifyTurn(current: string | null) {
		if (!current || current === lastTurn || !enabled || context?.state !== 'running') return;
		lastTurn = current;
		play(context);
	}

	$effect(() => {
		notifyTurn(turn);
	});

	async function unlock() {
		if (!enabled || unavailable || resuming || context?.state === 'running') return;
		if (!window.AudioContext) {
			unavailable = true;
			return;
		}
		resuming = true;
		try {
			const audio = (context ??= new AudioContext());
			await audio.resume();
			if (context !== audio) return;
			ready = audio.state === 'running';
			notifyTurn(turn);
		} catch {
			ready = false;
		} finally {
			resuming = false;
		}
	}

	function toggle() {
		enabled = !enabled || !ready;
		try {
			localStorage.setItem(preferenceKey, enabled ? 'on' : 'off');
		} catch {
			// The toggle still works for this page.
		}
		if (enabled) void unlock();
	}
</script>

<svelte:window onclick={unlock} onkeydown={unlock} />

<button
	type="button"
	class="turn-sound"
	aria-pressed={enabled && ready}
	disabled={unavailable}
	onclick={toggle}
>
	{unavailable ? '턴 소리 사용 불가' : enabled && ready ? '턴 소리 켜짐' : '턴 소리 켜기'}
</button>

<style>
	.turn-sound {
		min-height: 32px;
		padding: 4px 9px;
	}
	.turn-sound[aria-pressed='true'] {
		color: var(--accent);
	}
</style>

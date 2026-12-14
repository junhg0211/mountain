<script lang="ts">
	import { onMount } from 'svelte';

	type BettingEvent = { id: string; action: string };
	let {
		scope,
		agreementEventId,
		events,
		turn
	}: {
		scope: string;
		agreementEventId: string | null;
		events: BettingEvent[];
		turn: string | null;
	} = $props();

	// MIDI notes in C major, with A4 tuned to 440 Hz.
	const pitch = { lowC: 48, c: 60, d: 62, e: 64, f: 65, g: 67, highC: 72 };
	const fold = [pitch.c, pitch.lowC];
	const actionSounds = new Map<string, number[]>([
		['FOLD', fold],
		['TIMEOUT_FOLD', fold],
		['CALL', [pitch.c, pitch.e]],
		['UP', [pitch.c, pitch.g]],
		['JUMP', [pitch.c, pitch.highC]],
		['ALL_IN', [pitch.g, pitch.c, pitch.d, pitch.g]],
		['SETTLE', [pitch.g, pitch.c, pitch.d, pitch.e]]
	]);
	const turnSound = [pitch.c, pitch.f, pitch.g];
	const agreementSound = [pitch.g, pitch.g, pitch.g];
	const preferenceKey = 'mountain:betting-turn-sound';
	let enabled = $state(true);
	let unavailable = $state(false);
	let context: AudioContext | undefined;
	let resuming: AudioContext | undefined;
	let nextSoundAt = 0;
	let lastScope: string | undefined;
	let lastEventId = 0n;
	let lastTurn: string | null = null;

	function closeAudio() {
		const audio = context;
		context = undefined;
		nextSoundAt = 0;
		if (audio) void audio.close().catch(() => {});
	}

	onMount(() => {
		try {
			enabled = localStorage.getItem(preferenceKey) !== 'off';
		} catch {
			// The default still applies when browser storage is blocked.
		}
		return closeAudio;
	});

	function play(audio: AudioContext, notes: readonly number[], ending = 0.16) {
		let start = Math.max(audio.currentTime + 0.015, nextSoundAt);
		for (const [index, note] of notes.entries()) {
			const duration = index === notes.length - 1 ? ending : 0.12;
			const tone = audio.createOscillator();
			const volume = audio.createGain();
			tone.type = 'sine';
			tone.frequency.value = 440 * 2 ** ((note - 69) / 12);
			volume.gain.setValueAtTime(0, start);
			volume.gain.linearRampToValueAtTime(0.16, start + 0.015);
			volume.gain.exponentialRampToValueAtTime(0.001, start + duration);
			tone.connect(volume).connect(audio.destination);
			tone.start(start);
			tone.stop(start + duration);
			tone.onended = () => {
				tone.disconnect();
				volume.disconnect();
			};
			start += duration;
		}
		nextSoundAt = start + 0.06;
	}

	function notifyTurn(current: string | null) {
		if (!current || current === lastTurn || !enabled || context?.state !== 'running') return;
		lastTurn = current;
		play(context, turnSound);
	}

	$effect(() => {
		const newestId = BigInt(events[0]?.id ?? '0');
		if (scope !== lastScope) {
			// Opening a game establishes a baseline for its history.
			lastScope = scope;
			lastEventId = newestId;
			lastTurn = null;
		} else if (newestId > lastEventId) {
			if (enabled && context?.state === 'running') {
				for (const event of [...events].reverse()) {
					if (BigInt(event.id) <= lastEventId) continue;
					const notes = actionSounds.get(event.action);
					const sustain = event.action === 'ALL_IN' || event.action === 'SETTLE';
					if (notes) play(context, notes, sustain ? 0.32 : undefined);
					if (event.id === agreementEventId) play(context, agreementSound, 0.32);
				}
			}
			lastEventId = newestId;
		}
		notifyTurn(turn);
	});

	async function unlock() {
		if (
			!enabled ||
			unavailable ||
			context?.state === 'running' ||
			(context && context === resuming)
		)
			return;
		if (!window.AudioContext) {
			unavailable = true;
			return;
		}
		const audio = (context ??= new AudioContext());
		resuming = audio;
		try {
			await audio.resume();
			if (context === audio) notifyTurn(turn);
		} catch {
			// A subsequent user gesture can retry browser audio activation.
		} finally {
			if (resuming === audio) resuming = undefined;
		}
	}

	function toggle() {
		enabled = !enabled;
		try {
			localStorage.setItem(preferenceKey, enabled ? 'on' : 'off');
		} catch {
			// The toggle still works for this page.
		}
		if (enabled) void unlock();
		else closeAudio();
	}
</script>

<svelte:window onclick={unlock} onkeydown={unlock} />

<button
	type="button"
	class="turn-sound"
	aria-pressed={enabled && !unavailable}
	disabled={unavailable}
	onclick={toggle}
>
	{unavailable ? '베팅 소리 사용 불가' : enabled ? '베팅 소리 켜짐' : '베팅 소리 꺼짐'}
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

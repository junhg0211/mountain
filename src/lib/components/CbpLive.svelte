<script lang="ts">
	import { invalidate } from '$app/navigation';
	import type { DealerWagerUpdate } from '$lib/economy/dealer';

	let {
		guildId,
		fastFallback = false,
		onSlotUpdate
	}: {
		guildId: string | null;
		fastFallback?: boolean;
		onSlotUpdate?: (poolId: string, update: DealerWagerUpdate) => void;
	} = $props();

	$effect(() => {
		const guild = guildId;
		if (!guild) return;
		let stopped = false;
		let denied = false;
		let retryDelay = 2_000;
		let connected = false;
		let verificationRetryAt = 0;
		let socket: WebSocket | undefined;
		let reconnect: ReturnType<typeof setTimeout>;
		let update: ReturnType<typeof setTimeout> | undefined;

		function refresh() {
			if (update !== undefined) return;
			update = setTimeout(() => {
				update = undefined;
				void invalidate('cbp:live');
			}, 32);
		}

		function retry(retryAfter?: string | null) {
			if (stopped || denied) return;
			const seconds = Number(retryAfter);
			const minimumDelay = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
			if (minimumDelay) verificationRetryAt = Date.now() + minimumDelay;
			const delay = Math.max(minimumDelay, retryDelay) + Math.random() * 750;
			reconnect = setTimeout(() => void connect(), delay);
			retryDelay = Math.min(60_000, retryDelay * 2);
		}

		async function connect() {
			try {
				const response = await fetch(`/api/guilds/${guild}/realtime-ticket?purpose=betting`, {
					method: 'POST'
				});
				if (stopped) return;
				if (response.status === 401 || response.status === 403) {
					denied = true;
					return;
				}
				if (!response.ok) {
					retry(response.headers.get('retry-after'));
					return;
				}
				const { ticket } = await response.json();
				if (stopped) return;
				const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
				socket = new WebSocket(
					`${protocol}//${location.host}/ws/betting?ticket=${encodeURIComponent(ticket)}`
				);
				socket.onmessage = ({ data }) => {
					const { type, poolId, slotUpdate } = JSON.parse(data);
					if (type === 'connected') {
						verificationRetryAt = 0;
						retryDelay = 2_000;
						connected = true;
						refresh();
					} else if (type === 'betting-update') {
						if (poolId && slotUpdate) onSlotUpdate?.(poolId, slotUpdate);
						refresh();
					}
				};
				socket.onclose = ({ code }) => {
					connected = false;
					if (code === 1008) denied = true;
					retry();
				};
			} catch {
				retry();
			}
		}

		function refreshIfVisible() {
			// Hold the page's last snapshot while authorization is backing off.
			if (!denied && !document.hidden && Date.now() >= verificationRetryAt) refresh();
		}

		const poll = setInterval(refreshIfVisible, 60_000);
		const fallback = setInterval(() => {
			if (fastFallback && !connected) refreshIfVisible();
		}, 3_000);
		document.addEventListener('visibilitychange', refreshIfVisible);
		void connect();
		return () => {
			stopped = true;
			socket?.close();
			clearInterval(poll);
			clearInterval(fallback);
			document.removeEventListener('visibilitychange', refreshIfVisible);
			clearTimeout(reconnect);
			clearTimeout(update);
		};
	});
</script>

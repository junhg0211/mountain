<script lang="ts">
	import { invalidate } from '$app/navigation';

	let { guildId }: { guildId: string | null } = $props();

	$effect(() => {
		const guild = guildId;
		if (!guild) return;
		let stopped = false;
		let denied = false;
		let retryDelay = 2_000;
		let reconnecting = false;
		let verificationRetryAt = 0;
		let socket: WebSocket | undefined;
		let reconnect: ReturnType<typeof setTimeout>;
		let update: ReturnType<typeof setTimeout>;

		function refresh() {
			clearTimeout(update);
			update = setTimeout(() => void invalidate('cbp:live'), 160);
		}

		function retry(retryAfter?: string | null) {
			if (stopped || denied) return;
			reconnecting = true;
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
					const { type } = JSON.parse(data);
					if (type === 'connected') {
						verificationRetryAt = 0;
						retryDelay = 2_000;
						if (reconnecting) refresh();
						reconnecting = false;
					} else if (type === 'betting-update') {
						refresh();
					}
				};
				socket.onclose = ({ code }) => {
					if (code === 1008) denied = true;
					retry();
				};
			} catch {
				retry();
			}
		}

		const poll = setInterval(() => {
			// Hold the page's last snapshot while authorization is backing off.
			if (!denied && !document.hidden && Date.now() >= verificationRetryAt) refresh();
		}, 60_000);
		void connect();
		return () => {
			stopped = true;
			socket?.close();
			clearInterval(poll);
			clearTimeout(reconnect);
			clearTimeout(update);
		};
	});
</script>

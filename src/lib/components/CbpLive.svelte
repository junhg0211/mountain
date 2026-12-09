<script lang="ts">
	import { invalidate } from '$app/navigation';

	let { guildId }: { guildId: string | null } = $props();

	$effect(() => {
		const guild = guildId;
		if (!guild) return;
		let stopped = false;
		let socket: WebSocket | undefined;
		let reconnect: ReturnType<typeof setTimeout>;
		let update: ReturnType<typeof setTimeout>;
		const refresh = () => {
			clearTimeout(update);
			update = setTimeout(() => void invalidate('cbp:live'), 160);
		};
		const poll = setInterval(refresh, 30_000);
		async function connect() {
			try {
				const response = await fetch(`/api/guilds/${guild}/realtime-ticket`, { method: 'POST' });
				if (!response.ok || stopped) return;
				const { ticket } = await response.json();
				if (stopped) return;
				const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
				socket = new WebSocket(
					`${protocol}//${location.host}/ws/betting?ticket=${encodeURIComponent(ticket)}`
				);
				socket.onopen = refresh;
				socket.onmessage = ({ data }) => {
					if (JSON.parse(data).type === 'betting-update') refresh();
				};
				socket.onclose = () => {
					if (!stopped) reconnect = setTimeout(connect, 5000);
				};
			} catch {
				if (!stopped) reconnect = setTimeout(connect, 5000);
			}
		}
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

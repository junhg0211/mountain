<script lang="ts">
	let { name, profile = null, userId = null }: {
		name: string;
		profile?: { avatarUrl?: string | null; handle?: string | null } | null;
		userId?: string | null;
	} = $props();
	const fallback = $derived(userId && /^\d+$/.test(userId)
		? `https://cdn.discordapp.com/embed/avatars/${(BigInt(userId) >> 22n) % 6n}.png`
		: null);
	const avatar = $derived(profile?.avatarUrl && userId && /^(a_)?[a-f0-9]{32}$/i.test(profile.avatarUrl)
		? `https://cdn.discordapp.com/avatars/${userId}/${profile.avatarUrl}.webp?size=64`
		: profile?.avatarUrl || fallback);
</script>

<span class="profile">
	{#if avatar}
		<img src={avatar} alt="" loading="lazy" onerror={(event) => {
			const image = event.currentTarget;
			if (fallback && image instanceof HTMLImageElement && image.src !== fallback)
				image.src = fallback;
		}} />
	{:else}
		<span class="placeholder" aria-hidden="true">{name.slice(0, 1)}</span>
	{/if}
	<span>{name}{#if profile?.handle}<small>@{profile.handle}</small>{/if}</span>
</span>

<style>
	.profile { display: inline-flex; align-items: center; gap: 0.45em; vertical-align: middle; }
	img, .placeholder { width: 1.65em; height: 1.65em; border-radius: 50%; flex: none; }
	img { object-fit: cover; }
	.placeholder { display: inline-grid; place-items: center; background: #5865a9; color: white; }
	small { display: block; opacity: 0.75; font-weight: normal; }
</style>

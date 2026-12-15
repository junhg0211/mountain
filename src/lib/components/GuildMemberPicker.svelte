<script module lang="ts">
	export type GuildMemberChoice = { id: string; username: string; avatarUrl: string | null; handle: string };
</script>

<script lang="ts">
	import DiscordProfile from '$lib/components/DiscordProfile.svelte';
	import { onDestroy, untrack } from 'svelte';

	let {
		guildId,
		name,
		selected = $bindable(null)
	}: {
		guildId: string;
		name: string;
		selected?: GuildMemberChoice | null;
	} = $props();
	const inputId = $props.id();
	let query = $state('');
	let results = $state<GuildMemberChoice[]>([]);
	let searching = $state(false);
	let notice = $state('');
	let timer: ReturnType<typeof setTimeout>;
	let request: AbortController | undefined;

	let previousGuild: string | undefined;

	function cancelSearch() {
		clearTimeout(timer);
		request?.abort();
	}

	$effect(() => {
		const server = guildId;
		// Live updates can replace page data while keeping the same guild.
		if (previousGuild !== undefined && previousGuild !== server) {
			untrack(() => scheduleSearch(''));
		}
		previousGuild = server;
	});

	onDestroy(cancelSearch);

	function scheduleSearch(value: string) {
		cancelSearch();
		selected = null;
		query = value;
		results = [];
		searching = false;
		notice = '';
		const term = value.trim();
		if (!term) return;
		const controller = new AbortController();
		request = controller;
		const server = guildId;
		timer = setTimeout(() => void findMembers(server, term, controller), 250);
	}

	async function findMembers(server: string, term: string, controller: AbortController) {
		searching = true;
		try {
			const response = await fetch(`/api/guilds/${server}/members?q=${encodeURIComponent(term)}`, {
				signal: controller.signal
			});
			if (!response.ok) throw new Error('Member search failed');
			const { members } = (await response.json()) as { members: GuildMemberChoice[] };
			if (controller.signal.aborted) return;
			results = members;
			if (!members.length) notice = '검색 결과가 없습니다.';
		} catch {
			if (!controller.signal.aborted)
				notice = '사용자를 검색할 수 없습니다. 잠시 후 다시 시도하세요.';
		} finally {
			if (!controller.signal.aborted) searching = false;
		}
	}

	function choose(member: GuildMemberChoice) {
		cancelSearch();
		selected = member;
		query = member.username;
		results = [];
		searching = false;
		notice = '';
	}
</script>

<div class="member-search">
	<label for={inputId}>받는 사람</label>
	<input
		id={inputId}
		value={query}
		oninput={(event) => scheduleSearch(event.currentTarget.value)}
		autocomplete="off"
		maxlength="32"
		placeholder="닉네임 또는 사용자 이름 검색"
	/>
	<input type="hidden" {name} value={selected?.id ?? ''} />
	{#if searching}
		<small class="search-state" role="status">검색 중…</small>
	{:else if notice}
		<small role="status">{notice}</small>
	{/if}
	{#if results.length}
		<div class="results" role="group" aria-label="사용자 검색 결과">
			{#each results as member (member.id)}
				<button type="button" onclick={() => choose(member)}>
					<DiscordProfile name={member.username} profile={member} userId={member.id} />
				</button>
			{/each}
		</div>
	{/if}
	{#if selected}
		<div class="selected-user">
			<div>
				<small>선택된 사용자</small><DiscordProfile name={selected.username} profile={selected} userId={selected.id} />
			</div>
			<span>선택됨 ✓</span>
		</div>
	{/if}
</div>

<style>
	.member-search {
		position: relative;
		display: grid;
		gap: 6px;
		min-width: 0;
	}
	.search-state {
		position: absolute;
		right: 12px;
		top: 36px;
		color: #7f8796;
	}
	.results {
		position: absolute;
		z-index: 5;
		top: 100%;
		left: 0;
		right: 0;
		background: #171a21;
		border: 1px solid #303744;
		border-radius: 10px;
		padding: 5px;
		max-height: 260px;
		overflow: auto;
		box-shadow: 0 14px 35px #0008;
	}
	.results button {
		width: 100%;
		display: flex;
		align-items: center;
		gap: 10px;
		background: transparent;
		color: #fff;
		text-align: left;
		border: 0;
		padding: 6px 8px;
		border-radius: 6px;
		cursor: pointer;
	}
	.results button:hover {
		background: #252a34;
	}
	.selected-user {
		display: flex;
		align-items: center;
		gap: 11px;
		padding: 12px;
		background: #10291f;
		border: 1px solid #24523f;
		border-radius: 10px;
	}
	.selected-user div {
		display: grid;
		gap: 1px;
		flex: 1;
	}
	.selected-user small {
		color: #7f9d90;
		font-size: 10px;
	}
	.selected-user > span {
		color: #76d9b0;
		font-size: 11px;
		font-weight: 750;
	}

	.member-search input:not([type='hidden']) {
		box-sizing: border-box;
		width: 100%;
		min-height: 44px;
		background: #090b0f;
		color: #eef0f4;
		border: 1px solid #2c323e;
		border-radius: 9px;
		padding: 11px 12px;
		font: inherit;
	}
	.selected-user {
		margin-top: 2px;
	}
</style>

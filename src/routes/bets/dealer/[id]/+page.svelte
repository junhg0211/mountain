<script lang="ts">
	import DiscordProfile from '$lib/components/DiscordProfile.svelte';
	import { formatCompactWholeAmount } from '$lib/economy/money-display';
	import Verdict from './Verdict.svelte';
	import { deserialize } from '$app/forms';
	import { invalidate } from '$app/navigation';
	import { onMount } from 'svelte';
	import {
		available,
		wageringExposures,
		aggregate,
		grossSlotPayout,
		phases,
		risk,
		playerMarks,
		validResult,
		validPlayerResults,
		wagersByPlayer,
		type PlayerResults,
		settle,
		total,
		repeatWagers,
		type DealerWagerUpdate,
		type Round,
		type Stake
	} from '$lib/economy/dealer';
	import Live from '$lib/components/CbpLive.svelte';
	import '$lib/components/cbp.css';
	import Editor from './Editor.svelte';
	import Board from './Board.svelte';
	import { download } from './board';
	let { data, form } = $props();
	let t = $derived(data.table!),
		d = $derived(t?.design),
		r = $derived(t?.r);
	let owner = $derived(t?.owner === data.userId);
	let board = $state(true),
		undo = $state(false),
		busy = $state(false),
		message = $state(''),
		amount = $state(''),
		result = $state('');
	let chips = $state(['1', '5', '10', '50', '100']),
		index = $state(0);
	let now = $state(0);
	let pending = $state<
		{ seq: number; slot: number; value: string; key: string; acknowledged?: boolean }[]
	>([]);
	let restricted = $derived(r?.privateWagers && !owner);
	let ownStake = $derived(r ? total(r.bets.filter((bet) => bet.user === data.userId)) : 0n);
	let hasPendingBets = $derived(pending.some((request) => request.seq === r?.seq));
	type LiveSlot = Omit<DealerWagerUpdate, 'slots'> & { tableId: string; total: string };
	let slotUpdates = $state<Record<number, LiveSlot>>({});
	let left = $derived(r?.until ? Math.max(0, Math.ceil((r.until - (now || data.now)) / 1000)) : 0);
	let open = $derived(r?.phase === 'open' && (!r.until || left > 0));
	let closed = $derived(r?.phase === 'closed' || (r?.phase === 'open' && !open));
	let active = $derived(open || closed);
	let playerResults = $state<PlayerResults>({});
	let marks = $derived(r?.phase === 'settled' ? playerMarks(d, r, data.userId) : '');
	let players = $derived(r ? [...wagersByPlayer(r.bets)] : []);
	let preview = $derived(
		closed &&
			owner &&
			(r.individualResults ? validPlayerResults(d, r.bets, playerResults) : validResult(d, result))
			? settle(d, r.bets, result, r.individualResults ? playerResults : undefined)
			: null
	);
	let previousRound = $derived(r && t?.history.find((round) => round.seq === r.seq - 1));
	let previousWagers = $derived(
		d && r ? repeatWagers(d, r, previousRound, data.userId, false) : []
	);
	let winningWagers = $derived(d && r ? repeatWagers(d, r, previousRound, data.userId, true) : []);
	const fmt = (v: bigint | string) => BigInt(v).toLocaleString('ko-KR') + ' ƒ';
	function slotAvatars(bets: Stake[], slot: number) {
		const users = new Set<string>();
		if (
			open &&
			pending.some((request) => request.seq === r.seq && request.slot === slot && request.value)
		)
			users.add(data.userId);
		for (const bet of bets) users.add(bet.user);
		const urls = [...users].slice(0, 3).flatMap((user) => {
			const avatar = t.profiles[user]?.avatarUrl;
			if (avatar) return [avatar];
			if (!/^\d+$/.test(user)) return [];
			return [`https://cdn.discordapp.com/embed/avatars/${(BigInt(user) >> 22n) % 6n}.png`];
		});
		return { urls, extra: users.size - urls.length };
	}
	const signed = (amount: bigint) => (amount > 0n ? '+' : '') + fmt(amount);
	const eventTime = new Intl.DateTimeFormat('ko-KR', {
		timeZone: 'Asia/Seoul',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
		hourCycle: 'h23'
	});
	let participantTotals = $derived(
		r
			? players
					.map(([user, bets]) => ({ user, amount: total(bets) }))
					.sort((a, b) =>
						a.amount === b.amount ? a.user.localeCompare(b.user) : a.amount > b.amount ? -1 : 1
					)
			: []
	);
	onMount(() => {
		try {
			const saved = JSON.parse(localStorage.getItem('dealer-chips') ?? 'null');
			if (
				Array.isArray(saved) &&
				saved.length === 5 &&
				saved.every((x) => /^[1-9]\d{0,19}$/.test(x))
			)
				chips = saved;
		} catch {}
		const offset = data.now - Date.now();
		const timer = setInterval(() => (now = Date.now() + offset), 500);
		return () => clearInterval(timer);
	});
	let last = $state('');
	$effect(() => {
		const key = data.id + ':' + r?.seq;
		if (key !== last) {
			last = key;
			for (const [slot, update] of Object.entries(slotUpdates)) {
				if (update.tableId !== data.id || update.seq !== r?.seq) delete slotUpdates[Number(slot)];
			}
			result = '';
			playerResults = {};
			undo = false;
			message = '';
		}
	});
	function acceptSlotUpdate(id: string, update: DealerWagerUpdate) {
		if (id !== data.id || !r || update.seq !== r.seq || update.revision <= (r.revision ?? 0))
			return;
		for (const { slot, total } of update.slots) {
			const previous = slotUpdates[slot];
			if (
				previous?.tableId === id &&
				previous.seq === update.seq &&
				previous.revision >= update.revision
			)
				continue;
			slotUpdates[slot] = {
				tableId: id,
				seq: update.seq,
				revision: update.revision,
				total,
				recentBetRequests: update.recentBetRequests
			};
		}
	}
	async function send(op: string, value = '', fields: Record<string, string> = {}, slot = -1) {
		const key = crypto.randomUUID();
		const tableId = data.id;
		const body = new FormData();
		for (const [k, v] of Object.entries({
			op,
			request: key,
			seq: String(r.seq),
			amount: value,
			slot: String(slot),
			result,
			...fields
		}))
			body.set(k, v);
		if (op === 'settle' && r.individualResults)
			body.set('playerResults', JSON.stringify(playerResults));
		if (slot >= 0) pending.push({ seq: r.seq, slot, key, value });
		else busy = true;
		message = '';
		try {
			const response = deserialize(
				await (
					await fetch(location.href, {
						method: 'POST',
						body,
						headers: { accept: 'application/json', 'x-sveltekit-action': 'true' }
					})
				).text()
			);
			if (response.type === 'failure') {
				pending = pending.filter((p) => p.key !== key);
				message = String(response.data?.message);
			} else if (response.type === 'success') {
				const update = response.data?.slotUpdate as DealerWagerUpdate | undefined;
				if (update) acceptSlotUpdate(tableId, update);
				const request = pending.find((p) => p.key === key);
				if (request) request.acknowledged = true;
			} else message = '처리 여부를 확인해 주세요.';
			await invalidate('cbp:live');
		} catch {
			message = '연결이 끊겼습니다. 재시도 전 내역을 확인하세요.';
		} finally {
			pending = pending.filter((p) => p.key !== key);
			if (slot < 0) busy = false;
		}
	}
	let lines = $derived(d ? wageringExposures(d, r.bets, r.individualResults, data.userId) : []);
	let reflectedBets = $derived(new Set(r?.recentBetRequests ?? []));
	let rows = $derived.by(() =>
		!d
			? []
			: d.slots.map((s, i) => {
					const bets = r.bets.filter((b) => b.slot === i);
					const mine = total(bets.filter((b) => b.user === data.userId));
					const room = restricted
						? BigInt(t.balance)
						: available(lines, BigInt(r.reserve), BigInt(t.balance), s, i, mine);
					const blocked =
						!restricted &&
						undo &&
						mine > 0n &&
						risk(
							d,
							r.bets.filter((b) => b.slot !== i || b.user !== data.userId),
							r.individualResults
						) > BigInt(r.reserve);
					const waiting = pending.filter((p) => p.seq === r.seq && p.slot === i);
					const off =
						!open ||
						busy ||
						owner ||
						t.ended ||
						blocked ||
						(undo && (!mine || waiting.length > 0)) ||
						waiting.some((p) => !p.value) ||
						(!undo && (!/^[1-9]\d{0,19}$/.test(chips[index]) || BigInt(chips[index]) > room));
					const update = slotUpdates[i];
					const live =
						open &&
						update?.tableId === data.id &&
						update.seq === r.seq &&
						update.revision > (r.revision ?? 0)
							? update
							: undefined;
					const accepted = live ? new Set(live.recentBetRequests) : reflectedBets;
					const stake = live ? BigInt(live.total) : total(bets);
					const optimistic = open
						? waiting.reduce(
								(sum, p) => sum + (p.value && !accepted.has(p.key) ? BigInt(p.value) : 0n),
								0n
							)
						: 0n;
					const boardStake = stake + optimistic;
					return {
						room,
						s,
						i,
						mine,
						boardMine: mine > 0n || (open && waiting.some((p) => p.value)),
						blocked,
						off,
						waiting,
						label: fmt(stake),
						boardLabel: boardStake > 0n ? formatCompactWholeAmount(boardStake) : '',
						bets: aggregate(bets)
					};
				})
	);
	function play(i: number) {
		if (!rows[i]?.off) void send(undo ? 'undo' : 'bet', undo ? '' : chips[index], {}, i);
	}
</script>

<svelte:head><title>딜러 테이블 · Mountain</title></svelte:head>
{#if !data.editing}<Live guildId={data.guildId} fastFallback onSlotUpdate={acceptSlotUpdate} />{/if}
<main class="cbp page-flow dealer">
	<a class="back-link" href={'/bets?guild=' + data.guildId}>← 베팅 대시보드</a>
	{#if form?.message}<p role="alert">{form.message}</p>{/if}
	{#if data.editing}
		<h1>딜러 테이블 개설</h1>
		<Editor source={data.table?.design} />
	{:else}
		<header class="page-header">
			<h1>{d.title}</h1>
			<div class="form-inline">
				<span
					>딜러 <DiscordProfile
						name={t.profiles[t.owner]?.username ?? t.owner}
						profile={t.profiles[t.owner]}
						userId={t.owner}
					/></span
				>
				{#if r.privateWagers}<span>비공개 베팅 판</span>{/if}
				{#if r.individualResults}<span>개별 결과 적용</span>{/if}
				<span>{d.manual ? '칸별 수동 판정' : '사전 정의 결과'}</span>
				<a class="quiet-link" href={'/bets/dealer/new?guild=' + data.guildId + '&copy=' + data.id}
					>설계 복사 및 수정</a
				>
				<button onclick={() => download(d)}>설계 다운로드</button>
			</div>
			<p class="muted">딜러가 결과를 결정합니다. 양측의 판별 순이익에서 15%를 소각합니다.</p>
		</header>
		<section class="panel body-flow">
			<div class="section-heading">
				<h2>{r.seq ? `${r.seq}번째 판` : '첫 판 대기'}</h2>
				<span class="status-tag" data-status={open ? 'BETTING' : ''}
					>{t.ended ? '게임 종료' : closed ? '베팅 마감' : phases[r.phase]}</span
				>
			</div>
			<strong style:visibility={open && r.until ? 'visible' : 'hidden'}>
				마감까지 {left}초
			</strong>
			<div class="metrics">
				{#if !restricted}<div>전체 판돈<strong>{fmt(total(r.bets))}</strong></div>{/if}
				<div>내 잔액<strong>{fmt(t.balance)}</strong></div>
				{#if owner}
					<div>준비금<strong>{fmt(r.reserve)}</strong></div>
					{#if active}<div>
							최대 부담<strong>{fmt(risk(d, r.bets, r.individualResults))}</strong>
						</div>{/if}
				{:else}<div>
						내 베팅<strong>{fmt(ownStake)}</strong>
					</div>{/if}
			</div>
			{#if open && !owner}
				<div class="form-inline" role="group" aria-label="베팅 빠른 작업">
					<button disabled={busy || undo || !previousWagers.length} onclick={() => send('rebet')}>
						이전 베팅 불러오기{previousWagers.length ? ` · ${fmt(total(previousWagers))}` : ''}
					</button>
					<button
						disabled={busy || hasPendingBets || ownStake === 0n}
						onclick={() => send('undo-all')}
					>
						내 베팅 모두 회수
					</button>
					<button
						disabled={busy || undo || !winningWagers.length}
						onclick={() => send('keep-winners')}
					>
						이긴 베팅 유지하기{winningWagers.length ? ` · ${fmt(total(winningWagers))}` : ''}
					</button>
				</div>
				<div class="form-inline">
					{#each chips as chip, i}<button
							class:button-primary={!undo && index === i}
							aria-pressed={!undo && index === i}
							onclick={() => {
								index = i;
								undo = false;
							}}>{chip} ƒ</button
						>{/each}
					<button class:button-primary={undo} aria-pressed={undo} onclick={() => (undo = !undo)}
						>칸 취소</button
					>
				</div>
				<details>
					<summary>금액 편집</summary>
					<div class="form-inline">
						{#each chips as _, i}<input
								aria-label={'금액 ' + (i + 1)}
								size="7"
								inputmode="numeric"
								maxlength="20"
								bind:value={chips[i]}
								onchange={() => {
									if (!/^[1-9]\d{0,19}$/.test(chips[i])) chips[i] = '1';
									localStorage.setItem('dealer-chips', JSON.stringify(chips));
								}}
							/>{/each}
					</div>
				</details>
				<p>
					{undo
						? '칸을 누르면 내 베팅 전액을 취소합니다. 지급 보장에 필요한 베팅은 잠깁니다.'
						: '칸을 누르면 즉시 베팅합니다. 지급 한도에 따라 취소가 제한됩니다.'}
				</p>
			{/if}
			{#if message}<p role="alert" class="notice">{message}</p>{/if}
			{#if d.image}<div class="form-inline">
					<button class:button-primary={board} onclick={() => (board = true)}>보드</button><button
						class:button-primary={!board}
						onclick={() => (board = false)}>내역</button
					>
				</div>{/if}
			<div class="betting-layout">
				<div class="betting-main body-flow">
					{#if board && d.image}
						<p class="muted">
							<span class="my-stake-swatch" aria-hidden="true"></span> 내 베팅이 있는 칸
						</p>
						<Board
							{d}
							click={play}
							labels={rows.map((x) => (x.blocked ? '잠김' : x.boardLabel))}
							disabled={rows.map((x) => x.off)}
							mine={rows.map((x) => r.phase !== 'void' && x.boardMine)}
							avatars={r.phase === 'void' ? [] : rows.map((x) => slotAvatars(x.bets, x.i))}
							{marks}
						/>
					{:else}
						<div class="slots">
							{#each rows as x}
								<div>
									<button
										disabled={x.off}
										onclick={() => play(x.i)}
										data-mark={marks[x.i]}
										class:my-stake={r.phase !== 'void' && x.mine > 0n}
									>
										<strong>{x.s.name}</strong>
										<span>×{x.s.odds}</span>
										<strong class="slot-total">{x.label}</strong>
										{#if open && !owner && !restricted}<span>추가 가능 {fmt(x.room)}</span>{/if}
										{#if marks[x.i] && marks[x.i] !== '?'}<strong
												>{marks[x.i] === 'W'
													? '✓ 승리'
													: marks[x.i] === 'R'
														? '↩ 반환'
														: '× 패배'}</strong
											>{/if}
										{#if x.blocked}취소 잠김{/if}
									</button>
									{#each x.bets as b}<p class="person">
											<DiscordProfile
												name={(t.profiles[b.user]?.username ?? b.user) +
													(b.user === data.userId ? ' (나)' : '')}
												profile={t.profiles[b.user]}
												userId={b.user}
											/>
											<strong>{fmt(b.amount)}</strong>
										</p>{/each}
								</div>
							{/each}
						</div>
					{/if}
				</div>
				{#if !restricted}<aside class="participant-stats compact-flow">
						<div class="section-heading">
							<h3>참가자 통계</h3>
							<span class="muted">{participantTotals.length}명</span>
						</div>
						{#if participantTotals.length}
							{#if r.phase === 'void'}<p class="muted">판 취소 전 베팅액</p>{/if}
							<!-- svelte-ignore a11y_no_noninteractive_tabindex (Allow keyboard scrolling.) -->
							<div class="rules-table" role="region" aria-label="참가자 통계 표" tabindex="0">
								<table>
									<thead
										><tr
											><th scope="col">참가자</th><th scope="col" class="align-end">총 베팅액</th
											></tr
										></thead
									>
									<tbody>
										{#each participantTotals as { user, amount } (user)}
											<tr class:own-total={user === data.userId}>
												<th scope="row">{@render playerProfile(user)}</th>
												<td class="align-end amount">{fmt(amount)}</td>
											</tr>
										{/each}
									</tbody>
								</table>
							</div>
						{:else}
							<p class="muted">아직 베팅한 참가자가 없습니다.</p>
						{/if}
					</aside>{/if}
			</div>
			{#each pending.filter((request) => request.seq === r.seq && !request.acknowledged && !reflectedBets.has(request.key)) as p}<p
					role="status"
				>
					{d.slots[p.slot]?.name} · {p.value ? '+' + fmt(p.value) : '취소'} 처리 중
				</p>{/each}
			<details>
				<summary>배당과 판정 규칙</summary>
				<div class="rules-table">
					<table aria-label="배당과 판정 규칙">
						<thead>
							<tr>
								<th scope="col">베팅 칸</th>
								<th scope="col">배수</th>
								{#if d.manual}<th scope="col">판정</th>
								{:else}
									<th scope="col">승리</th>
									<th scope="col">패배</th>
									<th scope="col">반환</th>
								{/if}
							</tr>
						</thead>
						<tbody>
							{#each d.slots as s}
								<tr>
									<th scope="row">{s.name}</th>
									<td>×{s.odds}</td>
									{#if d.manual}<td>딜러가 선택</td>
									{:else}
										{#each ['W', 'L', 'R'] as mark}
											<td>{d.outcomes.filter((_, j) => s.rules[j] === mark).join(', ') || '—'}</td>
										{/each}
									{/if}
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			</details>
			{#if closed && !t.ended && (owner ? r.bets.length : ownStake > 0n)}
				<section class="body-flow">
					<h3>베팅 금액 변경</h3>
					<p class="muted">딜러와 베팅한 플레이어가 모두 동의하면 해당 칸의 금액이 변경됩니다.</p>
					{#each aggregate(r.bets) as bet (bet.user + ':' + bet.slot)}
						{@const change = r.wagerChanges?.find(
							(item) => item.user === bet.user && item.slot === bet.slot
						)}
						{#if owner || bet.user === data.userId}
							<div class="body-flow">
								<p>
									{#if owner}{@render playerProfile(bet.user)} ·
									{/if}{d.slots[bet.slot].name} · {fmt(bet.amount)}
								</p>
								{#if change}
									<div class="form-inline">
										<strong>{fmt(change.before)} → {fmt(change.amount)}</strong>
										{#if change.proposer === data.userId}
											<span>상대방 동의 대기 중</span>
										{:else}
											<button
												class="button-primary"
												disabled={busy}
												onclick={() => send('approve-change', '', { change: change.id })}
												>동의</button
											>
										{/if}
										<button
											disabled={busy}
											onclick={() => send('cancel-change', '', { change: change.id })}
										>
											{change.proposer === data.userId ? '제안 철회' : '거절'}
										</button>
									</div>
								{:else}
									{@const fields = { slot: String(bet.slot), player: bet.user, before: bet.amount }}
									<form
										class="form-inline"
										onsubmit={(event) => {
											event.preventDefault();
											const value = new FormData(event.currentTarget).get('newAmount');
											if (typeof value === 'string') void send('propose-change', value, fields);
										}}
									>
										<label
											>변경 후 금액 ƒ <input
												name="newAmount"
												required
												inputmode="numeric"
												pattern={'[1-9][0-9]{0,19}'}
												size="10"
											/></label
										>
										<button disabled={busy}>변경 제안</button>
										<button
											type="button"
											disabled={busy}
											onclick={() =>
												send('propose-change', String(BigInt(bet.amount) * 2n), fields)}
											>더블다운 제안</button
										>
									</form>
								{/if}
							</div>
						{/if}
					{/each}
				</section>
			{/if}
			{#if r.phase === 'settled'}{@render receipt(r)}{/if}
			{#if r.phase === 'settled' || r.phase === 'void'}
				{@render roundLog(r)}
			{/if}
		</section>
		{#if !t.ended && (owner || (data.canManage && active))}
			<section class="panel body-flow">
				<h2>판 관리</h2>
				{#if owner}
					{#if open}
						<div class="form-inline">
							<button class="button-primary" disabled={busy} onclick={() => send('close')}
								>베팅 마감</button
							>
							{#each [10, 30, 60, 180] as sec}<button
									disabled={busy}
									onclick={() => send('timer', String(sec))}>{sec}초 후 마감</button
								>{/each}
							<button disabled={busy} onclick={() => send('timer', '0')}>예약 해제</button>
						</div>
					{:else if closed}
						{#if r.individualResults}
							<h3>참가자별 결과 선택</h3>
							{#each players as [user, bets] (user)}
								<section class="compact-flow">
									<h4>{@render playerProfile(user)}</h4>
									{@render resultChoices(
										playerResults[user] ?? '',
										bets.map((bet) => bet.slot).sort((a, b) => a - b),
										(value) => (playerResults[user] = value)
									)}
								</section>
							{:else}
								<p class="muted">이 판에 베팅한 참가자가 없습니다.</p>
							{/each}
						{:else}
							<h3>결과 선택</h3>
							{@render resultChoices(
								result,
								d.slots.map((_, i) => i),
								(value) => (result = value)
							)}
						{/if}
						{#if preview}
							{#if r.wagerChanges?.length}<p class="muted">
									정산하면 동의 대기 중인 변경 제안이 종료됩니다.
								</p>{/if}
							{#if r.individualResults && preview.payouts.length}
								<ul>
									{#each preview.payouts as payout (payout.user)}
										<li>{@render playerProfile(payout.user)} · 예상 지급액 {fmt(payout.net)}</li>
									{/each}
								</ul>
							{/if}
							<p>딜러 예상 순손익 {fmt(preview.dealer - preview.dealerBurn)}</p>
							<p>전체 소각 예정 {fmt(preview.burn)}</p>
							<button class="button-primary" disabled={busy} onclick={() => send('settle')}
								>결과 확정 및 정산</button
							>
						{/if}
					{:else}
						<div class="form-inline" role="group" aria-label="다음 판 베팅 공개 범위">
							<span>다음 판 베팅 공개 범위</span>
							<button
								aria-pressed={!d.privateWagers}
								class:button-primary={!d.privateWagers}
								disabled={busy || !d.privateWagers}
								onclick={() => send('privacy', 'public')}>공개</button
							>
							<button
								aria-pressed={!!d.privateWagers}
								class:button-primary={d.privateWagers}
								disabled={busy || d.privateWagers}
								onclick={() => send('privacy', 'private')}>비공개</button
							>
						</div>
						<div class="form-inline" role="group" aria-label="다음 판 개별 결과 적용">
							<span>다음 판 개별 결과 적용</span>
							<button
								aria-pressed={!d.individualResults}
								class:button-primary={!d.individualResults}
								disabled={busy || !d.individualResults}
								onclick={() => send('individual-results', 'off')}>끔</button
							>
							<button
								aria-pressed={!!d.individualResults}
								class:button-primary={d.individualResults}
								disabled={busy || d.individualResults}
								onclick={() => send('individual-results', 'on')}>켬</button
							>
						</div>
						<div class="form-inline">
							<button
								class="button-primary"
								disabled={busy || !BigInt(r.reserve)}
								onclick={() => send('start')}>판 열기</button
							>
							<input placeholder="준비금 ƒ" inputmode="numeric" bind:value={amount} />
							<button disabled={busy} onclick={() => send('fund', amount)}>충전</button><button
								disabled={busy}
								onclick={() => send('withdraw', amount)}>회수</button
							>
							<button class="danger-action" disabled={busy} onclick={() => send('end')}
								>게임 종료</button
							>
						</div>
					{/if}
				{/if}
				{#if active}<div class="danger-row">
						<button class="danger-action" disabled={busy} onclick={() => send('void')}
							>판 취소 및 전액 환불</button
						>
					</div>{/if}
			</section>
		{/if}
		{#if t.events.length}
			<section class="panel body-flow">
				<h2>이번 판 최근 행동</h2>
				<!-- svelte-ignore a11y_no_noninteractive_tabindex (Allow keyboard scrolling.) -->
				<div class="rules-table" role="region" aria-label="이번 판 최근 행동 표" tabindex="0">
					<table>
						<thead
							><tr
								><th scope="col">시간 (KST)</th><th scope="col">플레이어</th><th scope="col"
									>행동</th
								><th scope="col">베팅 칸</th><th scope="col" class="align-end">금액</th></tr
							></thead
						>
						<tbody>
							{#each t.events as event}
								<tr>
									<td><time datetime={event.at}>{eventTime.format(new Date(event.at))}</time></td>
									<td>{@render playerProfile(event.user)}</td>
									<td
										>{{
											bet: '베팅',
											undo: '베팅 취소',
											'undo-all': '전체 베팅 회수',
											rebet: '이전 베팅 불러오기',
											'keep-winners': '이긴 베팅 유지',
											'approve-change': '동의 후 금액 변경'
										}[event.operation]}</td
									>
									<td>{d.slots[event.slot].name}</td>
									<td class="align-end">{fmt(event.amount)}</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			</section>
		{/if}
		{@const pastRounds = t.history.filter((h) => h.seq !== r.seq)}
		{#if pastRounds.length}
			<section class="panel body-flow">
				<h2>이전 라운드</h2>
				{#each pastRounds as h (h.seq)}
					<details>
						<summary>{h.seq}번째 판 · {phases[h.phase]}</summary>
						{#if h.phase === 'settled'}{@render receipt(h)}{/if}
						{@render roundLog(h)}
					</details>
				{/each}
			</section>
		{/if}
	{/if}
</main>
{#snippet playerProfile(user: string)}
	<DiscordProfile
		name={(t.profiles[user]?.username ?? user) + (user === data.userId ? ' (나)' : '')}
		profile={t.profiles[user]}
		userId={user}
	/>
{/snippet}
{#snippet resultChoices(value: string, slots: number[], choose: (value: string) => void)}
	{#if d.manual}
		<div>
			{#each slots as i (i)}
				<Verdict
					name={d.slots[i].name}
					value={value[i] ?? ''}
					disabled={busy}
					choose={(key) => {
						const marks = value.padEnd(d.slots.length, '?');
						choose(marks.slice(0, i) + key + marks.slice(i + 1));
					}}
				/>
			{/each}
		</div>
	{:else}
		<div class="outcomes" role="group" aria-label="결과 선택">
			{#each d.outcomes as outcome}
				<button
					disabled={busy}
					aria-pressed={value === outcome}
					class:button-primary={value === outcome}
					onclick={() => choose(outcome)}>{outcome}</button
				>
			{/each}
		</div>
	{/if}
{/snippet}
{#snippet roundLog(h: Round)}
	{@const players = [...wagersByPlayer(h.bets)]}
	{@const settlement = h.phase === 'settled' ? settle(d, h.bets, h.result, h.playerResults) : null}
	{#if players.length}
		<div class="body-flow round-log">
			<h3>칸별 베팅 내역</h3>
			<!-- svelte-ignore a11y_no_noninteractive_tabindex (Allow keyboard scrolling.) -->
			<div
				class="rules-table"
				role="region"
				aria-label={`${h.seq}번째 판 칸별 베팅 내역`}
				tabindex="0"
			>
				<table>
					<thead
						><tr>
							<th scope="col">참가자</th>
							<th scope="col">베팅 칸</th>
							<th scope="col" class="align-end">배수</th>
							<th scope="col" class="align-end">베팅액</th>
							<th scope="col">판정</th>
							<th scope="col" class="align-end">{settlement ? '지급액 (소각 전)' : '환불액'}</th>
						</tr></thead
					>
					{#each players as [user, bets] (user)}
						{@const outcomes = settlement ? playerMarks(d, h, user) : ''}
						<tbody>
							{#each bets as bet, index (bet.slot)}
								{@const slot = d.slots[bet.slot]}
								{@const mark = outcomes[bet.slot]}
								{@const amount = BigInt(bet.amount)}
								<tr>
									{#if index === 0}
										<th scope="rowgroup" rowspan={bets.length}>
											{@render playerProfile(user)}
											{#if !d.manual && h.playerResults?.[user]}<div>
													{h.playerResults[user]}
												</div>{/if}
										</th>
									{/if}
									<td>{slot.name}</td>
									<td class="align-end amount">×{slot.odds}</td>
									<td class="align-end amount">{fmt(amount)}</td>
									<td
										>{settlement
											? mark === 'W'
												? '승리'
												: mark === 'R'
													? '반환'
													: '패배'
											: '환불'}</td
									>
									<td class="align-end amount"
										>{fmt(settlement ? grossSlotPayout(slot, amount, mark) : amount)}</td
									>
								</tr>
							{/each}
						</tbody>
					{/each}
				</table>
			</div>
			<h3>참가자별 합계</h3>
			<!-- svelte-ignore a11y_no_noninteractive_tabindex (Allow keyboard scrolling.) -->
			<div
				class="rules-table"
				role="region"
				aria-label={`${h.seq}번째 판 참가자별 합계`}
				tabindex="0"
			>
				<table>
					<thead
						><tr>
							<th scope="col">참가자</th>
							<th scope="col" class="align-end">총 베팅액</th>
							<th scope="col" class="align-end">{settlement ? '실지급액' : '총 환불액'}</th>
							<th scope="col" class="align-end">소각액</th>
							<th scope="col" class="align-end">순손익</th>
						</tr></thead
					>
					<tbody>
						{#each players as [user, bets] (user)}
							{@const payout = settlement?.payouts.find((p) => p.user === user)}
							{@const stake = total(bets)}
							<tr>
								<th scope="row">{@render playerProfile(user)}</th>
								<td class="align-end amount">{fmt(stake)}</td>
								<td class="align-end amount">{fmt(payout?.net ?? stake)}</td>
								<td class="align-end amount">{fmt(payout?.burn ?? 0n)}</td>
								<td class="align-end amount">{signed(payout ? payout.net - stake : 0n)}</td>
							</tr>
						{/each}
						{#if !h.privateWagers || owner}<tr>
								<th scope="row">{@render playerProfile(t.owner)} <span class="muted">딜러</span></th
								>
								<td class="align-end">—</td><td class="align-end">—</td>
								<td class="align-end amount">{fmt(settlement?.dealerBurn ?? 0n)}</td>
								<td class="align-end amount"
									>{signed(settlement ? settlement.dealer - settlement.dealerBurn : 0n)}</td
								>
							</tr>{/if}
					</tbody>
				</table>
			</div>
		</div>
	{:else}
		<p class="muted">이 판에 정산하거나 환불할 베팅이 없습니다.</p>
	{/if}
{/snippet}
{#snippet receipt(h: Round)}
	{@const s = settle(d, h.bets, h.result, h.playerResults)}
	{@const p = s.payouts.find((p) => p.user === data.userId)}
	<div class="receipt compact-flow">
		<h2>
			{h.individualResults
				? (!d.manual && h.playerResults?.[data.userId]) || '참가자별 정산 결과'
				: d.manual
					? d.slots
							.filter((_, i) => h.result[i] === 'W')
							.map((s) => s.name)
							.join(', ') || '승리 칸 없음'
					: h.result}
		</h2>
		{#if p || owner}
			<strong class="profit">내 순손익 {fmt(p ? p.net - p.stake : s.dealer - s.dealerBurn)}</strong>
			{#if p}<p>지급액 {fmt(p.net)}</p>{/if}
			<p>내 소각액 {fmt(p?.burn ?? s.dealerBurn)}</p>
		{/if}
		{#if !h.privateWagers || owner}<strong class="burn"
				><svg
					width="18"
					height="20"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					aria-hidden="true"
					><path d="M12 2C15 9 22 10 20 16A8 8 0 0 1 4 14Q4 10 8 7L9 11Q13 8 12 2Z" /></svg
				>
				전체 소각액 {fmt(s.burn)}</strong
			>{/if}
	</div>
{/snippet}

<style>
	.betting-layout {
		display: grid;
		grid-template-columns: minmax(0, 1fr) minmax(230px, 29%);
		gap: var(--gap);
		align-items: start;
	}
	.participant-stats {
		min-width: 0;
		padding: 12px;
		border: 1px solid var(--line);
		border-radius: 12px;
	}
	.participant-stats .own-total {
		background: color-mix(in srgb, #9255d7 15%, var(--surface));
	}
	@media (max-width: 760px) {
		.betting-layout {
			grid-template-columns: minmax(0, 1fr);
		}
	}

	.my-stake-swatch {
		display: inline-block;
		width: 0.9em;
		height: 0.9em;
		background: #9255d7;
		border: 2px solid #f7df9e;
		border-radius: 3px;
		vertical-align: -0.08em;
	}
	.dealer .slots button.my-stake {
		background: color-mix(in srgb, #9255d7 33%, var(--surface));
		box-shadow: inset 0 0 0 1px #f7df9e;
		opacity: 1;
	}
	.rules-table {
		overflow-x: auto;
	}
	.rules-table table {
		width: 100%;
		border-collapse: collapse;
		text-align: start;
	}
	.rules-table th,
	.rules-table td {
		padding: 10px;
		border-bottom: 1px solid var(--line);
		text-align: start;
		vertical-align: top;
		overflow-wrap: anywhere;
	}
	.rules-table thead {
		background: var(--raised);
		color: var(--muted);
	}
	.rules-table td:nth-child(2) {
		white-space: nowrap;
	}
	.rules-table .align-end {
		text-align: end;
	}
	.rules-table .amount {
		white-space: nowrap;
	}
	.round-log {
		margin-block-start: 12px;
	}
	.dealer .panel {
		padding: var(--padding);
	}
	.dealer .metrics {
		background: var(--raised);
		border-radius: 12px;
		padding: clamp(14px, 2vw, 22px);
		color: var(--muted);
		font-size: 0.83rem;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 135px), 1fr));
	}
	.metrics strong {
		color: var(--ink);
		margin-top: 4px;
		font-size: 1.2rem;
	}
	.outcomes {
		display: grid;
		gap: 9px;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 96px), 1fr));
	}
	.dealer .outcomes button,
	.dealer .slots button {
		white-space: normal;
		overflow-wrap: anywhere;
	}
	.dealer .slots button {
		border-radius: 13px;
		min-height: 120px;
		align-content: center;
	}
	.slot-total {
		font-size: 1.15rem;
	}
	.slots button span {
		color: var(--muted);
	}
	.dealer .person {
		padding: 11px 4px;
		border-bottom: 1px solid var(--line);
		font-size: 0.87rem;
	}
	.dealer .danger-action {
		color: var(--danger);
		background: transparent;
		border-color: #77454d;
		margin-inline-start: auto;
	}
	.danger-row {
		display: flex;
		border-top: 1px solid var(--line);
		padding-top: 16px;
	}
	.dealer details[open] > summary {
		margin-bottom: 14px;
	}
	.dealer .receipt {
		padding: 18px;
		background: var(--raised);
		border-radius: 12px;
		overflow-wrap: anywhere;
	}
	.dealer .page-header .form-inline {
		align-items: center;
		gap: 12px 20px;
	}
	.dealer .page-header .quiet-link {
		margin-inline-start: auto;
	}
	@media (max-width: 620px) {
		.dealer .page-header .quiet-link {
			margin-inline-start: 0;
		}
		.dealer .danger-action {
			width: 100%;
			margin-top: 8px;
		}
	}

	.metrics,
	.slots {
		display: grid;
		gap: 16px;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr));
	}
	.metrics strong,
	.slots button {
		display: grid;
		overflow-wrap: anywhere;
	}
	.slots button {
		width: 100%;
		gap: 5px;
		padding: 16px;
		height: auto;
	}
	.slots button:disabled {
		opacity: 0.8;
	}
	.person {
		display: flex;
		justify-content: space-between;
		flex-wrap: wrap;
		overflow-wrap: anywhere;
	}
	.profit {
		font-size: 1.5rem;
	}
	.burn {
		color: #ffc28a;
	}
	.burn svg {
		vertical-align: middle;
	}
	button[data-mark='W'] {
		color: var(--accent);
		border-color: currentColor;
	}
	button[data-mark='L'] {
		color: var(--danger);
	}
	button[data-mark='R'] {
		color: #94cafa;
	}
</style>

<script lang="ts">
	import DiscordProfile from '$lib/components/DiscordProfile.svelte';
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import Live from '$lib/components/CbpLive.svelte';
	import FluerAmount from '$lib/components/FluerAmount.svelte';
	import GuildMemberPicker, {
		type GuildMemberChoice
	} from '$lib/components/GuildMemberPicker.svelte';
	import { statusLabel } from '$lib/economy/fluer-display';
	import '$lib/components/cbp.css';

	let { data, form } = $props();
	let pending = $state(false);
	let selectedRecipient = $state<GuildMemberChoice | null>(null);
	let transferReset = $state(0);
	const endedTime = new Intl.DateTimeFormat('ko-KR', {
		dateStyle: 'medium',
		timeStyle: 'short',
		timeZone: 'Asia/Seoul'
	});
	let actionUrl = $derived((action: string) => `?/${action}&guild=${data.guildId}`);
	const submit: SubmitFunction = ({ cancel, formData }) => {
		if (pending) return cancel();
		pending = true;
		return async ({ update, result }) => {
			try {
				await update();
				if (result.type === 'success' && formData.has('recipient')) transferReset++;
			} finally {
				pending = false;
			}
		};
	};
</script>

{#snippet formKeys(requestId = false)}
	<input type="hidden" name="guildId" value={data.guildId} />
	{#if requestId}<input type="hidden" name="requestId" value={data.requestId} />{/if}
{/snippet}

<svelte:head><title>Fluer 베팅 대시보드 · Mountain</title></svelte:head>

<Live guildId={data.guildId} />
<main class="cbp page-flow">
	<header class="page-header">
		<a class="back-link" href={data.guildId ? `/?guild=${data.guildId}` : '/'}
			><span aria-hidden="true">←</span> 경제 대시보드</a
		>
		<div class="section-heading page-title">
			<h1>베팅 대시보드</h1>
			{#if data.guildId}
				<form method="GET" class="server-select form-inline">
					<label
						>Discord 서버
						<select name="guild" value={data.guildId}>
							{#each data.guilds as guild (guild.id)}<option value={guild.id}>{guild.name}</option
								>{/each}
						</select>
					</label>
					<button>전환</button>
				</form>
			{/if}
		</div>
	</header>

	{#if !data.guildId}
		<div class="panel empty">이용 가능한 서버가 없습니다.</div>
	{:else}
		{#if form?.message}<p class="notice" role="status">{form.message}</p>{/if}

		{#if data.personal}
			<section class="panel wallet-panel" aria-labelledby="wallet-title">
				<header class="section-heading panel-heading">
					<h2 id="wallet-title">내 Fluer 지갑</h2>
					{#if data.personal.purchaseEnabled && !form?.quote && data.personal.purchasePrice}
						<form
							method="POST"
							action={actionUrl('quote')}
							use:enhance={submit}
							class="form-inline"
						>
							{@render formKeys()}
							<span class="muted price-caption"
								>{data.personal.purchasePrice}
								{data.personal.currencyUnit} → <FluerAmount
									value={data.personal.purchaseQuantity}
								/></span
							>
							<button class="button-primary" disabled={pending}>Fluer 구매</button>
						</form>
					{:else if !data.personal.purchaseEnabled}
						<span class="muted">구매 중지</span>
					{/if}
				</header>

				<dl class="metric-grid wallet-metrics">
					<div class="metric metric-featured">
						<dt>잔액</dt>
						<dd><FluerAmount value={data.personal.balance} /></dd>
					</div>
					<div class="metric">
						<dt>오늘 베팅액</dt>
						<dd><FluerAmount value={data.personal.wagered} /></dd>
					</div>
					<div class="metric">
						<dt>구매율</dt>
						<dd>
							<FluerAmount
								value={data.personal.purchaseRate}
								perUnit={data.personal.currencyUnit}
							/>
						</dd>
					</div>
				</dl>

				<div class="wallet-policy">
					<p>총유통량 <strong><FluerAmount value={data.personal.totalSupply} /></strong></p>
					{#if data.personal.purchaseLimit !== null}
						<p>
							일일 구매 한도 <strong><FluerAmount value={data.personal.purchaseLimit} /></strong>
						</p>
					{/if}
				</div>

				{#if form?.quote}
					<form
						method="POST"
						action={actionUrl('purchase')}
						class="notice section-heading"
						use:enhance={submit}
					>
						{@render formKeys()}
						<input type="hidden" name="quoteId" value={form.quote.id} />
						<div class="compact-flow">
							<strong
								>{form.quote.price}
								{data.personal.currencyUnit} → <FluerAmount value={form.quote.quantity} /></strong
							>
							<p>구매에 사용한 {data.personal.currencyUnit}은 소각되며 역환전할 수 없습니다.</p>
						</div>
						<div class="form-inline">
							<a class="quiet-link" href={`/bets?guild=${data.guildId}`}>취소</a>
							<button class="button-primary" disabled={pending}>구매 확인</button>
						</div>
					</form>
				{/if}

				{#if !data.personal.purchasePrice && data.personal.purchaseEnabled}
					<p class="notice">현재 설정으로 구매가를 계산할 수 없습니다.</p>
				{/if}

				<div class="wallet-disclosures">
					<details>
						<summary>Fluer 송금</summary>
						<form
							method="POST"
							action={actionUrl('transfer')}
							use:enhance={submit}
							class="form-inline"
						>
							{@render formKeys(true)}
							{#key transferReset}
								<GuildMemberPicker
									guildId={data.guildId}
									name="recipient"
									bind:selected={selectedRecipient}
								/>
							{/key}
							<label
								>보낼 Fluer
								<input name="amount" inputmode="numeric" pattern={'[1-9][0-9]{0,19}'} required />
							</label>
							<button disabled={pending || !selectedRecipient}>송금</button>
						</form>
					</details>
				</div>
			</section>
		{/if}

		<section class="game-list" aria-labelledby="games-title">
			<div class="section-heading">
				<h2 id="games-title">
					게임 목록 <span class="game-count"
						>{data.sessions.length + (data.dealers?.length ?? 0)}</span
					>
				</h2>
				{#if !data.maintenance}
					<form
						method="POST"
						action={actionUrl('create')}
						class="form-inline create-game"
						use:enhance={submit}
					>
						{@render formKeys(true)}
						<label class="sr-only" for="game-title">새 게임 이름</label>
						<input
							id="game-title"
							name="title"
							maxlength="80"
							placeholder="새 게임 이름"
							required
						/>
						<button class="button-primary" disabled={pending}>CBP 개설</button>
						<a class="quiet-link" href={`/bets/dealer/new?guild=${data.guildId}`}
							>딜러 테이블 개설</a
						>
					</form>
				{/if}
			</div>
			{#if data.maintenance}
				<p class="notice" role="status">기존 TOKUN 판돈을 이전하는 중입니다.</p>
			{:else if !data.sessions.length && !data.dealers?.length}
				<div class="panel empty">
					<p>아직 개설된 게임이 없습니다.</p>
				</div>
			{:else}
				<div class="game-grid">
					{#each data.dealers ?? [] as t}
						<a class="panel game-card" href={`/bets/dealer/${t.id}?guild=${data.guildId}`}>
							<div class="section-heading">
								<span class="status-tag">{t.status}</span>{t.seq ? `${t.seq}번째 판` : '첫 판 대기'}
							</div>
							<h3>{t.title}</h3>
							<p class="muted">
								딜러 <DiscordProfile
									name={t.profile?.username ?? t.owner}
									profile={t.profile}
									userId={t.owner}
								/>
							</p>
						</a>
					{/each}
					{#each data.sessions as session (session.id)}
						<a class="panel game-card" href={`/bets/${session.id}?guild=${data.guildId}`}>
							<div class="section-heading">
								<span class="status-tag" data-status={session.status}
									>{statusLabel(session.status)}</span
								>
								<span class="muted">{session.sequence}번째 판</span>
							</div>
							<div class="compact-flow">
								<h3>{session.title}</h3>
								<p class="muted">
									개설자 <DiscordProfile
										name={session.ownerName}
										profile={session.ownerProfile}
										userId={session.ownerId}
									/>
								</p>
							</div>
							<dl class="compact-metrics card-pot">
								<div>
									<dt>전체 판돈</dt>
									<dd><FluerAmount value={session.pot} /></dd>
								</div>
								<div>
									<dt>참가자</dt>
									<dd>{session.participantCount}명</dd>
								</div>
							</dl>
							{#if session.condition}
								<dl class="compact-metrics card-rules">
									<div>
										<dt>기본금</dt>
										<dd><FluerAmount value={session.condition.baseAmount} /></dd>
									</div>
									<div>
										<dt>Jump</dt>
										<dd>×{session.condition.multiplier}</dd>
									</div>
									<div>
										<dt>최대</dt>
										<dd><FluerAmount value={session.maximum!} /></dd>
									</div>
								</dl>
							{/if}
							<footer class="card-meta">
								<span class="game-id">#{session.id}</span>
								<span aria-hidden="true" class="card-arrow">↗</span>
							</footer>
						</a>
					{/each}
				</div>
			{/if}
		</section>
		{#if data.pastSessions}
			{@const past = data.pastSessions}
			<section class="game-list" aria-labelledby="past-games-title">
				<h2 id="past-games-title">과거 게임들</h2>

				{#if past.games.length}
					<div class="game-grid">
						{#each past.games as game (game.id)}
							<a
								class="panel game-card"
								href={`/bets/${game.dealer ? 'dealer/' : ''}${game.id}?guild=${data.guildId}`}
							>
								<div class="section-heading">
									<span class="status-tag">{game.dealer ? '딜러 테이블' : 'CBP'} · 종료</span>
									<time class="muted" datetime={game.endedAt}
										>{endedTime.format(new Date(game.endedAt))} KST</time
									>
								</div>
								<div class="compact-flow">
									<h3>{game.title}</h3>
									<p class="muted">
										개설자 <DiscordProfile
											name={game.ownerName}
											profile={game.ownerProfile}
											userId={game.ownerId}
										/>
									</p>
								</div>
								<footer class="card-meta">
									<span class="muted">총 {game.roundCount}판</span>
									<span aria-hidden="true" class="card-arrow">↗</span>
								</footer>
							</a>
						{/each}
					</div>
				{:else}
					<div class="panel empty"><p>이 페이지에 종료된 게임이 없습니다.</p></div>
				{/if}
				{#if past.page > 1 || past.hasNext}
					<nav class="form-inline" aria-label="과거 게임 목록 페이지">
						{#if past.page > 1}
							<a
								class="quiet-link"
								href={`?guild=${data.guildId}&past=${past.page - 1}#past-games-title`}>이전</a
							>
						{/if}
						<span class="muted">{past.page}페이지</span>
						{#if past.hasNext}
							<a
								class="quiet-link"
								href={`?guild=${data.guildId}&past=${past.page + 1}#past-games-title`}>다음</a
							>
						{/if}
					</nav>
				{/if}
			</section>
		{/if}
	{/if}
</main>

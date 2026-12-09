<script lang="ts">
	import { enhance } from '$app/forms';
	import Live from '$lib/components/CbpLive.svelte';
	import '$lib/components/cbp.css';
	import { displayFluer, statusLabel } from '$lib/economy/fluer-display';
	let { data, form } = $props();
</script>

<svelte:head><title>Fluer 베팅 대시보드 · Mountain</title></svelte:head>

<Live guildId={data.guildId} />
<main class="cbp stack">
	<header class="topline">
		<h1>베팅 대시보드</h1>
		<a href={data.guildId ? `/?guild=${data.guildId}` : '/'}>경제 대시보드</a>
	</header>

	{#if !data.guildId}
		<p>이용 가능한 서버가 없습니다.</p>
	{:else}
		<div class="topline">
			<form method="GET" class="controls">
				<label
					>Discord 서버
					<select name="guild" value={data.guildId}>
						{#each data.guilds as guild}<option value={guild.id}>{guild.name}</option>{/each}
					</select>
				</label>
				<button>전환</button>
			</form>
			{#if !data.maintenance}
				<form method="POST" action={`?/create&guild=${data.guildId}`} class="controls" use:enhance>
					<input type="hidden" name="guildId" value={data.guildId} />
					<input type="hidden" name="requestId" value={data.requestId} />
					<label>새 게임 이름<input name="title" maxlength="80" required /></label>
					<button>게임 개설</button>
				</form>
			{/if}
		</div>

		{#if form?.message}<p class="notice" role="status">{form.message}</p>{/if}
		{#if data.personal}
			<section class="panel stack-compact">
				<h2>내 Fluer 지갑</h2>
				<dl class="metrics number">
					<div>
						<dt>잔액</dt>
						<dd>{displayFluer(data.personal.balance)}</dd>
					</div>
					<div>
						<dt>오늘 베팅액</dt>
						<dd>{displayFluer(data.personal.wagered)}</dd>
					</div>
					<div>
						<dt>남은 일일 한도</dt>
						<dd>{displayFluer(data.personal.allowance)}</dd>
					</div>
					<div>
						<dt>구매율</dt>
						<dd>{displayFluer(data.personal.purchaseRate)}/TOKUN</dd>
					</div>
				</dl>
				<p class="muted">
					한국 시간 기준 · 일일 베팅 한도 {displayFluer(data.personal.dailyLimit)} · 출석 보상 {displayFluer(
						data.personal.attendanceReward
					)}
				</p>
				<p class="muted">
					총유통량 {displayFluer(data.personal.totalSupply)} · 누적 발행 {displayFluer(
						data.personal.totalMinted
					)} · 누적 소각 {displayFluer(data.personal.totalBurned)}
				</p>
				{#if form?.quote}
					<form
						method="POST"
						action={`?/purchase&guild=${data.guildId}`}
						class="notice stack-compact"
						use:enhance
					>
						<input type="hidden" name="guildId" value={data.guildId} />
						<input type="hidden" name="quoteId" value={form.quote.id} />
						<p>
							{form.quote.price} TOKUN을 소각하고 {displayFluer(form.quote.quantity)}를 받습니다.
							역환전은 불가능합니다.
						</p>
						<div class="controls">
							<button>구매 확인</button><a href={`/bets?guild=${data.guildId}`}>취소</a>
						</div>
					</form>
				{:else if data.personal.purchaseEnabled}
					<form method="POST" action={`?/quote&guild=${data.guildId}`} use:enhance class="controls">
						<input type="hidden" name="guildId" value={data.guildId} />
						<button>구매 견적</button>
						<span class="muted"
							>{data.personal.purchasePrice} TOKUN → {displayFluer(
								data.personal.purchaseQuantity
							)}</span
						>
						{#if data.personal.purchaseLimit !== null}
							<small>하루 최대 구매량 {displayFluer(data.personal.purchaseLimit)}</small>
						{/if}
					</form>
				{:else}
					<p class="muted">TOKUN 구매가 중지되어 있습니다.</p>
				{/if}
				<details>
					<summary>Fluer 송금</summary>
					<form
						method="POST"
						action={`?/transfer&guild=${data.guildId}`}
						use:enhance
						class="controls"
					>
						<input type="hidden" name="guildId" value={data.guildId} />
						<input type="hidden" name="requestId" value={data.requestId} />
						<label
							>받는 사람 Discord ID<input
								name="recipient"
								inputmode="numeric"
								pattern={'[0-9]{17,20}'}
								required
							/></label
						>
						<label
							>보낼 Fluer<input
								name="amount"
								inputmode="numeric"
								pattern={'[1-9][0-9]{0,19}'}
								required
							/></label
						>
						<button>송금</button>
					</form>
				</details>
			</section>
		{/if}

		<section class="stack-compact">
			<h2>게임 목록</h2>
			{#if data.maintenance}
				<p class="notice">기존 TOKUN 판돈을 이전하는 중입니다.</p>
			{:else if !data.sessions.length}
				<p class="muted">아직 개설된 게임이 없습니다.</p>
			{:else}
				<div class="grid">
					{#each data.sessions as session (session.id)}
						<a
							class="panel card-link stack-compact"
							href={`/bets/${session.id}?guild=${data.guildId}`}
						>
							<div class="topline">
								<h3>{session.title}</h3>
								<small>{statusLabel(session.status)}</small>
							</div>
							<small>#{session.id} · {session.ownerName}</small>
							<p>
								{session.sequence}번째 판 · {session.participantCount}명 · 판돈 {displayFluer(
									session.pot
								)}
							</p>
							{#if session.condition}
								<small
									>기본금 {displayFluer(session.condition.baseAmount)} · Jump ×{session.condition
										.multiplier} · 최대 {displayFluer(session.maximum!)}</small
								>
							{/if}
						</a>
					{/each}
				</div>
			{/if}
		</section>
	{/if}
</main>

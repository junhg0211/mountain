<script lang="ts">
	import DiscordProfile from '$lib/components/DiscordProfile.svelte';
	import { enhance } from '$app/forms';
	import { invalidate } from '$app/navigation';
	import type { SubmitFunction } from '@sveltejs/kit';
	import Live from '$lib/components/CbpLive.svelte';
	import TurnSound from '$lib/components/CbpTurnSound.svelte';
	import FluerAmount from '$lib/components/FluerAmount.svelte';
	import { statusLabel } from '$lib/economy/fluer-display';
	import '$lib/components/cbp.css';
	import {
		RESERVATION_BUTTONS,
		reservationIncrease,
		reservationLabel,
		resolveReservation,
		type ReservationButton
	} from '$lib/economy/betting-reservations';

	let { data, form } = $props();
	let view = $derived(data.view);
	let round = $derived(view.round);
	let upcoming = $derived(view.upcoming);
	let host = $derived(data.canManage || view.ownerId === view.userId);
	let owner = $derived(view.ownerId === view.userId);
	let pending = $state(false);
	let moveUrl = $derived(`?/move&guild=${data.guildId}`);
	let turnPlayer = $derived(
		view.participants.find((player) => player.userId === round?.turnUserId)
	);
	let isMyTurn = $derived(Boolean(round?.turnUserId && round.turnUserId === view.userId));
	const playerActionLabels = new Map([
		['CHECK', '체크'],
		['CALL', '콜'],
		['UP', '하프'],
		['JUMP', '레이즈'],
		['ALL_IN', '올인'],
		['FOLD', '기권'],
		['TIMEOUT_FOLD', '시간 초과 기권']
	]);

	let showBalances = $derived(view.participants.some((player) => player.balance !== null));
	let hasPayout = $derived(view.participants.some((player) => player.payout !== null));

	let submittingReservation = false;
	let actionForm: HTMLFormElement | undefined = $state();
	let reservation = $state<{
		scope: string;
		action: ReservationButton;
		ceiling: number | null;
	} | null>(null);
	let reservationScope = $derived(
		round?.status === 'BETTING'
			? JSON.stringify([data.guildId, view.userId, view.id, view.sequence, round.stage])
			: null
	);
	let localReservation = $derived(reservation?.scope === reservationScope ? reservation : null);
	let reservedAction = $derived(localReservation?.action ?? view.personal?.reservedAction);
	let reservationCeiling = $derived(
		localReservation ? localReservation.ceiling : (view.personal?.reservationCeiling ?? null)
	);

	function reserve(action: ReservationButton) {
		if (!round || !reservationScope || !view.personal?.canReserve || view.personal.reservedAction)
			return;
		const increase = reservationIncrease(action);
		reservation = {
			scope: reservationScope,
			action,
			ceiling:
				increase === null ? null : Math.min(round.condition.maxCounter, round.counter + increase)
		};
	}

	$effect(() => {
		if (!reservation) return;
		if (
			!localReservation ||
			!round ||
			view.personal?.reservedAction ||
			(!isMyTurn && !view.personal?.canReserve)
		) {
			reservation = null;
			return;
		}
		if (!isMyTurn || pending || !actionForm) return;
		const action = resolveReservation(
			localReservation.action,
			localReservation.ceiling,
			round.counter,
			view.personal?.committed !== round.target
		);
		const button = action
			? actionForm.querySelector<HTMLButtonElement>(`button[name="action"][value="${action}"]`)
			: null;
		reservation = null;
		if (
			button &&
			!button.disabled &&
			(round.turnDeadline === null || Date.now() < round.turnDeadline)
		) {
			submittingReservation = true;
			try {
				actionForm.requestSubmit(button);
			} finally {
				submittingReservation = false;
			}
		}
	});

	let now = $state(Date.now());
	let remainingSeconds = $derived(
		round?.turnDeadline == null ? null : Math.max(0, Math.ceil((round.turnDeadline - now) / 1000))
	);
	$effect(() => {
		if (round?.turnDeadline == null) return;
		now = Date.now();
		const timer = setInterval(() => (now = Date.now()), 250);
		return () => clearInterval(timer);
	});

	const submit: SubmitFunction = ({ cancel, formData }) => {
		if (pending) return cancel();
		pending = true;
		if (submittingReservation) formData.set('webReservation', 'true');
		return async ({ result, update }) => {
			try {
				if (result.type === 'success' || (result.type === 'failure' && result.status === 409))
					await invalidate('cbp:live');
				await update({ reset: false, invalidateAll: false });
			} finally {
				pending = false;
			}
		};
	};
</script>

{#snippet fields(operation?: string)}
	<input type="hidden" name="guildId" value={data.guildId} />
	<input type="hidden" name="requestId" value={data.requestId} />
	<input type="hidden" name="sequence" value={view.sequence} />
	<input type="hidden" name="version" value={view.version} />
	<input type="hidden" name="turn" value={round?.token ?? ''} />
	{#if operation}<input type="hidden" name="operation" value={operation} />{/if}
{/snippet}

{#snippet conditionFields(entry?: NonNullable<typeof view.upcoming>['condition'])}
	<label
		>기본금 (Fluer)
		<input
			name="base"
			value={entry?.baseAmount ?? ''}
			inputmode="numeric"
			pattern={'[1-9][0-9]{0,19}'}
			required
		/>
	</label>
	<label
		>Jump 배수
		<input
			name="multiplier"
			value={entry?.multiplier ?? ''}
			inputmode="decimal"
			placeholder={view.personal?.defaultMultiplier ?? '2'}
		/>
	</label>
	<label
		>최대 카운터
		<input name="maxCounter" type="number" min="0" max="64" value={entry?.maxCounter} required />
	</label>
{/snippet}

<svelte:head><title>{view.title} · Fluer 베팅</title></svelte:head>

<Live guildId={data.guildId} fastFallback={Boolean(localReservation)} />
<main class="cbp page-flow">
	<header class="page-header">
		<a class="back-link" href={`/bets?guild=${data.guildId}`}
			><span aria-hidden="true">←</span> 베팅 대시보드</a
		>
		<div class="compact-flow">
			<h1>{view.title}</h1>
			<div class="game-byline">
				<span>개설자 <DiscordProfile name={view.ownerName} profile={view.ownerProfile} userId={view.ownerId} /></span><span class="game-id">#{view.id}</span>
				{#if !view.ended}
					<TurnSound
						scope={JSON.stringify([data.guildId, view.userId, view.id])}
						agreementEventId={round?.agreementEventId ?? null}
						events={view.events}
						turn={isMyTurn && round && remainingSeconds !== 0 ? `${view.id}:${round.token}` : null}
					/>
				{/if}
			</div>
		</div>
	</header>
	{#if form?.message}<p class="notice" role="status">{form.message}</p>{/if}

	<div class="board-columns">
		<div class="board-main">
			{#if view.ended}
				<p class="notice">종료된 게임입니다.</p>
			{:else if !view.active}
				<section class="panel lobby-panel">
					<header class="section-heading panel-heading">
						<h2>{view.sequence + 1}번째 판</h2>
						<span class="status-tag" data-status="WAITING">참가 대기</span>
					</header>
					<div class="body-flow">
						{#if view.lobby.length}
							<form method="POST" action={moveUrl} use:enhance={submit}>
								{@render fields('remove-player')}
								<ul class="lobby-roster" aria-label="다음 판 참가자">
									{#each view.lobby as member (member.userId)}
										<li>
											<span><DiscordProfile name={member.name} profile={member.profile} userId={member.userId} /></span>
											{#if owner && member.userId !== view.userId}
												<button
													type="submit"
													name="targetUserId"
													value={member.userId}
													aria-label={`${member.name} 님을 다음 판에서 내보내기`}
													disabled={pending}>내보내기</button
												>
											{/if}
										</li>
									{/each}
								</ul>
							</form>
						{:else}
							<p class="muted">아직 참가자가 없습니다.</p>
						{/if}
						{#if view.sequence > 0}
							<p class="muted">직전 판 참가자는 다음 판에 자동 등록됩니다.</p>
						{/if}
						{#if upcoming}
							<p class="muted">
								판이 시작되면 참가자마다 기본금 <strong
									><FluerAmount value={upcoming.condition.baseAmount} /></strong
								>이 차감됩니다.
								{#if upcoming.reusesCondition}직전 판과 같은 조건으로 진행합니다.{/if}
							</p>
						{:else}
							<p class="muted">개설자가 조건을 추가하면 첫 판을 시작할 수 있습니다.</p>
						{/if}
						<form method="POST" action={moveUrl} use:enhance={submit} class="form-inline">
							{@render fields()}
							{#if view.personal?.joined}
								<button name="operation" value="leave" disabled={pending}>참가 취소</button>
							{:else}
								<button
									class:button-primary={!host}
									name="operation"
									value="join"
									disabled={pending}>다음 판 참가</button
								>
							{/if}
							{#if host}
								<button
									class="button-primary"
									name="operation"
									value="start"
									disabled={pending || view.lobby.length < 2 || !upcoming}>판 시작</button
								>
							{/if}
						</form>
					</div>
				</section>
			{/if}

			{#if host && !view.active && !view.ended}
				<form method="POST" action={moveUrl} use:enhance={submit} class="form-inline">
					{@render fields('end')}
					<button class="button-danger" disabled={pending}>게임 종료</button>
				</form>
			{/if}

			{#if round}
				<section class="panel round-panel" class:my-turn={isMyTurn}>
					<div class="round-overview">
						<header class="section-heading">
							<div class="round-title">
								<h2>{round.sequence}번째 판 · 베팅 {round.stage}단계</h2>
								<span class="status-tag" data-status={round.status}
									>{statusLabel(round.status)}</span
								>
							</div>
							{#if isMyTurn}
								<strong class="turn-note"
									>내 차례{#if remainingSeconds !== null}
										· {remainingSeconds}초{/if}</strong
								>
							{:else if turnPlayer}
								<span class="turn-note"
									>현재 차례 <strong><DiscordProfile name={turnPlayer.name} profile={turnPlayer.profile} userId={turnPlayer.userId} /></strong>{#if remainingSeconds !== null}
										· {remainingSeconds}초{/if}</span
								>
							{/if}
						</header>
						{#if round.allCalled}
							<p class="notice round-notice" role="status">
								<span aria-hidden="true">✓</span>
								<strong>전원 콜</strong>
								<span>남은 플레이어가 현재 베팅액을 맞췄습니다.</span>
							</p>
						{:else if round.endedByFold}
							<p class="notice round-notice" role="status">
								<span aria-hidden="true">✓</span>
								<strong>기권으로 베팅 단계 종료</strong>
							</p>
						{/if}
						<div class="round-score">
							<div class="counter">
								<span>현재 카운터</span>
								<strong>{round.counter}</strong>
							</div>
							<dl class="round-metrics">
								<div class="target-metric">
									<dt>목표 베팅액</dt>
									<dd><FluerAmount value={round.target} /></dd>
								</div>
								<div>
									<dt>전체 판돈</dt>
									<dd><FluerAmount value={round.grossPot} /></dd>
								</div>
								<div>
									<dt>최대 베팅액</dt>
									<dd><FluerAmount value={round.maximum} /></dd>
								</div>
							</dl>
						</div>
					</div>
					<dl class="compact-metrics round-rules">
						<div>
							<dt>기본금</dt>
							<dd><FluerAmount value={round.condition.baseAmount} /></dd>
						</div>
						<div>
							<dt>Jump</dt>
							<dd>×{round.condition.multiplier}</dd>
						</div>
						<div>
							<dt>Up</dt>
							<dd>×{round.condition.upMultiplier}</dd>
						</div>
						<div>
							<dt>최대 카운터</dt>
							<dd>{round.condition.maxCounter}</dd>
						</div>
					</dl>
					{#if round.status === 'BETTING'}
						<div class="action-panel">
							<form
								method="POST"
								action={moveUrl}
								use:enhance={submit}
								class="action-grid"
								bind:this={actionForm}
								aria-label="베팅 행동"
							>
								{@render fields('act')}
								{#each view.actions as action (action.action)}
									<button
										name="action"
										value={action.action}
										disabled={pending || !action.eligible || remainingSeconds === 0}
										class:button-primary={action.action === 'CALL'}
										class:button-danger={action.action === 'FOLD'}
									>
										<strong>{action.action === 'ALL_IN' ? 'ALL-IN' : action.action}</strong>
										<span class="action-cost">
											{#if action.additional === null}—{:else}<FluerAmount
													value={action.additional}
													prefix="+"
												/>{/if}
										</span>
									</button>
								{/each}
							</form>
							{#if view.personal?.canReserve || reservedAction}
								<div class="form-inline" role="group" aria-label="행동 예약">
									{#each RESERVATION_BUTTONS as action (action)}
										<button
											type="button"
											aria-pressed={reservedAction === action}
											class:button-primary={reservedAction === action}
											disabled={!view.personal?.canReserve ||
												Boolean(view.personal?.reservedAction)}
											onclick={() => reserve(action)}
										>
											{reservationLabel(action, '콜', '유지 CALL', '유지 UP')}
										</button>
									{/each}
									{#if view.personal?.reservedAction}
										<form method="POST" action={moveUrl} use:enhance={submit}>
											{@render fields('reserve')}
											<input type="hidden" name="stage" value={round.stage} />
											<button name="reservation" value="clear" disabled={pending}
												>서버 예약 취소</button
											>
										</form>
									{:else if localReservation}
										<button type="button" onclick={() => (reservation = null)}>예약 취소</button>
									{/if}
								</div>
								{#if reservationCeiling !== null}
									<p class="muted">
										{#if reservedAction === 'SAME_UP'}
											카운터 {reservationCeiling}에서 UP · +1이면 CALL
										{:else}
											콜 한도 · 카운터 {reservationCeiling} · 초과 시
											{reservedAction === 'CALL_FOLD' ? '폴드' : '직접 선택'}
										{/if}
									</p>
								{/if}
								<p class="muted">웹 예약은 이 화면을 열어 둔 동안 실행됩니다.</p>
							{/if}
							<details class="action-help">
								<summary>올인 규칙</summary>
								<p>
									Call에 필요한 금액 이하에서 가능한 전액을 냅니다. 올인 후 승자 후보로 남고 추가
									베팅은 하지 않습니다.
								</p>
							</details>
						</div>
					{:else if round.canAdvance}
						<div class="action-panel">
							<p class="muted">
								현재 단계가 마감됐습니다. 진행자는 같은 판돈으로 다음 베팅 단계를 열 수 있습니다.
							</p>
							{#if host}
								<form method="POST" action={moveUrl} use:enhance={submit} class="form-inline">
									{@render fields('advance')}
									<button class="button-primary" disabled={pending}>다음 베팅 단계 시작</button>
								</form>
							{/if}
						</div>
					{/if}
				</section>

				<section class="panel data-panel">
					<header class="section-heading panel-heading">
						<h2>플레이어</h2>
						<span class="subtle-count">{view.participants.length}명</span>
					</header>
					<!-- svelte-ignore a11y_no_noninteractive_tabindex (Keep scrollable tables keyboard accessible.) -->
					<div class="table-scroll" role="region" aria-label="플레이어 표" tabindex="0">
						<table>
							<thead>
								<tr>
									<th scope="col">이름</th>
									<th scope="col">상태</th>
									<th scope="col" class="align-end">수락 카운터</th>
									<th scope="col" class="align-end">지불액</th>
									{#if showBalances}<th scope="col" class="align-end">Fluer 잔액</th>{/if}
									{#if hasPayout}<th scope="col" class="align-end">배분액</th>{/if}
								</tr>
							</thead>
							<tbody>
								{#each view.participants as player (player.userId)}
									<tr
										class:current-player={player.userId === round.turnUserId}
										class:folded-player={player.folded}
									>
										<th scope="row"><DiscordProfile name={player.name} profile={player.profile} userId={player.userId} /></th>
										<td>
											<div class="player-status">
												{#if player.userId === round.turnUserId}<span>행동 차례</span>{/if}
												{#if player.lastAction}
													<span class="player-action"
														>{playerActionLabels.get(player.lastAction)}</span
													>
												{:else if player.userId !== round.turnUserId}
													<span>참가</span>
												{/if}
											</div>
										</td>
										<td class="align-end">{player.acceptedCounter}</td>
										<td class="align-end"><FluerAmount value={player.committed} /></td>
										{#if showBalances}
											<td class="align-end">
												{#if player.balance !== null}<FluerAmount
														value={player.balance}
													/>{:else}—{/if}
											</td>
										{/if}
										{#if hasPayout}
											<td class="align-end"
												>{#if player.payout === null}—{:else}<FluerAmount
														value={player.payout}
													/>{/if}</td
											>
										{/if}
									</tr>
								{/each}
							</tbody>
						</table>
					</div>

					{#if round.status === 'SETTLED'}
						<p class="table-note">
							판돈 소각액 <strong><FluerAmount value={round.fee} /></strong> · 공동 승자에게 균등 배분하며,
							나머지는 사용자 ID 오름차순으로 지급합니다.
						</p>
					{/if}
					{#if host && view.active}
						<div class="host-actions">
							{#if round.status === 'BETTING_CLOSED' || round.status === 'SETTLEMENT_PENDING'}
								<form method="POST" action={moveUrl} use:enhance={submit} class="body-flow">
									{@render fields('result')}
									<fieldset class="winner-picker">
										<legend>최종 승자 선택</legend>
										<div class="form-inline">
											{#each view.participants.filter((p) => !p.folded) as player (player.userId)}
												<label class="check"
													><input
														type="checkbox"
														name="winner"
														value={player.userId}
													/><DiscordProfile name={player.name} profile={player.profile} userId={player.userId} /></label
												>
											{/each}
										</div>
									</fieldset>
									<div><button class="button-primary" disabled={pending}>정산 확정</button></div>
								</form>
							{/if}
							<form method="POST" action={moveUrl} use:enhance={submit} class="form-inline">
								{@render fields()}
								{#if round.status === 'BETTING'}
									<button name="operation" value="finish" disabled={pending || !round.canFinish}
										>베팅 마무리</button
									>
									<button
										name="operation"
										value={round.finishReserved ? 'clear-finish-reservation' : 'finish-reservation'}
										disabled={pending}
										aria-pressed={round.finishReserved}
									>
										{round.finishReserved ? '마무리 예약 취소' : '베팅 마무리 예약'}
									</button>
								{:else if round.canReopen}
									<button name="operation" value="reopen" disabled={pending}>마무리 취소</button>
								{/if}
								<button name="operation" value="cancel" class="button-danger" disabled={pending}
									>판 무효화 및 환불</button
								>
							</form>
							{#if round.finishReserved}
								<p class="muted">현재 베팅 단계가 끝나면 자동으로 마무리합니다.</p>
							{:else if round.status === 'BETTING' && !round.canFinish}
								<p class="muted">남은 플레이어가 현재 베팅액을 맞추면 마무리할 수 있습니다.</p>
							{/if}
						</div>
					{/if}
				</section>
			{/if}

			{#if view.events.length}
				<section class="panel data-panel">
					<header class="section-heading panel-heading"><h2>최근 행동</h2></header>
					<!-- svelte-ignore a11y_no_noninteractive_tabindex (Keep scrollable tables keyboard accessible.) -->
					<div class="table-scroll" role="region" aria-label="최근 행동 표" tabindex="0">
						<table>
							<thead
								><tr
									><th scope="col">플레이어</th><th scope="col">행동</th><th
										scope="col"
										class="align-end">카운터</th
									><th scope="col" class="align-end">금액</th></tr
								></thead
							>
							<tbody>
								{#each view.events as event}
									<tr>
										<th scope="row"><DiscordProfile name={event.name} profile={event.profile} userId={event.userId} /></th>
										<td
											>{event.action === 'STAGE_START'
												? '다음 단계 시작'
												: event.action === 'TIMEOUT_FOLD'
													? '시간 초과 기권'
													: event.action === 'REOPEN'
														? '마무리 취소'
														: event.action === 'CALL' && event.amount === '0'
															? '체크'
															: event.action}</td
										>
										<td class="align-end">{event.before} → {event.after}</td>
										<td class="align-end"><FluerAmount value={event.amount} /></td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				</section>
			{/if}
			{#if view.pastRounds.length}
				<section class="panel data-panel">
					<header class="section-heading panel-heading">
						<h2>이전 라운드</h2>
						{#if view.pastRounds.length === 10}<span class="subtle-count">최근 10개</span>{/if}
					</header>
					<!-- svelte-ignore a11y_no_noninteractive_tabindex (Keep scrollable tables keyboard accessible.) -->
					<div class="table-scroll" role="region" aria-label="이전 라운드 표" tabindex="0">
						<table>
							<thead>
								<tr>
									<th scope="col">판</th>
									<th scope="col">결과</th>
									<th scope="col">조건</th>
									<th scope="col" class="align-end">전체 판돈</th>
								</tr>
							</thead>
							<tbody>
								{#each view.pastRounds as past (past.sequence)}
									<tr>
										<th scope="row">{past.sequence}번째 판</th>
										<td>
											{statusLabel(past.status)}
											{#each past.payouts as payout (payout.userId)}
												<div><DiscordProfile name={payout.name} profile={payout.profile} userId={payout.userId} /> · <FluerAmount value={payout.amount} prefix="+" /></div>
											{/each}
										</td>
										<td
											><FluerAmount value={past.condition.baseAmount} /> · Jump ×{past.condition
												.multiplier} · 최대 {past.condition.maxCounter}</td
										>
										<td class="align-end"><FluerAmount value={past.grossPot} /></td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				</section>
			{/if}
		</div>

		<aside class="board-aside">
			{#if view.personal}
				<section class="panel wallet-panel side-wallet">
					<header class="section-heading panel-heading"><h2>내 Fluer 지갑</h2></header>
					<dl class="metric-grid side-metrics">
						<div class="metric metric-featured">
							<dt>잔액</dt>
							<dd><FluerAmount value={view.personal.balance} /></dd>
						</div>
						<div class="metric">
							<dt>오늘 베팅액</dt>
							<dd><FluerAmount value={view.personal.wagered} /></dd>
						</div>
						<div class="metric">
							<dt>현재 판 지불액</dt>
							<dd><FluerAmount value={view.personal.committed} /></dd>
						</div>
						<div class="metric">
							<dt>최대 추가 부담액</dt>
							<dd><FluerAmount value={view.personal.maximumAdditional} /></dd>
						</div>
					</dl>
					<dl class="side-rate">
						<div>
							<dt>Fluer 구매 가격</dt>
							<dd>
								{#if view.personal.purchaseEnabled && view.personal.purchasePrice}
									{view.personal.purchasePrice}
									{view.personal.currencyUnit} / <FluerAmount
										value={view.personal.purchaseQuantity}
									/>
								{:else}—{/if}
							</dd>
						</div>
					</dl>
				</section>
			{/if}

			<section class="panel queue-panel">
				<header class="section-heading panel-heading">
					<h2>조건 대기열</h2>
					<span class="subtle-count">{view.queue.length}개</span>
				</header>
				{#if upcoming?.reusesCondition}
					<div class="queue-item">
						<div class="section-heading">
							<h3>{upcoming.sequence}번째 판 · 자동 적용</h3>
							<strong class="queue-base"
								><FluerAmount value={upcoming.condition.baseAmount} /></strong
							>
						</div>
						<dl class="compact-metrics queue-rules">
							<div>
								<dt>Jump / Up</dt>
								<dd>×{upcoming.condition.multiplier} / ×{upcoming.condition.upMultiplier}</dd>
							</div>
							<div>
								<dt>최대 카운터</dt>
								<dd>{upcoming.condition.maxCounter}</dd>
							</div>
						</dl>
					</div>
				{:else if !view.queue.length}
					<p class="queue-empty muted">등록된 조건이 없습니다.</p>
				{:else}
					<ol class="queue-list">
						{#each view.queue as entry, index (entry.id)}
							<li class="queue-item">
								<div class="section-heading">
									<h3>{index + 1}번째 대기 조건</h3>
									<strong class="queue-base"><FluerAmount value={entry.baseAmount} /></strong>
								</div>
								<dl class="compact-metrics queue-rules">
									<div>
										<dt>Jump / Up</dt>
										<dd>×{entry.multiplier} / ×{entry.upMultiplier}</dd>
									</div>
									<div>
										<dt>최대 카운터</dt>
										<dd>{entry.maxCounter}</dd>
									</div>
									<div>
										<dt>최대 금액</dt>
										<dd><FluerAmount value={entry.maximum} /></dd>
									</div>
								</dl>
								{#if owner && !view.ended}
									<details class="queue-editor">
										<summary>조건 편집</summary>
										<form method="POST" action={moveUrl} use:enhance={submit} class="queue-form">
											{@render fields('queue-edit')}
											<input type="hidden" name="entryId" value={entry.id} />
											{@render conditionFields(entry)}
											<div class="form-inline form-span">
												<button disabled={pending}>변경 저장</button>
											</div>
										</form>
										<form
											method="POST"
											action={moveUrl}
											use:enhance={submit}
											class="form-inline queue-reorder"
										>
											{@render fields()}
											<input type="hidden" name="entryId" value={entry.id} />
											<label
												>대기 순번<input
													name="position"
													type="number"
													min="1"
													max={view.queue.length}
													value={index + 1}
												/></label
											>
											<button name="operation" value="queue-move" disabled={pending}>이동</button>
											<button
												name="operation"
												value="queue-delete"
												class="button-danger"
												disabled={pending}>삭제</button
											>
										</form>
									</details>
								{/if}
							</li>
						{/each}
					</ol>
				{/if}
				{#if owner && !view.ended}
					<details class="queue-add">
						<summary>조건 추가</summary>
						<form method="POST" action={moveUrl} use:enhance={submit} class="queue-form">
							{@render fields('queue-add')}
							{@render conditionFields(upcoming?.reusesCondition ? upcoming.condition : undefined)}
							<div class="form-inline form-span">
								<button class="button-primary" disabled={pending}>추가</button>
							</div>
						</form>
					</details>
				{/if}
			</section>
			<section class="panel game-roster">
				<header class="section-heading panel-heading">
					<h2>게임 참가자</h2>
					<span class="subtle-count">{view.gameParticipants.length}명</span>
				</header>
				{#if view.gameParticipants.length}
					<ul>
						{#each view.gameParticipants as member (member.userId)}
							<li><DiscordProfile name={member.name} profile={member.profile} userId={member.userId} /></li>
						{/each}
					</ul>
				{:else}
					<p class="muted">아직 판에 참가한 사람이 없습니다.</p>
				{/if}
			</section>
		</aside>
	</div>
</main>

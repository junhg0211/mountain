<script lang="ts">
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import Live from '$lib/components/CbpLive.svelte';
	import { displayFluer, statusLabel } from '$lib/economy/fluer-display';
	import '$lib/components/cbp.css';

	let { data, form } = $props();
	let view = $derived(data.view);
	let round = $derived(view.round);
	let host = $derived(data.canManage || view.ownerId === view.userId);
	let owner = $derived(view.ownerId === view.userId);
	let pending = $state(false);
	let turnName = $derived(
		view.participants.find((player) => player.userId === round?.turnUserId)?.name
	);
	const submit: SubmitFunction = ({ cancel }) => {
		if (pending) return cancel();
		pending = true;
		return async ({ update }) => {
			try {
				await update({ reset: false });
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

<svelte:head><title>{view.title} · Fluer 베팅</title></svelte:head>

<Live guildId={data.guildId} />
<main class="cbp stack">
	<header class="topline">
		<div class="stack-compact">
			<a href={`/bets?guild=${data.guildId}`}>← 게임 목록</a>
			<h1>{view.title}</h1>
			<p class="muted">#{view.id} · 개설자 {view.ownerName}</p>
		</div>
	</header>
	{#if form?.message}<p class="notice" role="status">{form.message}</p>{/if}

	<div class="details">
		<div class="stack">
			{#if round}
				<section class="panel stack">
					<div class="topline">
						<h2>{round.sequence}번째 판 · {statusLabel(round.status)}</h2>
						{#if turnName}<span>현재 차례 <strong>{turnName}</strong></span>{/if}
					</div>
					<div class="stack-compact">
						<span class="muted">현재 카운터</span><strong class="large-counter number"
							>{round.counter}</strong
						>
					</div>
					<dl class="metrics number">
						<div>
							<dt>목표 베팅액</dt>
							<dd>{displayFluer(round.target)}</dd>
						</div>
						<div>
							<dt>전체 판돈</dt>
							<dd>{displayFluer(round.grossPot)}</dd>
						</div>
						<div>
							<dt>최대 베팅액</dt>
							<dd>{displayFluer(round.maximum)}</dd>
						</div>
					</dl>
					<p class="condition">
						기본금 {displayFluer(round.condition.baseAmount)} · Jump ×{round.condition.multiplier} · Up
						×{round.condition.upMultiplier} · 최대 카운터 {round.condition.maxCounter}
					</p>
					{#if round.status === 'BETTING'}
						<form
							method="POST"
							action={`?/move&guild=${data.guildId}`}
							use:enhance={submit}
							class="action-grid"
						>
							{@render fields('act')}
							{#each view.actions as action (action.action)}
								<button
									name="action"
									value={action.action}
									disabled={pending || !action.eligible}
									class:danger={action.action === 'FOLD'}
								>
									{action.action === 'ALL_IN' ? 'ALL-IN' : action.action}
									<span class="number"
										>{action.additional === null
											? '—'
											: `+${displayFluer(action.additional)}`}</span
									>
								</button>
							{/each}
						</form>
						<small
							>올인은 Call에 필요한 금액 이하에서 가능한 전액을 내는 행동입니다. 올인 후 승자 후보로
							남고 추가 베팅은 하지 않습니다.</small
						>
					{/if}
				</section>

				<section class="panel stack-compact">
					<h2>플레이어</h2>
					<div class="table-scroll">
						<table>
							<thead
								><tr
									><th scope="col">이름</th><th scope="col">상태</th><th scope="col">수락 카운터</th
									><th scope="col">지불액</th>
									{#if view.participants.some((p) => p.payout !== null)}<th scope="col">배분액</th
										>{/if}
								</tr></thead
							>
							<tbody>
								{#each view.participants as player (player.userId)}
									<tr>
										<td>{player.name}</td>
										<td
											>{player.folded
												? '기권'
												: player.allIn
													? '올인'
													: player.userId === round.turnUserId
														? '행동 차례'
														: '참가'}</td
										>
										<td>{player.acceptedCounter}</td>
										<td class="number">{displayFluer(player.committed)}</td>
										{#if view.participants.some((p) => p.payout !== null)}<td class="number"
												>{player.payout === null ? '—' : displayFluer(player.payout)}</td
											>{/if}
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
					{#if round.status === 'SETTLEMENT_PENDING' || round.status === 'SETTLED'}
						<p>
							판돈의 5% 소각 {displayFluer(round.fee)} · 공동 승자에게 균등 배분하며, 나머지는 사용자
							ID 오름차순으로 지급합니다.
						</p>
					{/if}
					{#if host && (round.status === 'BETTING_CLOSED' || round.status === 'SETTLEMENT_PENDING')}
						<form
							method="POST"
							action={`?/move&guild=${data.guildId}`}
							use:enhance={submit}
							class="stack-compact"
						>
							{@render fields('result')}
							<p>승자 선택</p>
							<div class="controls">
								{#each view.participants.filter((p) => !p.folded) as player (player.userId)}
									<label class="check"
										><input
											type="checkbox"
											name="winner"
											value={player.userId}
											checked={player.payout !== null}
										/>{player.name}</label
									>
								{/each}
							</div>
							<div><button disabled={pending}>정산 예정액 공개</button></div>
						</form>
					{/if}
					{#if host && view.active}
						<form
							method="POST"
							action={`?/move&guild=${data.guildId}`}
							use:enhance={submit}
							class="controls"
						>
							{@render fields()}
							{#if round.status === 'SETTLEMENT_PENDING'}
								<button name="operation" value="settle" disabled={pending}>정산 확정</button>
							{/if}
							<button name="operation" value="cancel" class="danger" disabled={pending}
								>판 무효화 및 환불</button
							>
						</form>
					{/if}
				</section>
			{/if}

			{#if !view.active}
				<section class="panel stack-compact">
					<h2>{view.sequence + 1}번째 판 참가 대기</h2>
					<p>
						{view.lobby.length
							? view.lobby.map((member) => member.name).join(' · ')
							: '아직 참가자가 없습니다.'}
					</p>
					{#if view.queue[0]}<p class="muted">
							판이 시작되면 참가자마다 기본금 {displayFluer(view.queue[0].baseAmount)}이 차감됩니다.
						</p>{/if}
					<form
						method="POST"
						action={`?/move&guild=${data.guildId}`}
						use:enhance={submit}
						class="controls"
					>
						{@render fields()}
						{#if view.personal?.joined}<button name="operation" value="leave" disabled={pending}
								>참가 취소</button
							>
						{:else}<button name="operation" value="join" disabled={pending}>다음 판 참가</button
							>{/if}
						{#if host}<button
								name="operation"
								value="start"
								disabled={pending || view.lobby.length < 2 || !view.queue.length}>판 시작</button
							>{/if}
					</form>
				</section>
			{/if}

			{#if view.events.length}
				<section class="panel stack-compact">
					<h2>최근 행동</h2>
					<div class="table-scroll">
						<table>
							<thead
								><tr
									><th scope="col">플레이어</th><th scope="col">행동</th><th scope="col">카운터</th
									><th scope="col">금액</th></tr
								></thead
							>
							<tbody
								>{#each view.events as event}
									<tr
										><td>{event.name}</td><td>{event.action}</td><td
											>{event.before} → {event.after}</td
										><td>{displayFluer(event.amount)}</td></tr
									>
								{/each}</tbody
							>
						</table>
					</div>
				</section>
			{/if}
		</div>

		<aside class="stack">
			{#if view.personal}
				<section class="panel stack-compact">
					<h2>내 Fluer</h2>
					<dl class="metrics number">
						<div>
							<dt>잔액</dt>
							<dd>{displayFluer(view.personal.balance)}</dd>
						</div>
						<div>
							<dt>오늘 베팅액</dt>
							<dd>{displayFluer(view.personal.wagered)}</dd>
						</div>
						<div>
							<dt>남은 일일 한도</dt>
							<dd>{displayFluer(view.personal.allowance)}</dd>
						</div>
						<div>
							<dt>현재 판 지불액</dt>
							<dd>{displayFluer(view.personal.committed)}</dd>
						</div>
						<div>
							<dt>최대 추가 부담액</dt>
							<dd>{displayFluer(view.personal.maximumAdditional)}</dd>
						</div>
						<div>
							<dt>구매율</dt>
							<dd>{displayFluer(view.personal.purchaseRate)}/TOKUN</dd>
						</div>
					</dl>
				</section>
			{/if}
			<section class="panel stack-compact">
				<h2>조건 대기열</h2>
				{#if !view.queue.length}<p class="muted">대기 중인 판이 없습니다.</p>{/if}
				{#each view.queue as entry, index (entry.id)}
					<div class="queue-item stack-compact">
						<strong>{index + 1}번째 대기 조건</strong>
						<p class="condition">
							{displayFluer(entry.baseAmount)} · Jump ×{entry.multiplier} · Up ×{entry.upMultiplier} ·
							카운터 {entry.maxCounter} · 최대 {displayFluer(entry.maximum)}
						</p>
						{#if owner}
							<details>
								<summary>조건 편집</summary>
								<form
									method="POST"
									action={`?/move&guild=${data.guildId}`}
									use:enhance={submit}
									class="controls"
								>
									{@render fields('queue-edit')}
									<input type="hidden" name="entryId" value={entry.id} />
									<label
										>기본금<input
											name="base"
											value={entry.baseAmount}
											inputmode="numeric"
											required
										/></label
									>
									<label
										>Jump 배수<input
											name="multiplier"
											value={entry.multiplier}
											inputmode="decimal"
										/></label
									>
									<label
										>최대 카운터<input
											name="maxCounter"
											type="number"
											min="0"
											max="64"
											value={entry.maxCounter}
											required
										/></label
									>
									<button disabled={pending}>저장</button>
								</form>
								<form
									method="POST"
									action={`?/move&guild=${data.guildId}`}
									use:enhance={submit}
									class="controls"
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
									<button name="operation" value="queue-delete" class="danger" disabled={pending}
										>삭제</button
									>
								</form>
							</details>
						{/if}
					</div>
				{/each}
				{#if owner}
					<details>
						<summary>조건 추가</summary>
						<form
							method="POST"
							action={`?/move&guild=${data.guildId}`}
							use:enhance={submit}
							class="controls"
						>
							{@render fields('queue-add')}
							<label
								>기본금<input
									name="base"
									inputmode="numeric"
									pattern={'[1-9][0-9]{0,19}'}
									required
								/></label
							>
							<label
								>Jump 배수<input
									name="multiplier"
									inputmode="decimal"
									placeholder={view.personal?.defaultMultiplier ?? '2'}
								/></label
							>
							<label
								>최대 카운터<input
									name="maxCounter"
									type="number"
									min="0"
									max="64"
									required
								/></label
							>
							<button disabled={pending}>추가</button>
						</form>
					</details>
				{/if}
			</section>
		</aside>
	</div>
</main>

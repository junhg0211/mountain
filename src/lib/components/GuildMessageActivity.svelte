<script lang="ts">
	import type { GuildMessageActivityResult } from '$lib/server/guild-message-activity';

	let { activity }: { activity: GuildMessageActivityResult | null } = $props();

	const weekdays = ['월', '화', '수', '목', '금', '토', '일'];
	const hoursByHalf = [0, 12].map((start) => Array.from({ length: 12 }, (_, hour) => start + hour));
	const minutes = [0, 30];
	const number = new Intl.NumberFormat('ko-KR');
	const maxCount = $derived(
		activity?.status === 'ready' ? Math.max(0, ...activity.counts.flat()) : 0
	);
</script>

{#if activity?.status === 'ready'}
	<p class="description">
		{activity.startDate} ~ {activity.endDate} · 한국시간 기준 · 요일별 30분 구간의 메시지 합계입니다.
		집계가 시작된 이후의 기록을 표시합니다.
	</p>

	{#if maxCount > 0}
		<div class="legend" aria-hidden="true">
			<span>0개</span>
			{#each [0, 25, 50, 75, 100] as level (level)}
				<i style:--intensity={`${level}%`}></i>
			{/each}
			<span>{number.format(maxCount)}개</span>
		</div>
		<!-- svelte-ignore a11y_no_noninteractive_tabindex (The scrollable region needs keyboard focus.) -->
		<div class="charts" role="region" aria-label="30분 단위 메시지 수" tabindex="0">
			{#each hoursByHalf as hours, half (half)}
				<table aria-label={half === 0 ? '00시부터 12시까지' : '12시부터 24시까지'}>
					<colgroup><col /></colgroup>
					{#each hours as hour (hour)}
						<colgroup span="2"></colgroup>
					{/each}
					<thead>
						<tr>
							<th rowspan="2" scope="col" class="weekday">요일</th>
							{#each hours as hour (hour)}
								<th colspan="2" scope="colgroup">{String(hour).padStart(2, '0')}시</th>
							{/each}
						</tr>
						<tr>
							{#each hours as hour (hour)}
								{#each minutes as minute (minute)}
									<th scope="col" class="minute">:{String(minute).padStart(2, '0')}</th>
								{/each}
							{/each}
						</tr>
					</thead>
					<tbody>
						{#each weekdays as weekday, day (weekday)}
							<tr>
								<th scope="row" class="weekday">{weekday}</th>
								{#each hours as hour (hour)}
									{#each minutes as minute (minute)}
										{@const count = activity.counts[day][hour * 2 + minute / 30]}
										<td class:zero={count === 0} style:--intensity={`${(count / maxCount) * 100}%`}>
											{number.format(count)}
										</td>
									{/each}
								{/each}
							</tr>
						{/each}
					</tbody>
				</table>
			{/each}
		</div>
	{:else}
		<p class="empty">이 기간에 집계된 메시지가 없습니다.</p>
	{/if}
{:else if activity?.status === 'forbidden'}
	<p class="description">통계를 보려면 Discord 서버 관리 권한이 필요합니다.</p>
{:else}
	<p class="description">메시지 통계를 불러올 수 없습니다.</p>
{/if}

<style>
	.description,
	.empty {
		color: #a9b2c3;
		font-size: 13px;
		line-height: 1.5;
	}
	.empty {
		padding: 18px;
		border: 1px dashed #353a49;
		border-radius: 10px;
	}
	.legend {
		display: flex;
		align-items: center;
		justify-content: flex-end;
		gap: 4px;
		margin-bottom: 10px;
		color: #c0c7d4;
		font-size: 11px;
	}
	.legend i {
		width: 15px;
		height: 12px;
	}
	.charts {
		overflow-x: auto;
	}
	table {
		width: 100%;
		min-width: 850px;
		table-layout: fixed;
		border-spacing: 2px;
		text-align: center;
		font-size: 11px;
		font-variant-numeric: tabular-nums;
	}
	table + table {
		margin-top: 14px;
	}
	th {
		color: #c0c7d4;
	}
	.minute {
		font-weight: 400;
	}
	.weekday {
		position: sticky;
		left: 0;
		width: 32px;
		background: #11141a;
	}
	td,
	.legend i {
		border-radius: 4px;
		background: color-mix(in srgb, #6941c7 var(--intensity), #202430);
	}
	td {
		height: 26px;
		padding: 3px;
		overflow-wrap: anywhere;
		color: #fff;
	}
	.zero {
		color: #a3adbf;
	}
</style>

<script lang="ts">
	import DiscordProfile from '$lib/components/DiscordProfile.svelte';
	import GuildActivityHeatmap from '$lib/components/GuildActivityHeatmap.svelte';
	import { formatMoneyDisplay, formatSignificantDigits } from '$lib/economy/money-display';
	const { data, form } = $props();
	const selectedGuild = $derived(
		data.guilds.find((guild: { id: string }) => guild.id === data.selectedGuildId)
	);
	type Member = { id: string; username: string; avatarUrl: string | null; handle: string };
	type Item = (typeof data.items)[number];
	let query = $state('');
	let results = $state<Member[]>([]);
	let target = $state<Member | null>(null);
	let searching = $state(false);
	let searchSequence = 0;
	let timer: ReturnType<typeof setTimeout>;
	function schedule() {
		target = null;
		clearTimeout(timer);
		timer = setTimeout(search, 250);
	}
	async function search() {
		target = null;
		const memberQuery = query.trim();
		const sequence = ++searchSequence;
		if (!selectedGuild || !memberQuery) {
			results = [];
			searching = false;
			return;
		}
		searching = true;
		const response = await fetch(
			`/api/guilds/${selectedGuild.id}/members?q=${encodeURIComponent(memberQuery)}&includeSelf=true`
		);
		const body = response.ok ? await response.json() : { members: [] };
		if (sequence === searchSequence) {
			results = body.members;
			searching = false;
		}
	}
	function choose(member: Member) {
		target = member;
		query = member.username;
		results = [];
	}
	let itemMemberQuery = $state('');
	let itemMemberResults = $state<Member[]>([]);
	let itemRecipient = $state<Member | null>(null);
	let itemMemberSearching = $state(false);
	let itemSearchSequence = 0;
	let itemSearchTimer: ReturnType<typeof setTimeout>;
	let newItemKind = $state<'collectible' | 'currency'>('collectible');
	function scheduleItemMemberSearch() {
		itemRecipient = null;
		clearTimeout(itemSearchTimer);
		itemSearchTimer = setTimeout(searchItemMembers, 250);
	}
	async function searchItemMembers() {
		itemRecipient = null;
		const memberQuery = itemMemberQuery.trim();
		const sequence = ++itemSearchSequence;
		if (!selectedGuild || !memberQuery) {
			itemMemberResults = [];
			itemMemberSearching = false;
			return;
		}
		itemMemberSearching = true;
		const response = await fetch(
			`/api/guilds/${selectedGuild.id}/members?q=${encodeURIComponent(memberQuery)}&includeSelf=true`
		);
		const body = response.ok ? await response.json() : { members: [] };
		if (sequence === itemSearchSequence) {
			itemMemberResults = body.members;
			itemMemberSearching = false;
		}
	}
	function chooseItemRecipient(member: Member) {
		itemRecipient = member;
		itemMemberQuery = member.username;
		itemMemberResults = [];
	}
	type Transaction = (typeof data.transactions)[number];
	const transactionLabels: Record<Transaction['type'], string> = {
		transfer: '송금',
		mint: '발행',
		burn: '소각',
		bet_stake: '베팅 참여',
		bet_payout: '베팅 지급',
		bet_refund: '베팅 환불',
		bet_fund: '판 자금 충전',
		bet_house_cover: '판 자금 보충',
		bet_house_refund: '판 자금 반환',
		bet_weighted: '가중치 정산',
		attendance: '출석 보상',
		voice_activity: '음성 활동 보상',
		daily_memory: '일일 기록 보상',
		monthly_burn: '월간 소각',
		role_subscription: '역할 구독',
		scheduled_transfer: '자동 송금',
		item_use: '아이템 사용',
		item_purchase: '아이템 구매',
		item_sale: '아이템 판매',
		reserve_mint: '준비금 연계 발행',
		redemption_burn: '준비금 연계 소각'
	};
	function formatTime(value: string) {
		return new Intl.DateTimeFormat('ko-KR', {
			timeZone: 'Asia/Seoul',
			month: '2-digit',
			day: '2-digit',
			hour: '2-digit',
			minute: '2-digit',
			second: '2-digit'
		}).format(new Date(value));
	}
	function roleColor(roleId: string) {
		const color = data.roles.find((role: { id: string }) => role.id === roleId)?.color || 0x7d8799;
		return `#${color.toString(16).padStart(6, '0')}`;
	}
</script>

<svelte:head><title>Mountain Admin</title></svelte:head>
<main>
	<header><a href="/">← 일반 대시보드</a><span><a href="/admin/stats">참여 통계</a> · 관리자 대시보드</span></header>
	<section class="heading">
		<div>
			<p>ADMINISTRATION</p>
			<h1>경제 설정</h1>
		</div>
		<form method="GET">
			<select name="guild"
				>{#each data.guilds as guild}<option
						value={guild.id}
						selected={guild.id === data.selectedGuildId}>{guild.name}</option
					>{/each}</select
			><button>적용</button>
		</form>
	</section>
	{#if form?.message}<div class:success={form.success} class="notice">{#if form.profile}<DiscordProfile name={form.profile.username} profile={form.profile} /> {/if}{form.message}</div>{/if}
	{#if selectedGuild}<section class="card">
			<span>SERVER SETTINGS</span>
			<h2>{selectedGuild.name}</h2>
			<div class="economy-overview">
				<div class="supply"><span>총 유통량</span><strong>{formatMoneyDisplay(data.totalSupply)} {selectedGuild.currencyUnit}</strong></div>
				<div class="overview-metric"><span>현재 장부상 준비금</span><strong>{formatMoneyDisplay(data.fiatEconomy?.reserveAmount ?? '0.00')} {data.fiatEconomy?.currencyCode ?? 'KRW'}</strong><small>서버 운영자 신고 기준</small></div>
				<div class="overview-metric"><span>현재 환율</span><strong>{data.fiatEconomy?.enabled ? (data.fiatEconomy.exchangeRate ? formatSignificantDigits(data.fiatEconomy.exchangeRate) : '산정 불가') : '연동 비활성'}</strong><small>{data.fiatEconomy?.enabled && data.fiatEconomy.exchangeRate ? `${data.fiatEconomy.currencyCode}/${selectedGuild.currencyUnit}` : '장부상 준비금 ÷ 전체 유통량'}</small></div>
			</div>
			<section class="activity-heatmap" aria-labelledby="activity-heatmap-heading">
				<h3 id="activity-heatmap-heading">요일·시간대별 평균 활동 점수</h3>
				<GuildActivityHeatmap activity={data.activityScores} />
			</section>
			<section class="fiat-economy">
				<div class="fiat-heading">
					<div><span>REPORTED RESERVE LEDGER</span><h3>현실화폐 연동</h3></div>
					{#if data.fiatEconomy?.enabled}<b>활성</b>{:else}<b class="inactive">비활성</b>{/if}
				</div>
				{#if data.fiatEconomy?.enabled}<div class="fiat-metrics">
					<div><small>장부상 준비금</small><strong>{formatMoneyDisplay(data.fiatEconomy.reserveAmount)} {data.fiatEconomy.currencyCode}</strong></div>
					<div><small>현재 환율</small><strong>{data.fiatEconomy.exchangeRate ? formatSignificantDigits(data.fiatEconomy.exchangeRate) : '산정 불가'}{#if data.fiatEconomy.exchangeRate} {data.fiatEconomy.currencyCode}/{selectedGuild.currencyUnit}{/if}</strong></div>
					<div><small>유통량</small><strong>{formatMoneyDisplay(data.fiatEconomy.tokenSupply)} {selectedGuild.currencyUnit}</strong></div>
				</div>{/if}
				<form method="POST" action={`?/fiatSettings&guild=${selectedGuild.id}`} class="fiat-settings">
					<input type="hidden" name="guildId" value={selectedGuild.id} />
					<label class="toggle"><input type="checkbox" name="enabled" checked={data.fiatEconomy?.enabled} /><span><b>현실화폐 연동 활성화</b><small>서버 운영자가 신고한 준비금을 기록하고 현실 가치를 고지합니다.</small></span></label>
					<div class="settings-grid"><label>기준 현실화폐 (ISO 4217)<input name="currencyCode" value={data.fiatEconomy?.currencyCode ?? 'KRW'} maxlength="3" required /></label><label>현실 재화 지급 안내문<textarea name="payoutNotice" maxlength="1000" rows="2" placeholder="서버 운영자가 직접 제공하는 안내문입니다.">{data.fiatEconomy?.payoutNotice ?? ''}</textarea></label></div>
					<div class="fiat-toggles"><label class="toggle"><input type="checkbox" name="exchangeRatePublic" checked={data.fiatEconomy?.exchangeRatePublic} /><span><b>환율 공개</b></span></label><label class="toggle"><input type="checkbox" name="reservePublic" checked={data.fiatEconomy?.reservePublic} /><span><b>준비금 공개</b></span></label><label class="toggle"><input type="checkbox" name="supplyPublic" checked={data.fiatEconomy?.supplyPublic} /><span><b>유통량 공개</b></span></label></div>
					<button>현실화폐 연동 설정 저장</button>
				</form>
				<form method="POST" action={`?/adjustReserve&guild=${selectedGuild.id}`} class="reserve-adjustment">
					<input type="hidden" name="guildId" value={selectedGuild.id} />
					<h4>신고 준비금 추가 및 조정</h4><p>실제 입금·지급이나 증빙은 확인하지 않고 장부 기록만 변경합니다.</p>
					<div class="settings-grid"><label>변동액 (+/-)<input name="amount" inputmode="decimal" placeholder="10000.00 또는 -10000.00" required /></label><label>변동 사유<input name="reason" maxlength="500" required /></label><label>참조번호<input name="referenceNumber" maxlength="120" /></label><label>비고<textarea name="notes" maxlength="1000" rows="2"></textarea></label></div><button>장부상 준비금 변경</button>
				</form>
				<form method="POST" action={`?/reserveMint&guild=${selectedGuild.id}`} class="reserve-currency" onsubmit={(event) => {
					const burn = event.submitter?.getAttribute('formaction')?.startsWith('?/redeemBurn');
					const message = burn
						? '선택한 회원의 서버 화폐를 소각하고 장부상 준비금을 차감할까요?'
						: '선택한 회원에게 서버 화폐를 발행하고 장부상 준비금을 추가할까요?';
					if (!confirm(message)) event.preventDefault();
				}}>
					<input type="hidden" name="guildId" value={selectedGuild.id} />
					<input type="hidden" name="targetId" value={target?.id || ''} />
					<h4>준비금 연계 발행 및 소각</h4>
					<p>서버 화폐와 준비금 금액을 각각 입력하세요. 두 금액을 같은 거래로 기록합니다. 실제 입금과 지급은 서버 운영자가 별도로 처리합니다.</p>
					<label class="search">대상 사용자<input bind:value={query} oninput={schedule} autocomplete="off" placeholder="닉네임 또는 사용자 이름 검색" />{#if searching}<span class="search-state">검색 중…</span>{/if}{#if results.length}<div class="results">{#each results as member}<button type="button" onclick={() => choose(member)}><DiscordProfile name={member.username} profile={member} userId={member.id} /></button>{/each}</div>{/if}</label>
					<label>서버 화폐 금액 ({selectedGuild.currencyUnit})<input name="tokenAmount" inputmode="decimal" placeholder="0.01" required /></label>
					<label>장부상 준비금 금액 ({data.fiatEconomy?.currencyCode ?? 'KRW'})<input name="fiatAmount" inputmode="decimal" placeholder="0.01" required /></label>
					<label>참조번호<input name="referenceNumber" maxlength="120" /></label>
					<label>비고<textarea name="notes" maxlength="1000" rows="2"></textarea></label>
					<div class="reserve-currency-actions">
						<button disabled={!target || !data.fiatEconomy?.enabled}>발행 및 준비금 추가</button>
						<button class="danger" formaction={`?/redeemBurn&guild=${selectedGuild.id}`} disabled={!target || !data.fiatEconomy?.enabled}>소각 및 준비금 차감</button>
					</div>
				</form>
			</section>
			<section class="item-manager">
				<div class="item-manager-heading">
					<div>
						<span>ITEM CATALOG</span>
						<h3>아이템 만들기</h3>
					</div>
					<small>이 서버에서 사용할 아이템을 등록합니다.</small>
				</div>
				<form class="item-form" method="POST" action={`?/createItem&guild=${selectedGuild.id}`}>
					<input type="hidden" name="guildId" value={selectedGuild.id} />
					<label
						>종류<select name="itemKind" bind:value={newItemKind}>
							<option value="collectible">수집품</option>
							<option value="currency">화폐 지급</option>
						</select></label
					>
					<label class="emoji-field"
						>아이콘 이모지<input name="iconEmoji" placeholder="🎁" maxlength="32" required /></label
					>
					<label
						>아이템 이름<input
							name="name"
							placeholder="행운의 부적"
							maxlength="80"
							required
						/></label
					>
					<label class="item-description"
						>설명<textarea
							name="description"
							placeholder="아이템에 대한 설명을 입력하세요."
							maxlength="500"
							rows="3"
							required
						></textarea></label
					>
					{#if newItemKind === 'currency'}<label
							>보상액 ({selectedGuild.currencyUnit})<input
								name="rewardAmount"
								inputmode="decimal"
								placeholder="100.00"
								required
							/></label
						>
					{/if}
					<label
						>구매가 ({selectedGuild.currencyUnit})<input
							name="purchasePrice"
							inputmode="decimal"
							placeholder="미판매"
						/></label
					>
					<label
						>판매가 ({selectedGuild.currencyUnit})<input
							name="sellPrice"
							inputmode="decimal"
							placeholder="매입 안 함"
						/></label
					>
					<button>아이템 만들기</button>
				</form>
				<div class="item-grant-heading">
					<div>
						<span>ADMIN INVENTORY</span>
						<h3>아이템 지급 및 회수</h3>
					</div>
					<small>서버 구성원의 인벤토리 수량을 원장과 함께 관리합니다.</small>
				</div>
				<form
					class="item-grant-form"
					method="POST"
					action={`?/grantItem&guild=${selectedGuild.id}`}
				>
					<input type="hidden" name="guildId" value={selectedGuild.id} />
					<input type="hidden" name="targetId" value={itemRecipient?.id || ''} />
					<label class="search"
						>지급 대상<input
							bind:value={itemMemberQuery}
							oninput={scheduleItemMemberSearch}
							autocomplete="off"
							placeholder="닉네임 또는 사용자 이름 검색"
						/>{#if itemMemberSearching}<span class="search-state">검색 중…</span
							>{/if}{#if itemMemberResults.length}<div class="results">
								{#each itemMemberResults as member}<button
										type="button"
										onclick={() => chooseItemRecipient(member)}
										><DiscordProfile name={member.username} profile={member} userId={member.id} /></button
									>{/each}
							</div>{/if}</label
					>
					<label
						>아이템<select name="itemId" required>
							<option value="">선택</option>
							{#each data.items as item}<option value={item.id}
									>{item.iconEmoji} {item.name}{item.active ? '' : ' · 비활성'}</option
								>{/each}
						</select></label
					>
					<label
						>수량<input
							name="quantity"
							type="number"
							min="1"
							max="999999999"
							step="1"
							value="1"
							required
						/></label
					>
					<div class="item-inventory-buttons">
						<button disabled={!itemRecipient || !data.items.some((item: Item) => item.active)}
							>지급하기</button
						><button
							class="revoke-button"
							disabled={!itemRecipient || !data.items.length}
							formaction={`?/revokeItem&guild=${selectedGuild.id}`}>회수하기</button
						>
					</div>
				</form>
				{#if itemRecipient}<div class="selected-user item-recipient">
						{#if itemRecipient.avatarUrl}<img src={itemRecipient.avatarUrl} alt="" />{:else}<i
								>{itemRecipient.username.slice(0, 1)}</i
							>{/if}
						<div>
							<small>지급 대상</small><strong>{itemRecipient.username}</strong><code
								>{itemRecipient.id}</code
							>
						</div>
						<span>선택됨 ✓</span>
					</div>{/if}
				<div class="item-list">
					{#each data.items as item}
						<article class:inactive={!item.active}>
							<span class="item-emoji">{item.iconEmoji}</span>
							<div>
								<strong>{item.name}</strong>
								<p>{item.description}</p>
								<small class="item-effect"
									>{item.effect?.type === 'currency'
										? `사용 시 ${item.effect.amount} ${selectedGuild.currencyUnit} 지급`
										: '수집품'}</small
								>
							</div>
							<span class:active={item.active} class="status"
								>{item.active ? '활성' : '비활성'}</span
							>
							<details class="item-editor">
								<summary>속성 편집</summary>
								<form method="POST" action={`?/editItem&guild=${selectedGuild.id}`}>
									<input type="hidden" name="guildId" value={selectedGuild.id} />
									<input type="hidden" name="itemId" value={item.id} />
									<label
										>종류<select name="itemKind">
											<option value="collectible" selected={item.effect?.type !== 'currency'}
												>수집품</option
											>
											<option value="currency" selected={item.effect?.type === 'currency'}
												>화폐 지급</option
											>
										</select></label
									>
									<label class="emoji-field"
										>이모지<input
											name="iconEmoji"
											value={item.iconEmoji}
											maxlength="32"
											required
										/></label
									>
									<label>이름<input name="name" value={item.name} maxlength="80" required /></label>
									<label
										>화폐 보상액 ({selectedGuild.currencyUnit})<input
											name="rewardAmount"
											inputmode="decimal"
											value={item.effect?.type === 'currency' ? item.effect.amount : ''}
											placeholder="화폐 지급형일 때 필수"
										/></label
									>
									<label class="edit-description"
										>설명<textarea name="description" maxlength="500" rows="3" required
											>{item.description}</textarea
										></label
									>
									<label
										>구매가 ({selectedGuild.currencyUnit})<input
											name="purchasePrice"
											inputmode="decimal"
											value={item.purchasePrice ?? ''}
											placeholder="미판매"
										/></label
									>
									<label
										>판매가 ({selectedGuild.currencyUnit})<input
											name="sellPrice"
											inputmode="decimal"
											value={item.sellPrice ?? ''}
											placeholder="매입 안 함"
										/></label
									>
									<label class="edit-active"
										><input type="checkbox" name="active" checked={item.active} /><span
											><b>활성 아이템</b><small
												>비활성화하면 새로 지급하거나 사용할 수 없습니다.</small
											></span
										></label
									>
									<button>수정사항 저장</button>
								</form>
							</details>
						</article>
					{:else}
						<div class="plan-empty">아직 만들어진 아이템이 없습니다.</div>
					{/each}
				</div>
			</section>
			<div class="role-plans">
				<div class="role-plan-heading">
					<div>
						<span>ROLE SUBSCRIPTIONS</span>
						<h3>색상 역할 구독</h3>
					</div>
					<small>매월 1일 12:00 KST 갱신</small>
				</div>
				<p class="role-plan-description">
					서버에 이미 만들어진 역할을 구독 상품으로 등록합니다. 사용자는 가입 즉시 한 달 요금 전액을
					결제합니다.
				</p>
				<form class="role-plan-form" method="POST" action={`?/rolePlan&guild=${selectedGuild.id}`}>
					<input type="hidden" name="guildId" value={selectedGuild.id} />
					<label
						>역할<select name="roleId" required
							><option value="">선택</option>{#each data.roles as role}<option value={role.id}
									>{role.name}</option
								>{/each}</select
						></label
					>
					<label
						>월 요금 ({selectedGuild.currencyUnit})<input
							name="amount"
							inputmode="decimal"
							placeholder="100.00"
							required
						/></label
					><button>상품 저장</button>
				</form>
				<div class="plan-list">
					{#each data.rolePlans as plan}
						<article class:inactive={!plan.active} class="plan-row">
							<i style={`--role-color:${roleColor(plan.roleId)}`}></i>
							<div class="plan-info">
								<strong>{plan.name}</strong><span>Discord 역할 구독 상품</span>
							</div>
							<div class="plan-price">
								<strong>{formatMoneyDisplay(plan.monthlyPrice)} {selectedGuild.currencyUnit}</strong
								><span>매월</span>
							</div>
							<span class:active={plan.active} class="status"
								>{plan.active ? '활성' : '비활성'}</span
							>
							{#if plan.active}<form
									method="POST"
									action={`?/disableRolePlan&guild=${selectedGuild.id}`}
								>
									<input type="hidden" name="guildId" value={selectedGuild.id} /><input
										type="hidden"
										name="planId"
										value={plan.id}
									/><button class="plan-disable">비활성화</button>
								</form>{/if}
						</article>
					{:else}<div class="plan-empty">아직 등록된 역할 구독 상품이 없습니다.</div>{/each}
				</div>
			</div>
			<form method="POST" action={`?/settings&guild=${selectedGuild.id}`}>
				<input type="hidden" name="guildId" value={selectedGuild.id} /><label
					>경제 단위<input
						name="unit"
						value={selectedGuild.currencyUnit}
						maxlength="16"
						required
					/></label
				><button>변경사항 저장</button>
			</form>
			<form
				method="POST"
				action={`?/fluerPurchasePrice&guild=${selectedGuild.id}`}
				class="fluer-price-settings"
			>
				<input type="hidden" name="guildId" value={selectedGuild.id} />
				<h3>플루어 구매 가격</h3>
				<label>
					10,000 플루어 가격 ({selectedGuild.currencyUnit})
					<input
						name="price"
						inputmode="decimal"
						value={selectedGuild.fluerPurchaseLotPrice}
						maxlength="16"
						required
					/>
				</label>
				<button>구매 가격 저장</button>
			</form>
			<form
				method="POST"
				action={`?/attendance&guild=${selectedGuild.id}`}
				class="attendance-settings"
			>
				<input type="hidden" name="guildId" value={selectedGuild.id} />
				<h3>출석 보상</h3>
				<p>한국 시간 기준으로 서버 구성원에게 하루 한 번 지급합니다. 0은 비활성화입니다.</p>
				<label
					>일일 지급액<input
						name="amount"
						inputmode="decimal"
						value={selectedGuild.attendanceReward}
						placeholder="0.00"
						required
					/></label
				>
				<button>출석 보상 저장</button>
			</form>
			<form
				method="POST"
				action={`?/voiceActivity&guild=${selectedGuild.id}`}
				class="voice-settings"
			>
				<input type="hidden" name="guildId" value={selectedGuild.id} />
				<h3>음성 활동 보상</h3>
				<p>
					혼자 통화방을 연 사람도 청각 차단 상태가 아니면 5분마다 보상받습니다. 0, 0은
					비활성화입니다.
				</p>
				<div class="settings-grid">
					<label
						>5분당 기본 보상<input
							name="reward"
							inputmode="decimal"
							value={selectedGuild.voiceActivityReward}
							required
						/></label
					>
					<label
						>사용자별 일일 한도<input
							name="dailyCap"
							inputmode="decimal"
							value={selectedGuild.voiceActivityDailyCap}
							required
						/></label
					>
				</div>
				<small>1명 3배 · 2명 2배 · 3명 1.5배 · 4명 1.25배 · 5명 이상 기본 보상</small>
				<button>음성 활동 보상 저장</button>
			</form>
			<form
				method="POST"
				action={`?/monthlyBurn&guild=${selectedGuild.id}`}
				class="monthly-burn-settings"
			>
				<input type="hidden" name="guildId" value={selectedGuild.id} />
				<h3>월간 보유금 소각</h3>
				<p>한국 시간 기준으로 매월 한 번, 모든 계정의 보유금에서 설정 비율을 소각합니다.</p>
				<label class="toggle"
					><input type="checkbox" name="enabled" checked={selectedGuild.monthlyBurnEnabled} /><span
						><b>자동 소각 사용</b><small>기본값은 매월 1일 12:00, 10%입니다.</small></span
					></label
				>
				<div class="settings-grid burn-grid">
					<label
						>소각 비율 (%)<input
							name="percentage"
							type="number"
							min="0.01"
							max="100"
							step="0.01"
							value={selectedGuild.monthlyBurnPercentage}
							required
						/></label
					>
					<label
						>실행일<input
							name="day"
							type="number"
							min="1"
							max="28"
							step="1"
							value={selectedGuild.monthlyBurnDay}
							required
						/></label
					>
					<label
						>시<input
							name="hour"
							type="number"
							min="0"
							max="23"
							step="1"
							value={selectedGuild.monthlyBurnHour}
							required
						/></label
					>
					<label
						>분<input
							name="minute"
							type="number"
							min="0"
							max="59"
							step="1"
							value={selectedGuild.monthlyBurnMinute}
							required
						/></label
					>
				</div>
				<small>소각액은 0.01 단위로 내림하며, 계산 결과가 0.01 미만인 계정은 건너뜁니다.</small>
				<button>월간 소각 설정 저장</button>
			</form>
			<form method="POST" action={`?/visibility&guild=${selectedGuild.id}`} class="visibility">
				<input type="hidden" name="guildId" value={selectedGuild.id} />
				<h3>공개 범위</h3>
				<label class="toggle"
					><input
						type="checkbox"
						name="publicBalanceEnabled"
						checked={selectedGuild.publicBalanceEnabled}
					/><span
						><b>다른 사용자 소지금 조회</b><small
							>사용자가 서로의 소지금을 확인할 수 있습니다.</small
						></span
					></label
				>
				<label class="toggle"
					><input
						type="checkbox"
						name="rankingEnabled"
						checked={selectedGuild.rankingEnabled}
					/><span><b>소지금 순위</b><small>서버의 상위 잔액 순위를 공개합니다.</small></span></label
				>
				<button>공개 설정 저장</button>
			</form>
			<form
				method="POST"
				action={`?/notifications&guild=${selectedGuild.id}`}
				class="notifications"
			>
				<input type="hidden" name="guildId" value={selectedGuild.id} />
				<h3>거래 알림 채널</h3>
				<p>송금, 발행·소각, 베팅, 출석 보상과 월간 소각을 선택한 Discord 채널에 기록합니다.</p>
				<label class="channel-select"
					>알림 채널<select name="channelId"
						><option value="">알림 사용 안 함</option>{#each data.channels as channel}<option
								value={channel.id}
								selected={channel.id === selectedGuild.notificationChannelId}
								>{channel.categoryName ? `${channel.categoryName} / ` : ''}# {channel.name}</option
							>{/each}</select
					></label
				>
				<button>알림 채널 저장</button>
			</form>
			<form method="POST" action={`?/mint&guild=${selectedGuild.id}`} class="issuance">
				<input type="hidden" name="guildId" value={selectedGuild.id} /><input
					type="hidden"
					name="targetId"
					value={target?.id || ''}
				/>
				<h3>화폐 발행 및 소각</h3>
				<label class="search"
					>대상 사용자<input
						bind:value={query}
						oninput={schedule}
						autocomplete="off"
						placeholder="닉네임 또는 사용자 이름 검색"
					/>{#if searching}<span class="search-state">검색 중…</span>{/if}{#if results.length}<div
							class="results"
						>
							{#each results as member}<button type="button" onclick={() => choose(member)}
									><DiscordProfile name={member.username} profile={member} userId={member.id} /></button
								>{/each}
						</div>{/if}</label
				>
				{#if target}<div class="selected-user">
						{#if target.avatarUrl}<img src={target.avatarUrl} alt="" />{:else}<i
								>{target.username.slice(0, 1)}</i
							>{/if}
						<div>
							<small>작업 대상</small><strong>{target.username}</strong><code>@{target.handle}</code>
						</div>
						<span>선택됨 ✓</span>
					</div>{/if}
				<label>금액<input name="amount" inputmode="decimal" placeholder="0.01" required /></label>
				<div class="buttons">
					<button type="submit" disabled={!target}>Mint · 발행</button><button
						class="danger"
						type="submit"
						disabled={!target}
						formaction={`?/burn&guild=${selectedGuild.id}`}>Burn · 소각</button
					>
				</div>
			</form>
			<section class="transaction-log">
				<div class="log-heading">
					<div>
						<span>SERVER LEDGER</span>
						<h3>최근 트랜잭션</h3>
					</div>
					<small>최근 {data.transactions.length}건 · 한국 시간</small>
				</div>
				{#if data.transactions.length}
					<div class="log-table">
						{#each data.transactions as transaction}
							<article>
								<div class="log-kind">
									<b class={`kind ${transaction.type}`}>{transactionLabels[transaction.type]}</b
									><time>{formatTime(transaction.createdAt)}</time>
								</div>
								<div class="log-route">
									<strong>{#each [transaction.sender, transaction.recipient] as party, index}{#if index} → {/if}{#if party}<DiscordProfile name={party.name} profile={party.profile} userId={party.id} />{:else}시스템{/if}{/each}</strong>{#if transaction.bettingPool}<a
											href={`/bets/${transaction.bettingPool.id}`}
											>#{transaction.bettingPool.id} {transaction.bettingPool.title}</a
										>{/if}
								</div>
								<strong class="log-amount"
									>{formatMoneyDisplay(transaction.amount)} {selectedGuild.currencyUnit}</strong
								>
							</article>
						{/each}
					</div>
				{:else}<div class="log-empty">아직 기록된 트랜잭션이 없습니다.</div>{/if}
			</section>
		</section>{:else}<section class="empty">관리할 수 있는 서버가 없습니다.</section>{/if}
</main>

<style>
	:global(*) {
		box-sizing: border-box;
	}
	:global(body) {
		margin: 0;
		background: #0a0c10;
		color: #f5f6f8;
		font-family: Inter, system-ui, sans-serif;
	}
	main {
		max-width: 1180px;
		margin: auto;
		padding: 0 28px 80px;
	}
	header {
		height: 80px;
		display: flex;
		justify-content: space-between;
		align-items: center;
		border-bottom: 1px solid #232731;
		color: #8f97a6;
	}
	header a {
		color: #b8bfcc;
		text-decoration: none;
	}
	.heading {
		display: flex;
		justify-content: space-between;
		align-items: end;
		padding: 64px 0 28px;
	}
	.heading p,
	.card > span {
		color: #7e8797;
		font-size: 11px;
		font-weight: 800;
		letter-spacing: 0.16em;
	}
	.heading h1 {
		font-size: 44px;
		margin: 8px 0 0;
	}
	.heading form {
		display: flex;
		gap: 8px;
	}
	.card,
	.empty {
		background: #11141a;
		border: 1px solid #242a35;
		border-radius: 18px;
		padding: 28px;
	}
	.card h2 {
		font-size: 28px;
	}
	.activity-heatmap {
		margin: 28px 0;
		padding-top: 20px;
		border-top: 1px solid #242a35;
	}
	.activity-heatmap h3 {
		margin: 0;
		font-size: 21px;
	}
	.economy-overview {
		display: grid;
		grid-template-columns: repeat(3, minmax(0, 1fr));
		gap: 12px;
		margin: 24px 0;
	}
	.supply,
	.overview-metric {
		padding: 20px;
		background: #17132b;
		border-radius: 12px;
	}
	.overview-metric {
		background: #10241f;
		border: 1px solid #1d493c;
	}
	.supply span,
	.overview-metric span {
		display: block;
		color: #8f97a6;
		font-size: 12px;
	}
	.supply strong,
	.overview-metric strong {
		display: block;
		font-size: 24px;
		margin-top: 6px;
		font-variant-numeric: tabular-nums;
	}
	.overview-metric small { display: block; margin-top: 7px; color: #86a89b; font-size: 11px; }
	.fiat-economy {
		margin: 28px 0;
		padding: 24px;
		background: linear-gradient(145deg, #10221f, #0c0f14 62%);
		border: 1px solid #245047;
		border-radius: 14px;
	}
	.fiat-heading { display: flex; justify-content: space-between; align-items: start; gap: 16px; }
	.fiat-heading span { color: #6cd3ad; font-size: 10px; font-weight: 800; letter-spacing: .15em; }
	.fiat-heading h3, .fiat-economy h4 { margin: 6px 0 0; font-size: 21px; }
	.fiat-heading b { padding: 5px 9px; color: #79dfb7; background: #153c32; border-radius: 999px; font-size: 11px; }
	.fiat-heading b.inactive { color: #a9b1be; background: #292e37; }
	.reserve-adjustment > p, .reserve-currency > p { color: #abb4c2; font-size: 12px; line-height: 1.6; }
	.fiat-metrics { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; margin: 18px 0; }
	.fiat-metrics > div { padding: 13px; background: #102a24; border: 1px solid #1f4b40; border-radius: 9px; }
	.fiat-metrics small { display: block; color: #89a99f; font-size: 11px; }
	.fiat-metrics strong { display: block; margin-top: 5px; font-size: 15px; font-variant-numeric: tabular-nums; }
	.card .fiat-economy form { max-width: none; margin-top: 22px; }
	.fiat-settings, .reserve-adjustment, .reserve-currency { padding-top: 22px; border-top: 1px solid #245047; }
	.fiat-economy textarea { display: block; width: 100%; margin-top: 7px; resize: vertical; }
	.fiat-toggles { display: flex; flex-wrap: wrap; gap: 12px 24px; }
	.fiat-toggles .toggle { min-width: 150px; }
	.reserve-adjustment .settings-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
	.reserve-currency { max-width: 620px !important; }
	.reserve-currency .search { position: relative; }
	.reserve-currency-actions { display: flex; flex-wrap: wrap; gap: 8px; }
	.item-manager {
		margin: 28px 0 34px;
		padding: 24px;
		background: linear-gradient(145deg, #151225, #0c0f14 58%);
		border: 1px solid #30294d;
		border-radius: 14px;
	}
	.item-manager-heading {
		display: flex;
		align-items: end;
		justify-content: space-between;
		gap: 18px;
	}
	.item-manager-heading span {
		color: #9585ff;
		font-size: 10px;
		font-weight: 800;
		letter-spacing: 0.15em;
	}
	.item-manager-heading h3 {
		margin: 6px 0 0;
		font-size: 21px;
	}
	.item-manager-heading small {
		color: #747d8d;
		font-size: 12px;
	}
	.item-grant-heading {
		display: flex;
		align-items: end;
		justify-content: space-between;
		gap: 18px;
		margin-top: 28px;
		padding-top: 24px;
		border-top: 1px solid #30294d;
	}
	.item-grant-heading span {
		color: #79dfb7;
		font-size: 10px;
		font-weight: 800;
		letter-spacing: 0.15em;
	}
	.item-grant-heading h3 {
		margin: 6px 0 0;
		font-size: 21px;
	}
	.item-grant-heading small {
		color: #747d8d;
		font-size: 12px;
	}
	.card .item-form {
		max-width: none;
		grid-template-columns: 130px 100px minmax(150px, 1fr) 1.3fr 150px auto;
		align-items: end;
		margin-top: 20px;
	}
	.item-form textarea {
		display: block;
		width: 100%;
		min-height: 74px;
		margin-top: 7px;
		resize: vertical;
	}
	.item-form button {
		grid-column: -2 / -1;
		min-height: 74px;
	}
	.card .item-grant-form {
		max-width: none;
		grid-template-columns: minmax(220px, 1.4fr) minmax(180px, 1fr) 110px auto;
		align-items: end;
		margin-top: 20px;
	}
	.item-grant-form button {
		min-width: 100px;
	}
	.item-inventory-buttons {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 6px;
	}
	.item-inventory-buttons .revoke-button {
		background: #842f43;
	}
	.item-recipient {
		margin-top: 12px;
	}
	.emoji-field input {
		font-size: 22px;
		text-align: center;
	}
	.item-list {
		display: grid;
		gap: 8px;
		margin-top: 22px;
	}
	.item-list article {
		display: grid;
		grid-template-columns: 48px minmax(0, 1fr) auto;
		align-items: center;
		gap: 14px;
		padding: 13px 15px;
		background: #141820;
		border: 1px solid #292f3a;
		border-radius: 11px;
	}
	.item-list article.inactive {
		opacity: 0.6;
	}
	.item-emoji {
		display: grid;
		place-items: center;
		width: 46px;
		height: 46px;
		background: #211b3a;
		border-radius: 13px;
		font-size: 25px;
	}
	.item-list article > div {
		display: grid;
		gap: 4px;
	}
	.item-list p {
		margin: 0;
		color: #747d8d;
		font-size: 12px;
		line-height: 1.45;
	}
	.item-effect {
		color: #9585ff;
		font-size: 11px;
	}
	.item-editor {
		grid-column: 1 / -1;
		width: 100%;
		padding-top: 10px;
		border-top: 1px solid #292f3a;
	}
	.item-editor summary {
		width: max-content;
		color: #a99bff;
		font-size: 12px;
		font-weight: 750;
		cursor: pointer;
	}
	.card .item-editor form {
		max-width: none;
		grid-template-columns: 140px 100px minmax(170px, 1fr) minmax(170px, 1fr);
		align-items: end;
		margin-top: 16px;
		padding: 18px;
		background: #0c0f14;
		border-radius: 10px;
	}
	.item-editor textarea {
		display: block;
		width: 100%;
		min-height: 74px;
		margin-top: 7px;
		resize: vertical;
	}
	.edit-description {
		grid-column: 1 / 4;
	}
	.edit-active {
		display: flex;
		align-items: center;
		gap: 10px;
		min-height: 74px;
		padding: 12px;
		background: #141820;
		border-radius: 9px;
	}
	.edit-active input {
		width: 18px;
		margin: 0;
	}
	.edit-active span {
		display: grid;
		gap: 4px;
	}
	.edit-active b {
		color: #f2f3f5;
	}
	.edit-active small {
		color: #747d8d;
		line-height: 1.35;
	}
	.item-editor form > button {
		grid-column: 4;
	}
	.role-plans {
		margin: 28px 0 34px;
		padding: 24px;
		background: #0c0f14;
		border: 1px solid #292e39;
		border-radius: 14px;
	}
	.role-plan-heading {
		display: flex;
		align-items: end;
		justify-content: space-between;
		gap: 18px;
	}
	.role-plan-heading span {
		color: #7e8797;
		font-size: 10px;
		font-weight: 800;
		letter-spacing: 0.15em;
	}
	.role-plan-heading h3 {
		margin: 6px 0 0;
		font-size: 21px;
	}
	.role-plan-heading small,
	.role-plan-description {
		color: #747d8d;
		font-size: 12px;
	}
	.role-plan-description {
		margin: 10px 0 0;
	}
	.card .role-plan-form {
		max-width: none;
		grid-template-columns: minmax(180px, 1fr) minmax(180px, 1fr) auto;
		align-items: end;
		margin-top: 20px;
	}
	.role-plan-form button {
		min-width: 120px;
	}
	.plan-list {
		display: grid;
		gap: 8px;
		margin-top: 22px;
	}
	.plan-row {
		display: grid;
		grid-template-columns: 12px minmax(0, 1fr) auto auto auto;
		align-items: center;
		gap: 14px;
		min-height: 72px;
		padding: 13px 15px;
		background: #141820;
		border: 1px solid #292f3a;
		border-radius: 11px;
	}
	.plan-row.inactive {
		opacity: 0.6;
	}
	.plan-row > i {
		width: 10px;
		height: 38px;
		border-radius: 999px;
		background: var(--role-color);
		box-shadow: 0 0 18px color-mix(in srgb, var(--role-color) 50%, transparent);
	}
	.plan-info,
	.plan-price {
		display: grid;
		gap: 4px;
	}
	.plan-info span,
	.plan-price span {
		color: #747d8d;
		font-size: 11px;
	}
	.plan-price {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}
	.status {
		padding: 5px 8px;
		border-radius: 999px;
		background: #282d36;
		color: #929aa8;
		font-size: 10px;
		font-weight: 800;
	}
	.status.active {
		color: #75dbb0;
		background: #153c32;
	}
	.card .plan-row form {
		display: block;
		max-width: none;
		margin: 0;
	}
	.plan-disable {
		min-height: 36px;
		padding: 0 11px;
		color: #ef9eac;
		background: #3c1d25;
	}
	.plan-empty {
		padding: 25px;
		border: 1px dashed #303744;
		border-radius: 10px;
		color: #747d8d;
		text-align: center;
	}
	.issuance {
		border-top: 1px solid #292e39;
		padding-top: 26px;
	}
	.search {
		position: relative;
	}
	.results {
		position: absolute;
		z-index: 5;
		top: 68px;
		left: 0;
		right: 0;
		background: #181c24;
		border: 1px solid #303744;
		border-radius: 9px;
		padding: 5px;
		box-shadow: 0 14px 35px #0008;
	}
	.results button {
		width: 100%;
		text-align: left;
		background: transparent;
		display: flex;
		align-items: center;
		gap: 9px;
	}
	.search-state {
		position: absolute;
		right: 12px;
		top: 36px;
		color: #7f8796;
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
	.selected-user img,
	.selected-user i {
		width: 38px;
		height: 38px;
		border-radius: 50%;
	}
	.selected-user i {
		display: grid;
		place-items: center;
		background: #7657ff;
		font-style: normal;
	}
	.selected-user div {
		display: grid;
		gap: 1px;
		flex: 1;
	}
	.selected-user small,
	.selected-user code {
		color: #7f9d90;
		font-size: 10px;
	}
	.selected-user strong {
		font-size: 14px;
	}
	.selected-user > span {
		color: #76d9b0;
		font-size: 11px;
		font-weight: 750;
	}
	.buttons {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 8px;
	}
	.buttons .danger {
		background: #842f43;
	}
	.card form {
		display: grid;
		gap: 14px;
		max-width: 480px;
		margin-top: 32px;
	}
	.transaction-log {
		border-top: 1px solid #292e39;
		margin-top: 32px;
		padding-top: 28px;
	}
	.log-heading {
		display: flex;
		align-items: end;
		justify-content: space-between;
		gap: 16px;
		margin-bottom: 14px;
	}
	.log-heading span {
		color: #7e8797;
		font-size: 11px;
		font-weight: 800;
		letter-spacing: 0.16em;
	}
	.log-heading h3 {
		margin: 6px 0 0;
		font-size: 22px;
	}
	.log-heading small {
		color: #747d8d;
	}
	.log-table {
		border: 1px solid #292e39;
		border-radius: 12px;
		overflow: hidden;
	}
	.log-table article {
		display: grid;
		grid-template-columns: 150px minmax(0, 1fr) auto;
		gap: 18px;
		align-items: center;
		padding: 15px 17px;
		background: #0c0f14;
	}
	.log-table article + article {
		border-top: 1px solid #20252e;
	}
	.log-kind,
	.log-route {
		display: grid;
		gap: 5px;
		min-width: 0;
	}
	.log-kind time,
	.log-route a {
		color: #747d8d;
		font-size: 11px;
	}
	.log-route strong,
	.log-route a {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.log-route a {
		color: #9585ff;
		text-decoration: none;
	}
	.kind {
		width: max-content;
		color: #c6cbd4;
		font-size: 11px;
		padding: 4px 7px;
		border-radius: 5px;
		background: #242a35;
	}
	.kind.mint,
	.kind.bet_payout,
	.kind.bet_refund,
	.kind.attendance,
	.kind.voice_activity,
	.kind.daily_memory {
		color: #78dcb2;
		background: #153c32;
	}
	.kind.burn,
	.kind.monthly_burn,
	.kind.bet_stake {
		color: #f099aa;
		background: #492029;
	}
	.log-amount {
		white-space: nowrap;
		font-variant-numeric: tabular-nums;
	}
	.log-empty {
		padding: 28px;
		text-align: center;
		color: #747d8d;
		border: 1px dashed #303744;
		border-radius: 12px;
	}
	.visibility {
		border-top: 1px solid #292e39;
		padding-top: 26px;
	}
	.notifications {
		border-top: 1px solid #292e39;
		padding-top: 26px;
	}
	.fluer-price-settings,
	.attendance-settings,
	.voice-settings,
	.monthly-burn-settings {
		border-top: 1px solid #292e39;
		padding-top: 26px;
	}
	.fluer-price-settings h3,
	.attendance-settings h3,
	.attendance-settings p,
	.voice-settings h3,
	.voice-settings p,
	.monthly-burn-settings h3,
	.monthly-burn-settings p {
		margin: 0;
	}
	.attendance-settings p,
	.voice-settings p,
	.voice-settings > small,
	.monthly-burn-settings p,
	.monthly-burn-settings > small {
		color: #747d8d;
		font-size: 13px;
	}
	.settings-grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 12px;
	}
	.burn-grid {
		grid-template-columns: repeat(4, 1fr);
	}
	@media (max-width: 720px) {
		.settings-grid {
			grid-template-columns: 1fr;
		}
		.card .role-plan-form {
			grid-template-columns: 1fr;
		}
		.plan-row {
			grid-template-columns: 10px minmax(0, 1fr) auto;
		}
		.plan-price {
			grid-column: 2;
			text-align: left;
		}
		.status {
			grid-column: 3;
			grid-row: 1;
		}
		.plan-row form {
			grid-column: 2 / -1;
		}
	}
	.notifications h3 {
		margin: 0;
	}
	.notifications > p {
		color: #747d8d;
		font-size: 13px;
		margin: 0;
	}
	.channel-select select {
		display: block;
		margin-top: 8px;
	}
	.visibility h3 {
		margin: 0 0 6px;
	}
	.toggle {
		display: flex;
		align-items: flex-start;
		gap: 12px;
		background: #0b0d12;
		padding: 14px;
		border-radius: 10px;
	}
	.toggle input {
		width: 18px;
		margin: 2px 0;
	}
	.toggle span {
		display: grid;
		gap: 4px;
	}
	.toggle b {
		color: #f2f3f5;
	}
	.toggle small {
		color: #747d8d;
	}
	label {
		color: #8f97a6;
		font-size: 13px;
	}
	input,
	select,
	textarea,
	button {
		font: inherit;
		border: 1px solid #303744;
		border-radius: 9px;
		padding: 11px 13px;
	}
	input:not([type='checkbox']):not([type='hidden']),
	select,
	button {
		box-sizing: border-box;
		height: 42px;
	}
	button:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}
	input,
	select,
	textarea {
		background: #090b0f;
		color: #fff;
		width: 100%;
	}
	label input {
		display: block;
		margin-top: 7px;
	}
	button {
		background: #7657ff;
		color: white;
		font-weight: 750;
		cursor: pointer;
	}
	.notice {
		padding: 12px 16px;
		background: #492029;
		border-radius: 10px;
		margin-bottom: 18px;
	}
	.notice.success {
		background: #153c32;
	}
	@media (max-width: 650px) {
		main {
			padding: 0 16px 50px;
		}
		.heading {
			align-items: stretch;
			flex-direction: column;
			gap: 22px;
		}
		.heading form {
			width: 100%;
		}
		.heading select {
			flex: 1;
		}
		.log-table article {
			grid-template-columns: 1fr auto;
			gap: 10px;
		}
		.log-route {
			grid-column: 1 / -1;
			grid-row: 2;
		}
		.log-amount {
			grid-column: 2;
			grid-row: 1;
		}
		.log-heading {
			align-items: start;
			flex-direction: column;
		}
		.item-manager-heading {
			align-items: start;
			flex-direction: column;
		}
		.item-grant-heading {
			align-items: start;
			flex-direction: column;
		}
		.card .item-form {
			grid-template-columns: 1fr;
		}
		.card .item-grant-form {
			grid-template-columns: 1fr;
		}
		.card .item-editor form {
			grid-template-columns: 1fr;
		}
		.fiat-metrics,
		.economy-overview,
		.reserve-adjustment .settings-grid {
			grid-template-columns: 1fr;
		}
		.edit-description,
		.item-editor form > button {
			grid-column: auto;
		}
		.item-form button {
			grid-column: auto;
			min-height: 42px;
		}
	}
</style>

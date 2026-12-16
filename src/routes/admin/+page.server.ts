import { getSessionUser } from '$lib/server/auth';
import { sendTransactionNotification } from '$lib/server/bot/notifications';
import {
	adjustBalance,
	getGuildTransactions,
	getTotalSupply,
	InsufficientBalanceError,
	type BalanceAdjustmentType
} from '$lib/server/db/accounts';
import { getDB } from '$lib/server/db';
import {
	changeInventoryQuantity,
	createItemDefinition,
	getItemDefinition,
	InsufficientItemQuantityError,
	ItemNotFoundError,
	ItemStackLimitError,
	listItemDefinitions,
	updateItemDefinition
} from '$lib/server/db/items';
import {
	setAttendanceReward,
	setCurrencyUnit,
	setNotificationChannel,
	setMonthlyBurnSettings,
	setVoiceActivitySettings,
	setVisibilitySettings
} from '$lib/server/db/guild-settings';
import { canManageGuild } from '$lib/server/db/user-guilds';
import { ensureUser } from '$lib/server/db/users';
import {
	discordMemberProfile,
	getGuildMember,
	getGuildProfiles,
	getGuildRoles,
	getGuildTextChannels,
	getLiveGuildMembership,
	removeGuildMemberRole
} from '$lib/server/discord/users';
import { disableRolePlan, listRolePlans, saveRolePlan } from '$lib/server/db/automatic-payments';
import {
	adjustReportedReserve,
	BalanceLimitError,
	changeReserveAndSupply,
	FiatEconomyDisabledError,
	getFiatEconomy,
	InsufficientReserveError,
	InvalidRedemptionError,
	type ReserveCurrencyOperation,
	setFiatEconomySettings
} from '$lib/server/db/fiat-economy';
import { setFluerPurchaseLotPrice } from '$lib/server/economy/fluer/purchase';
import { FluerError } from '$lib/server/economy/fluer/wallet';
import { DEFAULT_PURCHASE_LOT_PRICE } from '$lib/server/economy/fluer/rate-policy';
import { moneyToCents, parseMoney } from '$lib/server/economy/money';
import { formatMoneyDisplay, formatSignificantDigits } from '$lib/economy/money-display';
import { selectGuildContext } from '$lib/server/guild-context';
import { loadGuildActivityScores } from '$lib/server/guild-activity-scores';
import { fail, redirect } from '@sveltejs/kit';
import type { Cookies } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ cookies, url }) => {
	const user = await getSessionUser(cookies);
	if (!user) redirect(303, '/login');
	const db = await getDB();
	const rows = await db`
		SELECT ug.guild_id, ug.guild_name, ug.permissions,
			COALESCE(gs.currency_unit, 'coin') AS currency_unit,
			COALESCE(gs.public_balance_enabled, TRUE) AS public_balance_enabled,
			COALESCE(gs.ranking_enabled, TRUE) AS ranking_enabled,
			COALESCE(gs.attendance_reward, 0.00) AS attendance_reward,
			COALESCE(gs.voice_activity_reward, 0.00) AS voice_activity_reward,
			COALESCE(gs.voice_activity_daily_cap, 0.00) AS voice_activity_daily_cap,
			COALESCE(gs.monthly_burn_enabled, TRUE) AS monthly_burn_enabled,
			COALESCE(gs.monthly_burn_basis_points, 1000) AS monthly_burn_basis_points,
			COALESCE(gs.monthly_burn_day, 1) AS monthly_burn_day,
			COALESCE(gs.monthly_burn_hour, 12) AS monthly_burn_hour,
			COALESCE(gs.monthly_burn_minute, 0) AS monthly_burn_minute,
			gs.notification_channel_id,
			COALESCE(CAST(fp.purchase_lot_price AS CHAR), ${DEFAULT_PURCHASE_LOT_PRICE}) AS fluer_purchase_lot_price
		FROM user_guilds ug
		LEFT JOIN guild_settings gs ON gs.guild_id = ug.guild_id
		LEFT JOIN fluer_policy fp ON fp.guild_id = ug.guild_id
		WHERE ug.user_id = ${user.id}
		ORDER BY ug.guild_name
	`;
	const guilds = rows
		.filter((row: { permissions: unknown }) => canManageGuild(String(row.permissions)))
		.map(
			(row: {
				guild_id: unknown;
				guild_name: unknown;
				currency_unit: unknown;
				public_balance_enabled: unknown;
				ranking_enabled: unknown;
				attendance_reward: unknown;
				voice_activity_reward: unknown;
				voice_activity_daily_cap: unknown;
				monthly_burn_enabled: unknown;
				monthly_burn_basis_points: unknown;
				monthly_burn_day: unknown;
				monthly_burn_hour: unknown;
				monthly_burn_minute: unknown;
				notification_channel_id: unknown;
				fluer_purchase_lot_price: unknown;
			}) => ({
				id: String(row.guild_id),
				name: String(row.guild_name),
				currencyUnit: String(row.currency_unit),
				fluerPurchaseLotPrice: String(row.fluer_purchase_lot_price),
				publicBalanceEnabled: Boolean(row.public_balance_enabled),
				rankingEnabled: Boolean(row.ranking_enabled),
				attendanceReward: Number(row.attendance_reward).toFixed(2),
				voiceActivityReward: Number(row.voice_activity_reward).toFixed(2),
				voiceActivityDailyCap: Number(row.voice_activity_daily_cap).toFixed(2),
				monthlyBurnEnabled: Boolean(row.monthly_burn_enabled),
				monthlyBurnPercentage: (Number(row.monthly_burn_basis_points) / 100).toFixed(2),
				monthlyBurnDay: Number(row.monthly_burn_day),
				monthlyBurnHour: Number(row.monthly_burn_hour),
				monthlyBurnMinute: Number(row.monthly_burn_minute),
				notificationChannelId: row.notification_channel_id
					? String(row.notification_channel_id)
					: null
			})
		);
	const selectedGuildId = selectGuildContext(cookies, url.searchParams.get('guild'), guilds, {
		preserveInvalidStoredSelection: true
	});
	const totalSupply = selectedGuildId ? await getTotalSupply(selectedGuildId) : '0.00';
	const channels = selectedGuildId ? await getGuildTextChannels(selectedGuildId) : [];
	const transactions = selectedGuildId ? await getGuildTransactions(selectedGuildId) : [];
	const profiles = selectedGuildId ? await getGuildProfiles(selectedGuildId, transactions.flatMap(
		({ sender, recipient }) => [sender, recipient].flatMap((party) => party ? [party.id] : [])
	)) : null;
	const withProfile = (party: { id: string; name: string } | null) => {
		if (!party) return null;
		const profile = profiles?.get(party.id);
		return { ...party, name: profile?.username ?? party.name, profile };
	};
	const [roles, rolePlans, items, activityScores] = selectedGuildId
		? await Promise.all([
				getGuildRoles(selectedGuildId),
				listRolePlans(selectedGuildId, true),
				listItemDefinitions(selectedGuildId, true),
				loadGuildActivityScores(selectedGuildId, user.id)
			])
		: [[], [], [], null];
	const fiatEconomy = selectedGuildId ? await getFiatEconomy(selectedGuildId) : null;
	return {
		user,
		guilds,
		selectedGuildId,
		totalSupply,
		channels,
		transactions: transactions.map((transaction) => ({
			...transaction, sender: withProfile(transaction.sender), recipient: withProfile(transaction.recipient)
		})),
		roles: roles.filter((role) => !role.managed && role.name !== '@everyone'),
		rolePlans,
		items,
		fiatEconomy,
		activityScores
	};
};

async function handleAdjustment(cookies: Cookies, request: Request, type: BalanceAdjustmentType) {
	const user = await getSessionUser(cookies);
	if (!user) return fail(401, { message: '로그인이 필요합니다.' });
	const form = await request.formData();
	const guildId = String(form.get('guildId') || '');
	const targetId = String(form.get('targetId') || '');
	const amount = parseMoney(String(form.get('amount') || '').trim());
	if (!amount) return fail(400, { message: '0.01 이상의 올바른 금액을 입력해 주세요.' });
	if (!/^\d{17,20}$/.test(targetId))
		return fail(400, { message: '검색 결과에서 사용자를 선택해 주세요.' });
	const db = await getDB();
	const permissions =
		await db`SELECT permissions FROM user_guilds WHERE user_id=${user.id} AND guild_id=${guildId} LIMIT 1`;
	if (permissions.length !== 1 || !canManageGuild(String(permissions[0].permissions)))
		return fail(403, { message: '서버 관리 권한이 필요합니다.' });
	const member = await getGuildMember(guildId, targetId);
	if (!member || member.user.bot)
		return fail(400, { message: '같은 서버의 사용자를 선택해 주세요.' });
	await ensureUser(
		member.user.id,
		member.nick || member.user.global_name || member.user.username,
		member.user.avatar || ''
	);
	try {
		const balance = await adjustBalance(guildId, targetId, amount, type);
		await sendTransactionNotification(
			guildId,
			`🏦 **${type === 'mint' ? 'Mint · 발행' : 'Burn · 소각'}**\n대상: <@${targetId}>\n금액: **${formatMoneyDisplay(amount)}**\n처리 관리자: <@${user.id}>\n처리 후 잔액: **${formatMoneyDisplay(balance)}**`,
			{ mentionUserIds: [targetId] }
		);
		return {
			success: true,
			profile: discordMemberProfile(guildId, member),
			message: `${formatMoneyDisplay(amount)}을 ${type === 'mint' ? '발행' : '소각'}했습니다. 현재 소지금: ${formatMoneyDisplay(balance)}`
		};
	} catch (error) {
		if (error instanceof InsufficientBalanceError)
			return fail(400, { message: '대상 사용자의 소지금보다 많이 소각할 수 없습니다.' });
		throw error;
	}
}

async function handleReserveCurrency(cookies: Cookies, request: Request, operation: ReserveCurrencyOperation) {
	const mint = operation === 'reserve_mint';
	const user = await getSessionUser(cookies);
	if (!user) return fail(401, { message: '로그인이 필요합니다.' });
	const form = await request.formData();
	const guildId = String(form.get('guildId') || '');
	const targetId = String(form.get('targetId') || '');
	const tokenAmount = parseMoney(String(form.get('tokenAmount') || '').trim());
	const fiatAmount = parseMoney(String(form.get('fiatAmount') || '').trim());
	const referenceNumber = String(form.get('referenceNumber') || '').trim();
	const notes = String(form.get('notes') || '').trim();
	if (!/^\d{17,20}$/.test(targetId) || !tokenAmount || !fiatAmount)
		return fail(400, { message: '서버 구성원을 선택하고 0.01 이상의 TOKUN 금액과 준비금 금액을 입력해 주세요.' });
	if (referenceNumber.length > 120 || notes.length > 1000)
		return fail(400, { message: '참조번호 또는 비고가 너무 깁니다.' });
	const db = await getDB();
	const rows = await db`SELECT permissions FROM user_guilds WHERE user_id=${user.id} AND guild_id=${guildId} LIMIT 1`;
	if (rows.length !== 1 || !canManageGuild(String(rows[0].permissions)))
		return fail(403, { message: '서버 관리 권한이 필요합니다.' });
	const membership = await getLiveGuildMembership(guildId, user.id);
	if (!membership || (!membership.isOwner && !canManageGuild(membership.permissions)))
		return fail(403, { message: '현재 Discord 서버 관리 권한이 필요합니다.' });
	const member = await getGuildMember(guildId, targetId);
	if (!member || member.user.bot) return fail(400, { message: '같은 서버의 사용자를 선택해 주세요.' });
	await ensureUser(
		member.user.id,
		member.nick || member.user.global_name || member.user.username,
		member.user.avatar || ''
	);
	const verb = mint ? '발행' : '소각';
	const heading = mint ? 'Reserve-linked mint · 준비금 연계 발행' : 'Reserve-linked burn · 준비금 연계 소각';
	try {
		const result = await changeReserveAndSupply(operation, { guildId, userId: targetId, administratorId: user.id, tokenAmount, fiatAmount, referenceNumber, notes });
		await sendTransactionNotification(
			guildId,
			`🏦 **${heading}**\n대상: <@${targetId}>\n${verb}: **${formatMoneyDisplay(tokenAmount)}**${mint ? '' : `\n장부상 준비금 차감: **${formatMoneyDisplay(result.fiatAmount)}**`}\n처리 관리자: <@${user.id}>`,
			{ mentionUserIds: [targetId] }
		).catch(console.error);
		return {
			success: true,
			profile: discordMemberProfile(guildId, member),
			message: `${formatMoneyDisplay(tokenAmount)}을 ${verb}하고 장부상 준비금 ${formatMoneyDisplay(result.fiatAmount)}을 ${mint ? '추가' : '차감'}했습니다. 환율: ${result.rateBefore ? formatSignificantDigits(result.rateBefore) : '산정 불가'} → ${result.rateAfter ? formatSignificantDigits(result.rateAfter) : '산정 불가'}`
		};
	} catch (error) {
		if (error instanceof FiatEconomyDisabledError) return fail(400, { message: '현실화폐 연동을 먼저 활성화해 주세요.' });
		if (error instanceof InsufficientReserveError) return fail(400, { message: '장부상 준비금이 부족합니다.' });
		if (error instanceof BalanceLimitError) return fail(400, { message: '발행 후 잔액이 최대 보유 한도를 초과합니다.' });
		if (error instanceof InvalidRedemptionError) return fail(400, { message: '소각할 잔액, 유통량 또는 환율이 충분하지 않습니다.' });
		throw error;
	}
}

export const actions: Actions = {
	fiatSettings: async ({ cookies, request }) => {
		const user = await getSessionUser(cookies);
		if (!user) return fail(401, { message: '로그인이 필요합니다.' });
		const form = await request.formData();
		const guildId = String(form.get('guildId') || '');
		const currencyCode = String(form.get('currencyCode') || '').trim().toUpperCase();
		const payoutNotice = String(form.get('payoutNotice') || '').trim();
		if (!/^[A-Z]{3}$/.test(currencyCode))
			return fail(400, { message: '기준 현실화폐는 ISO 4217 세 글자 코드로 입력해 주세요.' });
		if (payoutNotice.length > 1000)
			return fail(400, { message: '현실 재화 지급 안내문은 1,000자 이하여야 합니다.' });
		const db = await getDB();
		const rows = await db`SELECT permissions FROM user_guilds WHERE user_id=${user.id} AND guild_id=${guildId} LIMIT 1`;
		if (rows.length !== 1 || !canManageGuild(String(rows[0].permissions)))
			return fail(403, { message: '서버 관리 권한이 필요합니다.' });
		await setFiatEconomySettings(guildId, {
			enabled: form.get('enabled') === 'on',
			currencyCode,
			exchangeRatePublic: form.get('exchangeRatePublic') === 'on',
			reservePublic: form.get('reservePublic') === 'on',
			supplyPublic: form.get('supplyPublic') === 'on',
			payoutNotice: payoutNotice || null
		});
		return { success: true, message: '현실화폐 연동의 장부 및 공개 설정을 저장했습니다.' };
	},
	adjustReserve: async ({ cookies, request }) => {
		const user = await getSessionUser(cookies);
		if (!user) return fail(401, { message: '로그인이 필요합니다.' });
		const form = await request.formData();
		const guildId = String(form.get('guildId') || '');
		const delta = parseSignedMoney(String(form.get('amount') || '').trim());
		const reason = String(form.get('reason') || '').trim();
		const referenceNumber = String(form.get('referenceNumber') || '').trim();
		const notes = String(form.get('notes') || '').trim();
		if (!delta) return fail(400, { message: '0이 아닌 금액을 소수점 둘째 자리까지 입력해 주세요.' });
		if (!reason || reason.length > 500)
			return fail(400, { message: '변동 사유를 1~500자로 입력해 주세요.' });
		if (referenceNumber.length > 120 || notes.length > 1000)
			return fail(400, { message: '참조번호 또는 비고가 너무 깁니다.' });
		const db = await getDB();
		const rows = await db`SELECT permissions FROM user_guilds WHERE user_id=${user.id} AND guild_id=${guildId} LIMIT 1`;
		if (rows.length !== 1 || !canManageGuild(String(rows[0].permissions)))
			return fail(403, { message: '서버 관리 권한이 필요합니다.' });
		try {
			const result = await adjustReportedReserve({ guildId, administratorId: user.id, delta, reason, referenceNumber, notes });
			return { success: true, message: `신고 준비금을 ${formatMoneyDisplay(result.reserveBefore)}에서 ${formatMoneyDisplay(result.reserveAfter)}(으)로 변경했습니다. 환율: ${result.rateBefore ? formatSignificantDigits(result.rateBefore) : '산정 불가'} → ${result.rateAfter ? formatSignificantDigits(result.rateAfter) : '산정 불가'}` };
		} catch (error) {
			if (error instanceof InsufficientReserveError)
				return fail(400, { message: '장부상 준비금은 0 미만으로 조정할 수 없습니다.' });
			throw error;
		}
	},
	reserveMint: ({ cookies, request }) => handleReserveCurrency(cookies, request, 'reserve_mint'),
	redeemBurn: ({ cookies, request }) => handleReserveCurrency(cookies, request, 'redemption_burn'),
	editItem: async ({ cookies, request }) => {
		const user = await getSessionUser(cookies);
		if (!user) return fail(401, { message: '로그인이 필요합니다.' });
		const form = await request.formData();
		const guildId = String(form.get('guildId') || '');
		const itemId = String(form.get('itemId') || '');
		if (!/^\d+$/.test(itemId)) return fail(400, { message: '수정할 아이템을 선택해 주세요.' });
		const itemKind = String(form.get('itemKind') || 'collectible');
		if (itemKind !== 'collectible' && itemKind !== 'currency')
			return fail(400, { message: '지원하는 아이템 종류를 선택해 주세요.' });
		const rewardAmount =
			itemKind === 'currency' ? parseMoney(String(form.get('rewardAmount') || '').trim()) : null;
		if (itemKind === 'currency' && !rewardAmount)
			return fail(400, { message: '화폐 보상은 0.01 이상의 금액으로 입력해 주세요.' });
		const purchasePrice = optionalPrice(form.get('purchasePrice'));
		const sellPrice = optionalPrice(form.get('sellPrice'));
		if (purchasePrice === undefined || sellPrice === undefined)
			return fail(400, {
				message: '구매가와 판매가는 비워 두거나 0.01 이상의 금액으로 입력해 주세요.'
			});
		const db = await getDB();
		const permission = await db`
			SELECT permissions FROM user_guilds
			WHERE user_id=${user.id} AND guild_id=${guildId} LIMIT 1
		`;
		if (permission.length !== 1 || !canManageGuild(String(permission[0].permissions)))
			return fail(403, { message: '서버 관리 권한이 필요합니다.' });
		try {
			const current = await getItemDefinition(guildId, itemId);
			const updated = await updateItemDefinition(guildId, itemId, {
				key: current.key,
				name: String(form.get('name') || '').trim(),
				description: String(form.get('description') || '').trim(),
				iconEmoji: String(form.get('iconEmoji') || '').trim(),
				type: itemKind === 'currency' ? 'consumable' : 'collectible',
				rarity: current.rarity,
				stackable: current.stackable,
				maxStack: current.maxStack,
				tradable: current.tradable,
				usable: itemKind === 'currency',
				consumedOnUse: true,
				purchasePrice,
				sellPrice,
				effect: itemKind === 'currency' ? { type: 'currency', amount: rewardAmount! } : null,
				active: form.get('active') === 'on'
			});
			return {
				success: true,
				message: `${updated.iconEmoji} ${updated.name} 아이템을 수정했습니다.`
			};
		} catch (error) {
			if (error instanceof ItemNotFoundError)
				return fail(404, { message: '이 서버에 존재하지 않는 아이템입니다.' });
			if (error instanceof ItemStackLimitError)
				return fail(400, { message: '현재 보유 수량보다 최대 스택을 낮출 수 없습니다.' });
			if (error instanceof TypeError) return fail(400, { message: error.message });
			throw error;
		}
	},
	revokeItem: async ({ cookies, request }) => {
		const user = await getSessionUser(cookies);
		if (!user) return fail(401, { message: '로그인이 필요합니다.' });
		const form = await request.formData();
		const guildId = String(form.get('guildId') || '');
		const targetId = String(form.get('targetId') || '');
		const itemId = String(form.get('itemId') || '');
		const rawQuantity = String(form.get('quantity') || '').trim();
		if (!/^\d{17,20}$/.test(targetId))
			return fail(400, { message: '검색 결과에서 회수 대상을 선택해 주세요.' });
		if (!/^\d+$/.test(itemId)) return fail(400, { message: '회수할 아이템을 선택해 주세요.' });
		if (!/^[1-9]\d{0,8}$/.test(rawQuantity))
			return fail(400, { message: '회수 수량은 1~999,999,999 사이의 정수여야 합니다.' });
		const db = await getDB();
		const permission = await db`
			SELECT permissions FROM user_guilds
			WHERE user_id=${user.id} AND guild_id=${guildId} LIMIT 1
		`;
		if (permission.length !== 1 || !canManageGuild(String(permission[0].permissions)))
			return fail(403, { message: '서버 관리 권한이 필요합니다.' });
		const member = await getGuildMember(guildId, targetId);
		if (!member || member.user.bot)
			return fail(400, { message: '같은 서버의 사용자를 선택해 주세요.' });
		try {
			const item = await getItemDefinition(guildId, itemId);
			const quantity = Number(rawQuantity);
			const totalQuantity = await changeInventoryQuantity({
				guildId,
				userId: targetId,
				itemId,
				delta: -quantity,
				type: 'revoke',
				referenceType: 'admin_revoke',
				referenceId: user.id
			});
			return {
				success: true,
				profile: discordMemberProfile(guildId, member),
				message: `${item.iconEmoji} ${item.name} ${quantity}개를 회수했습니다. 현재 보유 수량: ${totalQuantity}개`
			};
		} catch (error) {
			if (error instanceof ItemNotFoundError)
				return fail(400, { message: '이 서버에 존재하는 아이템을 선택해 주세요.' });
			if (error instanceof InsufficientItemQuantityError)
				return fail(400, { message: '대상 사용자의 보유 수량보다 많이 회수할 수 없습니다.' });
			throw error;
		}
	},
	grantItem: async ({ cookies, request }) => {
		const user = await getSessionUser(cookies);
		if (!user) return fail(401, { message: '로그인이 필요합니다.' });
		const form = await request.formData();
		const guildId = String(form.get('guildId') || '');
		const targetId = String(form.get('targetId') || '');
		const itemId = String(form.get('itemId') || '');
		const rawQuantity = String(form.get('quantity') || '').trim();
		if (!/^\d{17,20}$/.test(targetId))
			return fail(400, { message: '검색 결과에서 지급 대상을 선택해 주세요.' });
		if (!/^\d+$/.test(itemId)) return fail(400, { message: '지급할 아이템을 선택해 주세요.' });
		if (!/^[1-9]\d{0,8}$/.test(rawQuantity))
			return fail(400, { message: '지급 수량은 1~999,999,999 사이의 정수여야 합니다.' });
		const db = await getDB();
		const permission = await db`
			SELECT permissions FROM user_guilds
			WHERE user_id=${user.id} AND guild_id=${guildId} LIMIT 1
		`;
		if (permission.length !== 1 || !canManageGuild(String(permission[0].permissions)))
			return fail(403, { message: '서버 관리 권한이 필요합니다.' });
		const member = await getGuildMember(guildId, targetId);
		if (!member || member.user.bot)
			return fail(400, { message: '같은 서버의 사용자를 선택해 주세요.' });
		await ensureUser(
			member.user.id,
			member.nick || member.user.global_name || member.user.username,
			member.user.avatar || ''
		);
		try {
			const item = await getItemDefinition(guildId, itemId);
			if (!item.active) return fail(400, { message: '비활성 아이템은 지급할 수 없습니다.' });
			const quantity = Number(rawQuantity);
			const totalQuantity = await changeInventoryQuantity({
				guildId,
				userId: targetId,
				itemId,
				delta: quantity,
				type: 'grant',
				referenceType: 'admin_grant',
				referenceId: user.id
			});
			return {
				success: true,
				profile: discordMemberProfile(guildId, member),
				message: `${item.iconEmoji} ${item.name} ${quantity}개를 지급했습니다. 현재 보유 수량: ${totalQuantity}개`
			};
		} catch (error) {
			if (error instanceof ItemNotFoundError)
				return fail(400, { message: '이 서버에 존재하는 아이템을 선택해 주세요.' });
			if (error instanceof ItemStackLimitError)
				return fail(400, { message: '지급 후 수량이 아이템의 최대 보유 수량을 초과합니다.' });
			throw error;
		}
	},
	createItem: async ({ cookies, request }) => {
		const user = await getSessionUser(cookies);
		if (!user) return fail(401, { message: '로그인이 필요합니다.' });
		const form = await request.formData();
		const guildId = String(form.get('guildId') || '');
		const iconEmoji = String(form.get('iconEmoji') || '').trim();
		const name = String(form.get('name') || '').trim();
		const description = String(form.get('description') || '').trim();
		const itemKind = String(form.get('itemKind') || 'collectible');
		if (itemKind !== 'collectible' && itemKind !== 'currency')
			return fail(400, { message: '지원하는 아이템 종류를 선택해 주세요.' });
		const rewardAmount =
			itemKind === 'currency' ? parseMoney(String(form.get('rewardAmount') || '').trim()) : null;
		if (itemKind === 'currency' && !rewardAmount)
			return fail(400, { message: '화폐 보상은 0.01 이상의 금액으로 입력해 주세요.' });
		const purchasePrice = optionalPrice(form.get('purchasePrice'));
		const sellPrice = optionalPrice(form.get('sellPrice'));
		if (purchasePrice === undefined || sellPrice === undefined)
			return fail(400, {
				message: '구매가와 판매가는 비워 두거나 0.01 이상의 금액으로 입력해 주세요.'
			});
		const db = await getDB();
		const permission = await db`
			SELECT permissions FROM user_guilds
			WHERE user_id=${user.id} AND guild_id=${guildId} LIMIT 1
		`;
		if (permission.length !== 1 || !canManageGuild(String(permission[0].permissions)))
			return fail(403, { message: '서버 관리 권한이 필요합니다.' });
		try {
			await createItemDefinition(guildId, {
				key: `item_${crypto.randomUUID().replaceAll('-', '')}`,
				name,
				description,
				iconEmoji,
				type: itemKind === 'currency' ? 'consumable' : 'collectible',
				usable: itemKind === 'currency',
				consumedOnUse: true,
				purchasePrice,
				sellPrice,
				effect: itemKind === 'currency' ? { type: 'currency', amount: rewardAmount! } : null
			});
			return { success: true, message: `${iconEmoji} ${name} 아이템을 만들었습니다.` };
		} catch (error) {
			if (error instanceof TypeError) return fail(400, { message: error.message });
			throw error;
		}
	},
	settings: async ({ cookies, request }) => {
		const user = await getSessionUser(cookies);
		if (!user) return fail(401, { message: '로그인이 필요합니다.' });
		const form = await request.formData();
		const guildId = String(form.get('guildId') || '');
		const unit = String(form.get('unit') || '').trim();
		const db = await getDB();
		const rows =
			await db`SELECT permissions FROM user_guilds WHERE user_id=${user.id} AND guild_id=${guildId} LIMIT 1`;
		if (rows.length !== 1 || !canManageGuild(String(rows[0].permissions)))
			return fail(403, { message: '서버 관리 권한이 필요합니다.' });
		if (!unit || unit.length > 16)
			return fail(400, { message: '경제 단위는 1~16자로 입력해 주세요.' });
		await setCurrencyUnit(guildId, unit);
		return { success: true, message: `경제 단위를 ${unit}(으)로 변경했습니다.` };
	},
	fluerPurchasePrice: async ({ cookies, request }) => {
		const user = await getSessionUser(cookies);
		if (!user) return fail(401, { message: '로그인이 필요합니다.' });
		const form = await request.formData();
		const guildId = String(form.get('guildId') || '');
		const price = parseMoney(String(form.get('price') || '').trim());
		if (!price)
			return fail(400, { message: '구매 가격을 0.01 이상, 소수점 둘째 자리까지 입력해 주세요.' });
		const db = await getDB();
		const rows = await db`
			SELECT permissions FROM user_guilds
			WHERE user_id=${user.id} AND guild_id=${guildId} LIMIT 1
		`;
		if (rows.length !== 1 || !canManageGuild(String(rows[0].permissions)))
			return fail(403, { message: '서버 관리 권한이 필요합니다.' });
		const membership = await getLiveGuildMembership(guildId, user.id);
		if (!membership || (!membership.isOwner && !canManageGuild(membership.permissions)))
			return fail(403, { message: '현재 Discord 서버 관리 권한이 필요합니다.' });
		try {
			await setFluerPurchaseLotPrice(guildId, price);
		} catch (error) {
			if (error instanceof FluerError && error.code === 'range')
				return fail(400, { message: '현재 구매 단위에 적용할 수 있는 가격 범위를 초과했습니다.' });
			throw error;
		}
		return { success: true, message: '10,000 플루어 구매 가격을 저장했습니다.' };
	},
	attendance: async ({ cookies, request }) => {
		const user = await getSessionUser(cookies);
		if (!user) return fail(401, { message: '로그인이 필요합니다.' });
		const form = await request.formData();
		const guildId = String(form.get('guildId') || '');
		const rawAmount = String(form.get('amount') || '').trim();
		const amount =
			rawAmount === '0' || /^0\.0{1,2}$/.test(rawAmount) ? '0.00' : parseMoney(rawAmount);
		if (!amount)
			return fail(400, {
				message: '0 또는 0.01 이상의 금액을 소수점 둘째 자리까지 입력해 주세요.'
			});
		const db = await getDB();
		const rows = await db`
			SELECT permissions FROM user_guilds
			WHERE user_id=${user.id} AND guild_id=${guildId} LIMIT 1
		`;
		if (rows.length !== 1 || !canManageGuild(String(rows[0].permissions)))
			return fail(403, { message: '서버 관리 권한이 필요합니다.' });
		await setAttendanceReward(guildId, amount);
		return {
			success: true,
			message:
				amount === '0.00'
					? '출석 보상을 비활성화했습니다.'
					: `일일 출석 보상을 ${amount}(으)로 설정했습니다.`
		};
	},
	voiceActivity: async ({ cookies, request }) => {
		const user = await getSessionUser(cookies);
		if (!user) return fail(401, { message: '로그인이 필요합니다.' });
		const form = await request.formData();
		const guildId = String(form.get('guildId') || '');
		const rawReward = String(form.get('reward') || '').trim();
		const rawDailyCap = String(form.get('dailyCap') || '').trim();
		const db = await getDB();
		const permissionRows = await db`
			SELECT permissions FROM user_guilds
			WHERE user_id=${user.id} AND guild_id=${guildId} LIMIT 1
		`;
		if (permissionRows.length !== 1 || !canManageGuild(String(permissionRows[0].permissions)))
			return fail(403, { message: '서버 관리 권한이 없습니다.' });
		const disabled = /^0(?:\.0{1,2})?$/.test(rawReward) && /^0(?:\.0{1,2})?$/.test(rawDailyCap);
		const reward = disabled ? '0.00' : parseMoney(rawReward);
		const dailyCap = disabled ? '0.00' : parseMoney(rawDailyCap);
		if (!reward || !dailyCap)
			return fail(400, { message: '보상과 일일 한도는 0.01 이상의 금액으로 입력해 주세요.' });
		if (!disabled && moneyToCents(dailyCap) < moneyToCents(reward) * 3n)
			return fail(400, { message: '일일 한도는 1인 채널 1회 보상보다 작을 수 없습니다.' });
		await setVoiceActivitySettings(guildId, { reward, dailyCap });
		return {
			success: true,
			message: disabled
				? '음성 활동 보상을 비활성화했습니다.'
				: `음성 활동 기본 보상을 ${formatMoneyDisplay(reward)}, 일일 한도를 ${formatMoneyDisplay(dailyCap)}(으)로 설정했습니다.`
		};
	},
	monthlyBurn: async ({ cookies, request }) => {
		const user = await getSessionUser(cookies);
		if (!user) return fail(401, { message: '로그인이 필요합니다.' });
		const form = await request.formData();
		const guildId = String(form.get('guildId') || '');
		const enabled = form.get('enabled') === 'on';
		const percentage = String(form.get('percentage') || '').trim();
		const day = Number(form.get('day'));
		const hour = Number(form.get('hour'));
		const minute = Number(form.get('minute'));
		const db = await getDB();
		const rows = await db`
			SELECT permissions FROM user_guilds
			WHERE user_id=${user.id} AND guild_id=${guildId} LIMIT 1
		`;
		if (rows.length !== 1 || !canManageGuild(String(rows[0].permissions)))
			return fail(403, { message: '서버 관리 권한이 필요합니다.' });
		if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(percentage))
			return fail(400, { message: '소각 비율은 0.01%~100%로 입력해 주세요.' });
		const [whole, fraction = ''] = percentage.split('.');
		const basisPoints = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
		if (basisPoints < 1 || basisPoints > 10_000)
			return fail(400, { message: '소각 비율은 0.01%~100%로 입력해 주세요.' });
		if (!Number.isInteger(day) || day < 1 || day > 28)
			return fail(400, { message: '실행일은 매월 1일~28일 중에서 선택해 주세요.' });
		if (
			!Number.isInteger(hour) ||
			hour < 0 ||
			hour > 23 ||
			!Number.isInteger(minute) ||
			minute < 0 ||
			minute > 59
		)
			return fail(400, { message: '올바른 실행 시간을 입력해 주세요.' });
		await setMonthlyBurnSettings(guildId, { enabled, basisPoints, day, hour, minute });
		return {
			success: true,
			message: enabled
				? `월간 소각을 매월 ${day}일 ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}에 ${percentage}%로 설정했습니다.`
				: '월간 소각을 비활성화했습니다.'
		};
	},
	visibility: async ({ cookies, request }) => {
		const user = await getSessionUser(cookies);
		if (!user) return fail(401, { message: '로그인이 필요합니다.' });
		const form = await request.formData();
		const guildId = String(form.get('guildId') || '');
		const db = await getDB();
		const rows =
			await db`SELECT permissions FROM user_guilds WHERE user_id=${user.id} AND guild_id=${guildId} LIMIT 1`;
		if (rows.length !== 1 || !canManageGuild(String(rows[0].permissions)))
			return fail(403, { message: '서버 관리 권한이 필요합니다.' });
		await setVisibilitySettings(guildId, {
			publicBalanceEnabled: form.get('publicBalanceEnabled') === 'on',
			rankingEnabled: form.get('rankingEnabled') === 'on'
		});
		return { success: true, message: '공개 범위 설정을 저장했습니다.' };
	},
	notifications: async ({ cookies, request }) => {
		const user = await getSessionUser(cookies);
		if (!user) return fail(401, { message: '로그인이 필요합니다.' });
		const form = await request.formData();
		const guildId = String(form.get('guildId') || '');
		const channelId = String(form.get('channelId') || '') || null;
		const db = await getDB();
		const rows =
			await db`SELECT permissions FROM user_guilds WHERE user_id=${user.id} AND guild_id=${guildId} LIMIT 1`;
		if (rows.length !== 1 || !canManageGuild(String(rows[0].permissions)))
			return fail(403, { message: '서버 관리 권한이 필요합니다.' });
		if (channelId) {
			const channels = await getGuildTextChannels(guildId);
			if (!channels.some((channel) => channel.id === channelId))
				return fail(400, { message: '유효한 텍스트 채널을 선택해 주세요.' });
		}
		await setNotificationChannel(guildId, channelId);
		return {
			success: true,
			message: channelId ? '거래 알림 채널을 저장했습니다.' : '거래 알림을 비활성화했습니다.'
		};
	},
	rolePlan: async ({ cookies, request }) => {
		const user = await getSessionUser(cookies);
		if (!user) return fail(401, { message: '로그인이 필요합니다.' });
		const form = await request.formData();
		const guildId = String(form.get('guildId') || ''),
			roleId = String(form.get('roleId') || '');
		const amount = parseMoney(String(form.get('amount') || '').trim());
		const db = await getDB();
		const permission =
			await db`SELECT permissions FROM user_guilds WHERE user_id=${user.id} AND guild_id=${guildId}`;
		if (!permission.length || !canManageGuild(String(permission[0].permissions)))
			return fail(403, { message: '서버 관리 권한이 필요합니다.' });
		if (!amount) return fail(400, { message: '월 요금은 0.01 이상이어야 합니다.' });
		const role = (await getGuildRoles(guildId)).find(
			(item) => item.id === roleId && !item.managed && item.name !== '@everyone'
		);
		if (!role) return fail(400, { message: '등록할 수 있는 역할을 선택해 주세요.' });
		await saveRolePlan(guildId, role.id, role.name, amount);
		return { success: true, message: `${role.name} 역할 구독 상품을 저장했습니다.` };
	},
	disableRolePlan: async ({ cookies, request }) => {
		const user = await getSessionUser(cookies);
		if (!user) return fail(401, { message: '로그인이 필요합니다.' });
		const form = await request.formData();
		const guildId = String(form.get('guildId') || '');
		const db = await getDB();
		const permission =
			await db`SELECT permissions FROM user_guilds WHERE user_id=${user.id} AND guild_id=${guildId}`;
		if (!permission.length || !canManageGuild(String(permission[0].permissions)))
			return fail(403, { message: '서버 관리 권한이 필요합니다.' });
		const planId = String(form.get('planId') || '');
		const subscriptions = await db`SELECT rs.user_id,rp.role_id FROM role_subscriptions rs
			JOIN role_subscription_plans rp ON rp.id=rs.plan_id
			WHERE rs.plan_id=${planId} AND rs.guild_id=${guildId} AND rs.status='active'`;
		await disableRolePlan(guildId, planId);
		await Promise.all(
			subscriptions.map((row: Record<string, unknown>) =>
				removeGuildMemberRole(guildId, String(row.user_id), String(row.role_id)).catch(
					console.error
				)
			)
		);
		return { success: true, message: '역할 상품과 연결된 자동 결제를 비활성화했습니다.' };
	},
	mint: async ({ cookies, request }) => handleAdjustment(cookies, request, 'mint'),
	burn: async ({ cookies, request }) => handleAdjustment(cookies, request, 'burn')
};

function optionalPrice(value: FormDataEntryValue | null): string | null | undefined {
	const raw = String(value || '').trim();
	return raw === '' ? null : (parseMoney(raw) ?? undefined);
}

function parseSignedMoney(value: string): string | null {
	if (!/^-?(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(value)) return null;
	const negative = value.startsWith('-');
	const amount = parseMoney(negative ? value.slice(1) : value);
	return amount ? `${negative ? '-' : ''}${amount}` : null;
}

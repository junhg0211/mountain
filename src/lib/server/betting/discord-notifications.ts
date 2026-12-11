import { ActionRowBuilder, ButtonBuilder, ButtonStyle, escapeMarkdown } from 'discord.js';
import { getDB } from '../db';
import { getNotificationChannel } from '../db/guild-settings';
import { localized, type Language } from './messages';
import { readSession, type SessionKey } from './storage';
import { sessionView } from './view';

const state = globalThis as typeof globalThis & {
	mountainCbpNotificationUpdates?: Map<string, Promise<void>>;
};
const updates = (state.mountainCbpNotificationUpdates ??= new Map());

export function notifyBettingParticipants(key: SessionKey): Promise<void> {
	const id = `${key.guildId}:${key.sessionId}`;
	const previous = updates.get(id) ?? Promise.resolve();
	const update = previous.catch(() => undefined).then(() => updateNotification(key));
	updates.set(id, update);
	const clear = () => {
		if (updates.get(id) === update) updates.delete(id);
	};
	void update.then(clear, clear);
	return update;
}

async function updateNotification(key: SessionKey) {
	const token = process.env.BOT_TOKEN;
	if (!token) return;
	const channelId = await getNotificationChannel(key.guildId);
	if (!channelId) return;
	const db = await getDB();
	const [session] = await readSession(db, key);
	if (!session) return;
	const view = await sessionView(key);
	const round = view.round;
	if (!round) return;
	const language = (view.dashboard?.locale ?? 'ko') as Language;
	const t = (en: string, ko: string, ja: string) => localized(language, en, ko, ja);
	const next = round.turnUserId;
	const status = round.status;
	const opening = view.events[0]?.action === 'START';
	const notifyAll = opening || round.allCalled || round.endedByFold || status !== 'BETTING';
	const recipients = notifyAll
		? view.participants
				.filter(
					(player) =>
						round.endedByFold || status === 'CANCELLED' || status === 'SETTLED' || !player.folded
				)
				.map((player) => player.userId)
		: next
			? [next]
			: [];
	if (!recipients.length) return;
	const notice = {
		SETTLED: t('Round settled', '정산 완료', '精算完了'),
		CANCELLED: t(
			'Round cancelled and refunded',
			'판 무효화 및 환불 완료',
			'ラウンド取消・返金完了'
		),
		BETTING_CLOSED: t('Betting closed', '베팅 마감', 'ベット終了'),
		SETTLEMENT_PENDING: t('Waiting for settlement', '정산 대기', '精算待ち')
	};
	const lines = [
		`**${escapeMarkdown(view.title)}** · #${round.sequence} · ${t('Stage', '단계', '段階')} ${round.stage}`,
		recipients.map((id) => `<@${id}>`).join(' ')
	];
	if (round.allCalled) lines.push(`**✓ ${t('All called', '전원 콜', '全員コール')}**`);
	else if (round.endedByFold)
		lines.push(
			`**✓ ${t('Betting stage complete after a fold', '기권으로 베팅 단계 종료', 'フォールドでベット段階終了')}**`
		);
	if (view.ended) lines.push(t('Game ended', '게임 종료', 'ゲーム終了'));
	else if (status === 'BETTING') {
		if (opening) lines.push(t('Round started', '판 시작', 'ラウンド開始'));
		if (next)
			lines.push(
				`${t('Turn', '차례', '手番')} · <@${next}>${round.turnDeadline ? ` · <t:${Math.ceil(round.turnDeadline / 1000)}:R>` : ''}`
			);
	} else if (status !== 'WAITING') lines.push(notice[status]);
	if (status === 'SETTLED') {
		lines.push(
			view.participants
				.filter((player) => player.payout !== null)
				.map((player) => `<@${player.userId}> +${player.payout} ƒ`)
				.join(' · ')
		);
	}
	const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
		new ButtonBuilder()
			.setStyle(ButtonStyle.Primary)
			.setCustomId(`cbp:panel:${view.id}`)
			.setLabel(t('Open betting panel', '베팅 패널 열기', 'ベットパネルを開く'))
	);
	const url = `https://discord.com/api/v10/channels/${channelId}/messages`;
	const headers = { Authorization: `Bot ${token}`, 'Content-Type': 'application/json' };
	const message = { content: lines.filter(Boolean).join('\n'), components: [row.toJSON()] };
	if (session.notification_channel_id === channelId && session.notification_message_id) {
		const edited = await fetch(`${url}/${session.notification_message_id}`, {
			method: 'PATCH',
			headers,
			body: JSON.stringify({ ...message, allowed_mentions: { parse: [] } })
		});
		if (edited.ok) return;
		const deleted =
			edited.status === 404 && (await edited.json().catch(() => null))?.code === 10008;
		if (!deleted) throw new Error(`Betting notification edit failed (${edited.status}).`);
	}
	const created = await fetch(url, {
		method: 'POST',
		headers,
		body: JSON.stringify({ ...message, allowed_mentions: { parse: [], users: recipients } })
	});
	if (!created.ok) throw new Error(`Betting notification creation failed (${created.status}).`);
	const { id: messageId } = (await created.json()) as { id: string };
	await db`
		UPDATE cbp_sessions SET notification_channel_id=${channelId}, notification_message_id=${messageId}
		WHERE guild_id=${key.guildId} AND id=${key.sessionId}
	`;
}

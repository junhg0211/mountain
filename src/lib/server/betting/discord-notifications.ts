import { ActionRowBuilder, ButtonBuilder, ButtonStyle, escapeMarkdown } from 'discord.js';
import { sendUserMentionNotification } from '../bot/notifications';
import { localized, type Language } from './messages';
import type { SessionKey } from './storage';
import { sessionView } from './view';

// Keep recent revisions so concurrent post-commit refreshes don't ping the same turn twice.
const state = globalThis as typeof globalThis & { mountainCbpNotifiedTurns?: Set<string> };
const recentTurns = (state.mountainCbpNotifiedTurns ??= new Set());

export async function notifyBettingParticipants(key: SessionKey) {
	if (!process.env.BOT_TOKEN) return;
	const view = await sessionView(key);
	const round = view.round;
	if (!round || view.ended) return;
	const language = (view.dashboard?.locale ?? 'ko') as Language;
	const t = (en: string, ko: string, ja: string) => localized(language, en, ko, ja);
	const next = round.turnUserId;
	const status = round.status;
	const opening = view.events[0]?.action === 'START';
	const notifyAll = opening || round.allCalled || status !== 'BETTING';
	const recipients = notifyAll
		? view.participants
				.filter((player) => status === 'CANCELLED' || status === 'SETTLED' || !player.folded)
				.map((player) => player.userId)
		: next
			? [next]
			: [];
	if (!recipients.length) return;
	const revision = `${key.guildId}:${key.sessionId}:${round.token}`;
	if (recentTurns.has(revision)) return;
	recentTurns.add(revision);
	if (recentTurns.size > 1000) {
		const oldest = recentTurns.values().next().value;
		if (oldest) recentTurns.delete(oldest);
	}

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
	if (status === 'BETTING') {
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
	await sendUserMentionNotification(key.guildId, lines.filter(Boolean).join('\n'), recipients, [
		row.toJSON()
	]);
}

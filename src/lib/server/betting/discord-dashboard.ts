import {
	ActionRowBuilder,
	AttachmentBuilder,
	ButtonBuilder,
	ButtonStyle,
	escapeMarkdown,
	REST,
	Routes,
	type RESTPatchAPIChannelMessageJSONBody
} from 'discord.js';
import { localized, statusLabel, type Language } from './messages';
import { getDB } from '../db';
import { readSession, type SessionKey } from './storage';
import { sessionView, type SessionView } from './view';

const state = globalThis as typeof globalThis & {
	mountainCbpRefreshes?: Map<string, Promise<void>>;
};
const updates = (state.mountainCbpRefreshes ??= new Map());

export function dashboardLink(guildId: string, sessionId: string) {
	try {
		const url = new URL(process.env.DASHBOARD_URL || process.env.REDIRECT_URI || '');
		if (url.protocol === 'http:' || url.protocol === 'https:')
			return new URL(`/bets/${sessionId}?guild=${guildId}`, url.origin).toString();
	} catch {
		return null;
	}
	return null;
}

export function personalButtons(view: SessionView, language: Language, host: boolean) {
	const round = view.round;
	if (view.ended) return [];
	if (!view.active) {
		const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
			new ButtonBuilder()
				.setStyle(ButtonStyle.Primary)
				.setCustomId(`cbp:${view.personal?.joined ? 'leave' : 'join'}:${view.id}:${view.sequence}`)
				.setLabel(
					view.personal?.joined
						? localized(language, 'Leave next round', '참가 취소', '参加取消')
						: localized(language, 'Join next round', '참가', '参加')
				)
		);
		if (host)
			row.addComponents(
				new ButtonBuilder()
					.setStyle(ButtonStyle.Success)
					.setCustomId(`cbp:start:${view.id}:${view.version}`)
					.setDisabled(!view.upcoming || view.lobby.length < 2)
					.setLabel(localized(language, 'Start round', '판 시작', 'ラウンド開始')),
				new ButtonBuilder()
					.setStyle(ButtonStyle.Danger)
					.setCustomId(`cbp:end:${view.id}:${view.version}`)
					.setLabel(localized(language, 'End game', '게임 종료', 'ゲーム終了'))
			);
		return [row];
	}
	if (round?.canReopen && host) {
		return [
			new ActionRowBuilder<ButtonBuilder>().addComponents(
				new ButtonBuilder()
					.setStyle(ButtonStyle.Secondary)
					.setCustomId(`cbp:reopen:${view.id}:${round.token}`)
					.setLabel(localized(language, 'Reopen betting', '마무리 취소', 'ベットを再開'))
			)
		];
	}
	if (round?.canAdvance && host) {
		return [
			new ActionRowBuilder<ButtonBuilder>().addComponents(
				new ButtonBuilder()
					.setStyle(ButtonStyle.Primary)
					.setCustomId(`cbp:advance:${view.id}:${round.token}`)
					.setLabel(
						localized(
							language,
							'Start next betting stage',
							'다음 베팅 단계 시작',
							'次のベット段階を開始'
						)
					)
			)
		];
	}
	if (!round || round.status !== 'BETTING') return [];
	return [
		new ActionRowBuilder<ButtonBuilder>().addComponents(
			...view.actions.map(({ action, additional, eligible }) =>
				new ButtonBuilder()
					.setStyle(action === 'FOLD' ? ButtonStyle.Danger : ButtonStyle.Primary)
					.setCustomId(`cbp:act:${view.id}:${round.token}:${action}`)
					.setLabel(additional === null ? action : `${action} · +${additional} ƒ`)
					.setDisabled(!eligible)
			)
		),
		...(host
			? [
					new ActionRowBuilder<ButtonBuilder>().addComponents(
						new ButtonBuilder()
							.setStyle(ButtonStyle.Secondary)
							.setDisabled(!round.canFinish)
							.setCustomId(`cbp:finish:${view.id}:${round.token}`)
							.setLabel(localized(language, 'Finish betting', '베팅 마무리', 'ベット終了')),
						new ButtonBuilder()
							.setStyle(ButtonStyle.Secondary)
							.setCustomId(
								`cbp:finish-reservation:${view.id}:${round.token}:${round.finishReserved ? 'off' : 'on'}`
							)
							.setLabel(
								round.finishReserved
									? localized(
											language,
											'Clear finish reservation',
											'마무리 예약 취소',
											'終了予約を取消'
										)
									: localized(language, 'Reserve finish', '베팅 마무리 예약', '終了を予約')
							)
					)
				]
			: [])
	];
}

export function queueText(view: SessionView) {
	return view.queue
		.map(
			(q, index) =>
				`${index + 1}. ${q.id} | ${q.baseAmount} ƒ · Jump ×${q.multiplier} · Up ×${q.upMultiplier} · N≤${q.maxCounter} · ≤${q.maximum} ƒ`
		)
		.join('\n');
}

export function queueAttachment(view: SessionView) {
	return new AttachmentBuilder(Buffer.from(queueText(view)), { name: 'cbp-queue.txt' });
}

export function automaticNextRoundText(view: SessionView, language: Language) {
	const upcoming = view.upcoming;
	if (!upcoming?.reusesCondition) return null;
	const { baseAmount, multiplier, upMultiplier, maxCounter } = upcoming.condition;
	const title = localized(
		language,
		'Repeat last condition',
		'직전 조건 자동 적용',
		'直前の条件を再使用'
	);
	return `#${upcoming.sequence} · ${title} · ${baseAmount} ƒ · Jump ×${multiplier} · Up ×${upMultiplier} · N≤${maxCounter}`;
}

export function publicDashboard(guildId: string, view: SessionView, language: Language) {
	const t = (en: string, ko: string, ja: string) => localized(language, en, ko, ja);
	const round = view.round;
	const header = `**${escapeMarkdown(view.title)}**\n${t('Host', '개설자', '主催者')} <@${view.ownerId}>`;
	const lines = [header];
	if (round) {
		lines.push(
			`**${statusLabel(round.status, language)}** · #${round.sequence} · ${t('Stage', '단계', '段階')} ${round.stage} · **N = ${round.counter}** · ${round.target} ƒ · ${t('Escrow', '판돈', '掛け金')} ${round.pot} ƒ`,
			`Base ${round.condition.baseAmount} ƒ · Jump ×${round.condition.multiplier} · Up ×${round.condition.upMultiplier} · Max ${round.maximum} ƒ`
		);
		if (round.allCalled) lines.push(`**✓ ${t('All called', '전원 콜', '全員コール')}**`);
		else if (round.endedByFold)
			lines.push(
				`**✓ ${t('Betting stage complete after a fold', '기권으로 베팅 단계 종료', 'フォールドでベット段階終了')}**`
			);
		if (round.turnUserId)
			lines.push(
				`${t('Turn', '차례', '手番')} <@${round.turnUserId}>${round.turnDeadline === null ? '' : ` · <t:${Math.ceil(round.turnDeadline / 1000)}:R>`}`
			);
		lines.push(
			view.participants
				.map(
					(p) =>
						`<@${p.userId}> ${p.committed} ƒ${p.folded ? ' (FOLD)' : p.allIn ? ' (ALL-IN)' : ''}${p.payout !== null && round.status !== 'CANCELLED' ? ` → ${p.payout} ƒ` : ''}`
				)
				.join('\n')
		);
		if (view.participants.some((p) => p.payout !== null) && round.status !== 'CANCELLED')
			lines.push(
				`${t('5% escrow burn', '판돈 5% 소각', '掛け金5%焼却')} ${round.fee} ƒ · ${t('Remainders go in ascending user ID order.', '나머지는 사용자 ID 오름차순으로 배분합니다.', '端数はユーザーIDの昇順で配分します。')}`
			);
	}
	if (view.ended) lines.push(t('Game ended', '게임 종료', 'ゲーム終了'));
	else if (!view.active)
		lines.push(
			`${t('Waiting for round', '참가 대기', '参加待ち')} #${view.sequence + 1} · ${view.lobby.length}`
		);
	lines.push(
		automaticNextRoundText(view, language) ??
			`${t('Queued conditions', '대기 조건', '条件キュー')} ${view.queue.length}${view.queue[0] ? ` · ${view.queue[0].baseAmount} ƒ ×${view.queue[0].multiplier}` : ''}`
	);
	const recent = view.events
		.slice(0, 2)
		.map((e) => `<@${e.userId}> ${e.action} ${e.before}→${e.after} · +${e.amount} ƒ`)
		.join('\n');
	if (recent) lines.push(recent);
	const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
		new ButtonBuilder()
			.setStyle(ButtonStyle.Secondary)
			.setCustomId(`cbp:panel:${view.id}`)
			.setLabel(t('My actions and balance', '내 행동과 잔액', '自分の操作と残高')),
		new ButtonBuilder()
			.setStyle(ButtonStyle.Secondary)
			.setCustomId(`cbp:queue:${view.id}`)
			.setLabel(t('Condition queue', '조건 대기열', '条件キュー'))
	);
	const url = dashboardLink(guildId, view.id);
	if (url)
		row.addComponents(
			new ButtonBuilder()
				.setStyle(ButtonStyle.Link)
				.setURL(url)
				.setLabel(t('Open game', '게임 열기', 'ゲームを開く'))
		);
	return {
		content: lines.filter(Boolean).join('\n'),
		components: [row],
		allowedMentions: { parse: [] as [] }
	};
}

export function refreshDiscordDashboard(key: SessionKey): Promise<void> {
	const id = `${key.guildId}:${key.sessionId}`;
	const previous = updates.get(id) ?? Promise.resolve();
	const update = previous
		.catch(() => undefined)
		.then(async () => {
			const token = process.env.BOT_TOKEN;
			if (!token) return;
			const [session] = await readSession(await getDB(), key);
			if (!session?.dashboard_message_id) return;
			const view = await sessionView(key);
			const dashboard = view.dashboard;
			if (!dashboard) return;
			const { content, components } = publicDashboard(
				key.guildId,
				view,
				dashboard.locale as Language
			);
			const body: RESTPatchAPIChannelMessageJSONBody = {
				content,
				components: components.map((component) => component.toJSON()),
				allowed_mentions: { parse: [] }
			};
			await new REST()
				.setToken(token)
				.patch(Routes.channelMessage(dashboard.channelId, dashboard.messageId), { body });
		});
	updates.set(id, update);
	const clear = () => {
		if (updates.get(id) === update) updates.delete(id);
	};
	void update.then(clear, clear);
	return update;
}

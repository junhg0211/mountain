import { ActionRowBuilder, ButtonBuilder, ButtonStyle, escapeMarkdown } from 'discord.js';
import { getDB } from '../db';
import { getNotificationChannel } from '../db/guild-settings';
import { localized, type Language } from './messages';
import { readSession, type SessionKey } from './storage';
import { sessionView } from './view';

interface NotificationUpdate {
	pending: boolean;
	done: Promise<void>;
}

const shared = globalThis as typeof globalThis & {
	mountainCbpNotificationQueue?: {
		updates: Map<string, NotificationUpdate>;
		channelCooldowns: Map<string, number>;
		globalCooldown: number;
	};
};
const queue = (shared.mountainCbpNotificationQueue ??= {
	updates: new Map(),
	channelCooldowns: new Map(),
	globalCooldown: 0
});

export function notifyBettingParticipants(key: SessionKey): Promise<void> {
	const id = `${key.guildId}:${key.sessionId}`;
	const active = queue.updates.get(id);
	if (active) {
		active.pending = true;
		return active.done;
	}
	const update: NotificationUpdate = {
		pending: true,
		done: Promise.resolve().then(() => flushNotification(key, id, update))
	};
	queue.updates.set(id, update);
	return update.done;
}

async function waitForDiscord(channelId: string) {
	for (;;) {
		const channelCooldown = queue.channelCooldowns.get(channelId) ?? 0;
		const remaining = Math.max(channelCooldown, queue.globalCooldown) - Date.now();
		if (remaining <= 0) {
			queue.channelCooldowns.delete(channelId);
			return;
		}
		await new Promise<void>((resolve) => {
			setTimeout(resolve, Math.min(remaining, 60_000)).unref();
		});
	}
}

async function flushNotification(key: SessionKey, id: string, update: NotificationUpdate) {
	try {
		let retries = 0;
		while (update.pending) {
			const token = process.env.BOT_TOKEN;
			const channelId = token && (await getNotificationChannel(key.guildId));
			if (!token || !channelId) return;
			await waitForDiscord(channelId);
			// Requests queued during a cooldown are covered by the fresh snapshot below.
			update.pending = false;
			const rateLimit = await updateNotification(key, channelId, token);
			if (rateLimit) {
				await pauseNotificationWrites(rateLimit, channelId);
				if (++retries > 4) throw new Error('Discord is still rate limiting betting notifications.');
				update.pending = true;
			} else retries = 0;
		}
	} finally {
		queue.updates.delete(id);
	}
}

async function pauseNotificationWrites(response: Response, channelId: string) {
	const body = (await response.json().catch(() => null)) as {
		retry_after?: number;
		global?: boolean;
	} | null;
	const delays = [Number(response.headers.get('retry-after')), Number(body?.retry_after)].filter(
		(seconds) => Number.isFinite(seconds) && seconds > 0
	);
	const until = Date.now() + (delays.length ? Math.ceil(Math.max(...delays) * 1000) : 5000);
	if (
		body?.global ||
		response.headers.get('x-ratelimit-global') === 'true' ||
		response.headers.get('x-ratelimit-scope') === 'global'
	) {
		queue.globalCooldown = Math.max(queue.globalCooldown, until);
	} else {
		queue.channelCooldowns.set(
			channelId,
			Math.max(queue.channelCooldowns.get(channelId) ?? 0, until)
		);
	}
}

async function updateNotification(key: SessionKey, channelId: string, token: string) {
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
			signal: AbortSignal.timeout(5000),
			headers,
			body: JSON.stringify({ ...message, allowed_mentions: { parse: [] } })
		});
		if (edited.ok) return;
		if (edited.status === 429) return edited;
		const deleted =
			edited.status === 404 && (await edited.json().catch(() => null))?.code === 10008;
		if (!deleted) throw new Error(`Betting notification edit failed (${edited.status}).`);
	}
	const created = await fetch(url, {
		method: 'POST',
		signal: AbortSignal.timeout(5000),
		headers,
		body: JSON.stringify({ ...message, allowed_mentions: { parse: [], users: recipients } })
	});
	if (created.status === 429) return created;
	if (!created.ok) throw new Error(`Betting notification creation failed (${created.status}).`);
	const { id: messageId } = (await created.json()) as { id: string };
	await db`
		UPDATE cbp_sessions SET notification_channel_id=${channelId}, notification_message_id=${messageId}
		WHERE guild_id=${key.guildId} AND id=${key.sessionId}
	`;
}

import type { RESTPostAPIChannelMessageJSONBody } from 'discord.js';
import { getNotificationChannel, getNotificationChannels } from '$lib/server/db/guild-settings';

export interface TransactionNotificationOptions {
	/**
	 * Users who need to notice this transaction. Mentions remain opt-in so routine
	 * activity-log messages do not create unnecessary Discord notifications.
	 */
	mentionUserIds?: readonly string[];
}

export async function sendBotRestartNotifications(): Promise<void> {
	if (!process.env.BOT_TOKEN) return;

	try {
		const channels = await getNotificationChannels();
		await Promise.all(
			channels.map(async ({ channelId }) => {
				try {
					const response = await fetch(
						`https://discord.com/api/v10/channels/${channelId}/messages`,
						{
							method: 'POST',
							headers: {
								Authorization: `Bot ${process.env.BOT_TOKEN}`,
								'Content-Type': 'application/json'
							},
							body: JSON.stringify({
								content: 'Mountain 봇이 재시작되었습니다.',
								allowed_mentions: { parse: [] }
							})
						}
					);
					if (!response.ok)
						throw new Error(`Discord message request failed (${response.status}).`);
				} catch (error) {
					console.error(`Bot restart notification failed for channel ${channelId}:`, error);
				}
			})
		);
	} catch (error) {
		console.error('Bot restart notifications failed:', error);
	}
}

export async function sendTransactionNotification(
	guildId: string,
	content: string,
	options: TransactionNotificationOptions = {}
): Promise<void> {
	const channelId = await getNotificationChannel(guildId);
	if (!channelId || !process.env.BOT_TOKEN) return;
	const mentionUserIds = [...new Set(options.mentionUserIds ?? [])];
	const inlineContent = content
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean)
		.join(' · ');
	if (!inlineContent) return;
	try {
		const response = await fetch(`https://discord.com/api/v10/channels/${channelId}/messages`, {
			method: 'POST',
			headers: {
				Authorization: `Bot ${process.env.BOT_TOKEN}`,
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				content: inlineContent,
				allowed_mentions: {
					parse: [],
					...(mentionUserIds.length ? { users: mentionUserIds } : {})
				}
			})
		});
		if (!response.ok) throw new Error(`Discord message request failed (${response.status}).`);
	} catch (error) {
		console.error('Transaction notification failed:', error);
	}
}

export async function sendUserMentionNotification(
	guildId: string,
	content: string,
	userIds: string[],
	components?: RESTPostAPIChannelMessageJSONBody['components']
): Promise<boolean> {
	const channelId = await getNotificationChannel(guildId);
	if (!channelId || !process.env.BOT_TOKEN || !content.trim() || !userIds.length) return false;
	try {
		const response = await fetch(`https://discord.com/api/v10/channels/${channelId}/messages`, {
			method: 'POST',
			headers: {
				Authorization: `Bot ${process.env.BOT_TOKEN}`,
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				content: content.trim(),
				components,
				allowed_mentions: { parse: [], users: userIds }
			})
		});
		if (!response.ok) throw new Error(`Discord message request failed (${response.status}).`);
		return true;
	} catch (error) {
		console.error('Discord mention notification failed:', error);
		return false;
	}
}

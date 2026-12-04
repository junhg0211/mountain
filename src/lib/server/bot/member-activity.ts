import { recordMessageActivity, recordReactionActivity } from '$lib/server/db/member-activity';
import { ensureUser } from '$lib/server/db/users';
import type { GatewayMessageReactionAddDispatchData, Message } from 'discord.js';

export async function handleMemberMessage(message: Message) {
	if (!message.guildId || message.author.bot || message.system) return;
	await ensureUser(
		message.author.id,
		message.member?.displayName || message.author.globalName || message.author.username,
		message.author.displayAvatarURL()
	);
	await recordMessageActivity(message.guildId, message.author.id, message.createdAt);
}

export async function handleMemberReaction(reaction: GatewayMessageReactionAddDispatchData) {
	const reactor = reaction.member?.user;
	if (!reaction.guild_id || !reactor || reactor.bot) return;
	const { id, name } = reaction.emoji;
	const emoji = id ? `custom:${id}` : name && `unicode:${name}`;
	if (emoji)
		await recordReactionActivity(reaction.guild_id, reaction.user_id, reaction.message_id, emoji);
}

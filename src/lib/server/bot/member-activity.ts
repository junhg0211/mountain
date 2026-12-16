import { formatMoneyDisplay } from '$lib/economy/money-display';
import {
	AttendanceAlreadyClaimedError,
	AttendanceDisabledError,
	canClaimAttendance,
	claimAttendance
} from '$lib/server/db/attendance';
import { getCurrencyUnit } from '$lib/server/db/guild-settings';
import { recordMessageActivity, recordReactionActivity } from '$lib/server/db/member-activity';
import { ensureUser } from '$lib/server/db/users';
import { discordMemberProfile } from '$lib/server/discord/users';
import type { GatewayMessageReactionAddDispatchData, Message, VoiceState } from 'discord.js';
import { sendTransactionNotification } from './notifications';

async function claimActivityAttendance(guildId: string, userId: string) {
	try {
		if (!(await canClaimAttendance(guildId, userId))) return;
		const result = await claimAttendance(guildId, userId);
		const unit = await getCurrencyUnit(guildId);
		await sendTransactionNotification(
			guildId,
			`📅 **자동 출석 보상**\n사용자: <@${userId}>\n지급액: **${formatMoneyDisplay(result.reward)} ${unit}**\n지급 후 잔액: **${formatMoneyDisplay(result.balance)} ${unit}**\n연속 출석: **${result.currentStreak}일** · 최장 **${result.longestStreak}일**`
		);
	} catch (error) {
		if (error instanceof AttendanceAlreadyClaimedError || error instanceof AttendanceDisabledError)
			return;
		console.error('Automatic attendance failed:', error);
	}
}

export async function handleMemberMessage(message: Message) {
	if (!message.guildId || message.author.bot || message.system) return;
	await ensureUser(
		message.author.id,
		message.member?.displayName || message.author.globalName || message.author.username,
		message.author.displayAvatarURL()
	);
	await Promise.all([
		recordMessageActivity(message.guildId, message.author.id, message.createdAt),
		claimActivityAttendance(message.guildId, message.author.id)
	]);
}

export async function handleMemberReaction(reaction: GatewayMessageReactionAddDispatchData) {
	const member = reaction.member;
	const reactor = member?.user;
	if (!reaction.guild_id || !member || !reactor || reactor.bot) return;
	const { id, name } = reaction.emoji;
	const emoji = id ? `custom:${id}` : name && `unicode:${name}`;
	if (!emoji) return;
	const now = new Date();
	const { username, avatarUrl } = discordMemberProfile(reaction.guild_id, {
		user: reactor,
		nick: member.nick ?? null,
		avatar: member.avatar
	});
	await ensureUser(reactor.id, username, avatarUrl);
	await Promise.all([
		recordReactionActivity(reaction.guild_id, reactor.id, reaction.message_id, emoji, now),
		claimActivityAttendance(reaction.guild_id, reactor.id)
	]);
}

export async function handleMemberVoiceJoin(previous: VoiceState, current: VoiceState) {
	if (!current.channelId || current.channelId === previous.channelId) return;
	const member = current.member;
	if (!member || member.user.bot) return;
	await ensureUser(member.id, member.displayName, member.user.displayAvatarURL());
	await claimActivityAttendance(current.guild.id, member.id);
}

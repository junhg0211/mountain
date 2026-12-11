import { getGuildMember, getGuildMemberPermissions } from '../discord/users';
import { isDiscordGuildUnavailable } from '../discord/guild-lookups';
import { ensureUser } from '../db/users';
import { canManageGuild } from '../db/user-guilds';
import { getDB } from '../db';
import { publishBettingUpdate } from '../realtime';
import { CbpError, readLobby } from './storage';
import { mutateSession, type Actor, type Mutation } from './service';
import { notifyBettingParticipants } from './discord-notifications';
import { refreshDiscordDashboard } from './discord-dashboard';

export async function verifiedActor(
	guildId: string,
	userId: string,
	{ allowCached = false, management = true } = {}
): Promise<Actor> {
	if (!/^\d{17,20}$/.test(guildId)) throw new CbpError('membership');
	const member = await getGuildMember(guildId, userId, allowCached);
	if (!member || member.user.bot) throw new CbpError('membership');
	let canManage = false;
	if (management) {
		try {
			const live = await getGuildMemberPermissions(guildId, userId, member, allowCached);
			if (!live) throw new CbpError('membership');
			canManage = live.isOwner || canManageGuild(live.permissions);
		} catch (error) {
			// A verified member can read the game while management controls are unavailable.
			if (!allowCached || !isDiscordGuildUnavailable(error)) throw error;
		}
	}
	return { guildId, userId, canManage };
}

export async function verifiedRecipient(guildId: string, userId: string) {
	if (!/^\d{17,20}$/.test(userId)) throw new CbpError('invalid');
	const member = await getGuildMember(guildId, userId);
	if (!member || member.user.bot) throw new CbpError('membership');
	const avatar = member.user.avatar
		? `https://cdn.discordapp.com/avatars/${userId}/${member.user.avatar}.png`
		: `https://cdn.discordapp.com/embed/avatars/${(BigInt(userId) >> 22n) % 6n}.png`;
	await ensureUser(userId, member.user.global_name || member.user.username, avatar);
}

export async function startInput(
	actor: Actor,
	sessionId: string,
	version: number
): Promise<Mutation> {
	const db = await getDB();
	const lobby = await readLobby(db, { guildId: actor.guildId, sessionId });
	const members = await Promise.all(
		lobby.map(async (row: { user_id: string }) => {
			const member = await getGuildMember(actor.guildId, row.user_id);
			return member && !member.user.bot ? row.user_id : null;
		})
	);
	return {
		operation: 'start',
		version,
		eligibleUserIds: members.filter((id: string | null): id is string => id !== null)
	};
}

export async function applyMutation(
	actor: Actor,
	sessionId: string,
	requestId: string,
	input: Mutation
) {
	const changed = await mutateSession(actor, sessionId, requestId, input);
	if (input.operation !== 'reserve') refreshBettingViews(actor.guildId, sessionId, changed);
	if (
		changed &&
		['start', 'act', 'advance', 'finish', 'reopen', 'result', 'settle', 'cancel', 'end'].includes(
			input.operation
		)
	)
		queueBettingNotification(actor.guildId, sessionId);
}

export function refreshBettingViews(guildId: string, sessionId: string, changed = true) {
	if (changed) publishBettingUpdate(guildId, sessionId);
	// Reload fresh committed state even on an idempotent replay so a previous edit failure can heal.
	void refreshDiscordDashboard({ guildId, sessionId }).catch((error) =>
		console.error('CBP dashboard refresh failed:', error)
	);
}

export function queueBettingNotification(guildId: string, sessionId: string) {
	void notifyBettingParticipants({ guildId, sessionId }).catch((error) =>
		console.error('CBP participant notification failed:', error)
	);
}

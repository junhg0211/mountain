import { getGuildMember, getLiveGuildMembership } from '../discord/users';
import { ensureUser } from '../db/users';
import { canManageGuild } from '../db/user-guilds';
import { getDB } from '../db';
import { publishBettingUpdate } from '../realtime';
import { CbpError, readLobby } from './storage';
import { mutateSession, type Actor, type Mutation } from './service';
import { refreshDiscordDashboard } from './discord-dashboard';

export async function verifiedActor(guildId: string, userId: string): Promise<Actor> {
	if (!/^\d{17,20}$/.test(guildId)) throw new CbpError('membership');
	const live = await getLiveGuildMembership(guildId, userId);
	if (!live || live.isBot) throw new CbpError('membership');
	return { guildId, userId, canManage: live.isOwner || canManageGuild(live.permissions) };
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
	if (changed) publishBettingUpdate(actor.guildId, sessionId);
	// Reload fresh committed state even on an idempotent replay so a previous edit failure can heal.
	void refreshDiscordDashboard({ guildId: actor.guildId, sessionId }).catch((error) =>
		console.error('CBP dashboard refresh failed:', error)
	);
}

import { getGuildActivityScores, recentActivityDateRange } from '$lib/server/db/member-activity';
import { canManageGuild } from '$lib/server/db/user-guilds';
import { getLiveGuildMembership } from '$lib/server/discord/users';

export async function getGuildActivityAccess(guildId: string, userId: string) {
	try {
		const membership = await getLiveGuildMembership(guildId, userId);
		return membership && (membership.isOwner || canManageGuild(membership.permissions))
			? 'allowed'
			: 'forbidden';
	} catch (error) {
		console.error(`Activity access lookup failed for ${guildId}:`, error);
		return 'unavailable';
	}
}

export async function readGuildActivityScores(
	guildId: string,
	dateRange = recentActivityDateRange()
) {
	try {
		return { status: 'ready', ...(await getGuildActivityScores(guildId, dateRange)) } as const;
	} catch (error) {
		console.error(`Activity score lookup failed for ${guildId}:`, error);
		return { status: 'unavailable' } as const;
	}
}

export async function loadGuildActivityScores(guildId: string, userId: string) {
	const status = await getGuildActivityAccess(guildId, userId);
	if (status !== 'allowed') return { status } as const;
	return readGuildActivityScores(guildId);
}

export type GuildActivityScoresResult = Awaited<ReturnType<typeof loadGuildActivityScores>>;

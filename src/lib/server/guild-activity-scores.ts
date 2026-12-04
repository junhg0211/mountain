import { getGuildActivityScores, recentActivityDateRange } from '$lib/server/db/member-activity';
import { canManageGuild } from '$lib/server/db/user-guilds';
import { getLiveGuildMembership } from '$lib/server/discord/users';

export async function loadGuildActivityScores(
	guildId: string,
	userId: string,
	dateRange = recentActivityDateRange()
) {
	try {
		const membership = await getLiveGuildMembership(guildId, userId);
		if (!membership || (!membership.isOwner && !canManageGuild(membership.permissions))) {
			return { status: 'forbidden' } as const;
		}
		return { status: 'ready', ...(await getGuildActivityScores(guildId, dateRange)) } as const;
	} catch (error) {
		console.error(`Activity score lookup failed for ${guildId}:`, error);
		return { status: 'unavailable' } as const;
	}
}

export type GuildActivityScoresResult = Awaited<ReturnType<typeof loadGuildActivityScores>>;

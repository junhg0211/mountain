import { getSessionUser } from '$lib/server/auth';
import { getDB } from '$lib/server/db';
import { canManageGuild } from '$lib/server/db/user-guilds';
import { discordMemberProfile, searchGuildMembers } from '$lib/server/discord/users';
import { error, json, type RequestHandler } from '@sveltejs/kit';

export const GET: RequestHandler = async ({ cookies, params, url }) => {
	const user = await getSessionUser(cookies);
	if (!user) error(401, 'Authentication required.');
	if (!params.guildId) error(400, 'Guild ID is required.');
	const query = (url.searchParams.get('q') || '').trim();
	const includeSelf = url.searchParams.get('includeSelf') === 'true';
	if (query.length < 1 || query.length > 32) return json({ members: [] });

	const db = await getDB();
	const membership = await db`
		SELECT permissions FROM user_guilds
		WHERE user_id = ${user.id} AND guild_id = ${params.guildId} LIMIT 1
	`;
	if (membership.length !== 1) error(403, 'Guild access denied.');
	const canIncludeSelf = includeSelf && canManageGuild(String(membership[0].permissions));

	const guildId = params.guildId;
	const members = await searchGuildMembers(guildId, query, canIncludeSelf ? undefined : user.id);
	return json({
		members: members.map((member) => ({
			id: member.user.id,
			...discordMemberProfile(guildId, member)
		}))
	});
};

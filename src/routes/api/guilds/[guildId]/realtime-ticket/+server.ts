import { getSessionUser } from '$lib/server/auth';
import { getDB } from '$lib/server/db';
import { isDiscordGuildUnavailable } from '$lib/server/discord/guild-lookups';
import { getGuildMember } from '$lib/server/discord/users';
import { createRealtimeTicket } from '$lib/server/realtime';
import { error, json, type RequestHandler } from '@sveltejs/kit';

export const POST: RequestHandler = async ({ cookies, params, url, setHeaders }) => {
	const user = await getSessionUser(cookies);
	if (!user) error(401, 'Authentication required.');
	if (!params.guildId) error(400, 'Guild ID is required.');
	const purpose = url.searchParams.get('purpose') ?? 'basecamp';
	if (purpose !== 'betting' && purpose !== 'basecamp') error(400, 'Invalid ticket purpose.');
	const db = await getDB();
	const membership = await db`
		SELECT 1 FROM user_guilds WHERE user_id=${user.id} AND guild_id=${params.guildId} LIMIT 1
	`;
	if (membership.length !== 1) error(403, 'Guild access denied.');
	if (purpose === 'betting') {
		if (!/^\d{17,20}$/.test(params.guildId)) error(403, 'Guild access denied.');
		try {
			const member = await getGuildMember(params.guildId, user.id, true);
			if (!member || member.user.bot) error(403, 'Guild access denied.');
		} catch (cause) {
			if (!isDiscordGuildUnavailable(cause)) throw cause;
			setHeaders({ 'retry-after': String(cause.retryAfter), 'cache-control': 'private, no-store' });
			error(503, 'Discord membership verification is temporarily unavailable.');
		}
	}
	return json(
		{ ticket: createRealtimeTicket(params.guildId, user.id, purpose) },
		{ headers: { 'cache-control': 'private, no-store' } }
	);
};

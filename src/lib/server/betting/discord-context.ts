import { getDB } from '../db';
import { CbpError } from './storage';

export async function readDiscordContext(guildId: string, userId: string) {
	const db = await getDB();
	const [row] = await db`
		SELECT c.session_id FROM cbp_discord_contexts c
		JOIN cbp_sessions s ON s.guild_id=c.guild_id AND s.id=c.session_id
		WHERE c.guild_id=${guildId} AND c.user_id=${userId} AND s.ended_at IS NULL
	`;
	return row ? String(row.session_id) : null;
}

export async function selectDiscordContext(guildId: string, userId: string, sessionId: string) {
	const db = await getDB();
	const result = await db`
		INSERT INTO cbp_discord_contexts (guild_id, user_id, session_id)
		SELECT guild_id, ${userId}, id FROM cbp_sessions
		WHERE guild_id=${guildId} AND id=${sessionId} AND ended_at IS NULL
		ON DUPLICATE KEY UPDATE session_id=VALUES(session_id)
	`;
	if (!result.affectedRows && (await readDiscordContext(guildId, userId)) !== sessionId)
		throw new CbpError('not-found');
}

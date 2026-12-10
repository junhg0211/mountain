import { getDB } from '$lib/server/db';

export type SeotdaCard = string;

export interface SeotdaSession {
	id: string;
	guildId: string;
	channelId: string;
	messageId: string | null;
	operatorId: string;
	participantIds: string[];
	hands: Record<string, [SeotdaCard, SeotdaCard]>;
	secondRevealed: boolean;
}

function parseJson<T>(value: unknown): T {
	if (typeof value === 'string') return JSON.parse(value) as T;
	return value as T;
}

function mapSession(row: Record<string, unknown>): SeotdaSession {
	return {
		id: String(row.id),
		guildId: String(row.guild_id),
		channelId: String(row.channel_id),
		messageId: row.message_id ? String(row.message_id) : null,
		operatorId: String(row.operator_id),
		participantIds: parseJson<string[]>(row.participant_ids),
		hands: parseJson<Record<string, [SeotdaCard, SeotdaCard]>>(row.hands),
		secondRevealed: Boolean(row.second_revealed)
	};
}

export async function createSeotdaSession(input: {
	id: string;
	guildId: string;
	channelId: string;
	operatorId: string;
	participantIds: string[];
	hands: Record<string, [SeotdaCard, SeotdaCard]>;
}): Promise<void> {
	const db = await getDB();
	await db`
		INSERT INTO seotda_sessions
			(id, guild_id, channel_id, operator_id, participant_ids, hands)
		VALUES (
			${input.id}, ${input.guildId}, ${input.channelId}, ${input.operatorId},
			${JSON.stringify(input.participantIds)}, ${JSON.stringify(input.hands)}
		)
	`;
}

export async function setSeotdaMessageId(
	guildId: string,
	sessionId: string,
	messageId: string
): Promise<void> {
	const db = await getDB();
	await db`
		UPDATE seotda_sessions SET message_id=${messageId}
		WHERE guild_id=${guildId} AND id=${sessionId}
	`;
}

export async function getSeotdaSession(
	guildId: string,
	sessionId: string
): Promise<SeotdaSession | null> {
	const db = await getDB();
	const rows = await db`
		SELECT id, guild_id, channel_id, message_id, operator_id,
			participant_ids, hands, second_revealed
		FROM seotda_sessions
		WHERE guild_id=${guildId} AND id=${sessionId}
		LIMIT 1
	`;
	return rows.length ? mapSession(rows[0] as Record<string, unknown>) : null;
}

export async function revealSeotdaSecondCard(guildId: string, sessionId: string): Promise<void> {
	const db = await getDB();
	await db`
		UPDATE seotda_sessions SET second_revealed=TRUE
		WHERE guild_id=${guildId} AND id=${sessionId} AND second_revealed=FALSE
	`;
}

import { getDB } from '$lib/server/db';

export interface GuildMemo {
	key: string;
	content: string | null;
	ownerId: string;
	attachmentName: string | null;
	attachmentType: string | null;
	attachmentData: Uint8Array | null;
}

export interface MemoAttachment {
	name: string;
	type: string | null;
	data: Uint8Array;
}

export async function saveGuildMemo(input: {
	guildId: string;
	key: string;
	content: string | null;
	ownerId: string;
	canManage: boolean;
	attachment: MemoAttachment | null;
}) {
	const db = await getDB();
	return db.begin(async (tx) => {
		const rows = await tx`
			SELECT owner_id FROM guild_memos
			WHERE guild_id=${input.guildId} AND memo_key=${input.key}
			FOR UPDATE
		`;
		if (rows.length && String(rows[0].owner_id) !== input.ownerId && !input.canManage)
			return 'forbidden' as const;

		const attachment = input.attachment;
		if (rows.length) {
			await tx`
				UPDATE guild_memos SET content=${input.content}, owner_id=${String(rows[0].owner_id)},
					attachment_name=${attachment?.name ?? null}, attachment_type=${attachment?.type ?? null},
					attachment_data=${attachment?.data ?? null}
				WHERE guild_id=${input.guildId} AND memo_key=${input.key}
			`;
			return 'updated' as const;
		}

		await tx`
			INSERT INTO guild_memos (
				guild_id, memo_key, content, owner_id, attachment_name, attachment_type, attachment_data
			) VALUES (
				${input.guildId}, ${input.key}, ${input.content}, ${input.ownerId},
				${attachment?.name ?? null}, ${attachment?.type ?? null}, ${attachment?.data ?? null}
			)
		`;
		return 'created' as const;
	});
}

export async function getGuildMemo(guildId: string, key: string): Promise<GuildMemo | null> {
	const db = await getDB();
	const rows = await db`
		SELECT memo_key, content, owner_id, attachment_name, attachment_type, attachment_data
		FROM guild_memos WHERE guild_id=${guildId} AND memo_key=${key} LIMIT 1
	`;
	const row = rows[0] as Record<string, unknown> | undefined;
	if (!row) return null;
	return {
		key: String(row.memo_key),
		content: row.content === null ? null : String(row.content),
		ownerId: String(row.owner_id),
		attachmentName: row.attachment_name === null ? null : String(row.attachment_name),
		attachmentType: row.attachment_type === null ? null : String(row.attachment_type),
		attachmentData:
			row.attachment_data === null ? null : Buffer.from(row.attachment_data as Uint8Array)
	};
}

export async function listGuildMemos(guildId: string, limit = 10) {
	const db = await getDB();
	const rows = (await db`
		SELECT memo_key FROM guild_memos
		WHERE guild_id=${guildId} ORDER BY memo_key LIMIT ${limit + 1}
	`) as Record<string, unknown>[];
	return {
		keys: rows.slice(0, limit).map((row) => String(row.memo_key)),
		hasMore: rows.length > limit
	};
}

export async function deleteGuildMemo(input: {
	guildId: string;
	key: string;
	userId: string;
	canManage: boolean;
}) {
	const db = await getDB();
	return db.begin(async (tx) => {
		const rows = await tx`
			SELECT owner_id FROM guild_memos
			WHERE guild_id=${input.guildId} AND memo_key=${input.key}
			FOR UPDATE
		`;
		if (!rows.length) return 'missing' as const;
		if (String(rows[0].owner_id) !== input.userId && !input.canManage) return 'forbidden' as const;
		await tx`DELETE FROM guild_memos WHERE guild_id=${input.guildId} AND memo_key=${input.key}`;
		return 'deleted' as const;
	});
}

export async function searchGuildMemoKeys(guildId: string, query: string) {
	const db = await getDB();
	const rows = (await db`
		SELECT memo_key FROM guild_memos
		WHERE guild_id=${guildId} AND LOCATE(${query}, memo_key) > 0
		ORDER BY (LOCATE(${query}, memo_key) = 1) DESC, memo_key
		LIMIT 25
	`) as { memo_key: string }[];
	return rows.map((row) => row.memo_key);
}

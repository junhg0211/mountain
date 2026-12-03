import { getDB } from '$lib/server/db';

export const VOICE_SCORE_SECONDS = 45;

const KOREAN_DATE_FORMAT = new Intl.DateTimeFormat('en-CA', {
	timeZone: 'Asia/Seoul',
	year: 'numeric',
	month: '2-digit',
	day: '2-digit'
});
const KOREAN_TIME_FORMAT = new Intl.DateTimeFormat('en-GB', {
	timeZone: 'Asia/Seoul',
	hour: '2-digit',
	minute: '2-digit',
	hourCycle: 'h23'
});

export function koreanActivityDate(now = new Date()) {
	return KOREAN_DATE_FORMAT.format(now);
}

export async function recordMessageActivity(guildId: string, userId: string, now = new Date()) {
	const date = koreanActivityDate(now);
	const [hour, minute] = KOREAN_TIME_FORMAT.format(now).split(':').map(Number);
	const slot = hour * 2 + Math.floor(minute / 30);
	const db = await getDB();
	await db.begin(async (tx) => {
		await tx`
			INSERT INTO member_activity_daily (guild_id, user_id, activity_date, message_count)
			VALUES (${guildId}, ${userId}, ${date}, 1)
			ON DUPLICATE KEY UPDATE message_count=message_count+1
		`;
		await tx`
			INSERT INTO guild_message_activity_half_hourly (guild_id, activity_date, half_hour_slot, message_count)
			VALUES (${guildId}, ${date}, ${slot}, 1)
			ON DUPLICATE KEY UPDATE message_count=message_count+1
		`;
	});
}

export function recentActivityDateRange(now = new Date()) {
	const endDate = koreanActivityDate(now);
	const start = new Date(`${endDate}T00:00:00Z`);
	start.setUTCDate(start.getUTCDate() - 29);
	const startDate = start.toISOString().slice(0, 10);
	return { startDate, endDate };
}

export async function getGuildMessageActivity(
	guildId: string,
	{ startDate, endDate }: ReturnType<typeof recentActivityDateRange>
) {
	const db = await getDB();
	const rows = await db`
		SELECT WEEKDAY(activity_date) AS weekday, half_hour_slot, SUM(message_count) AS message_count
		FROM guild_message_activity_half_hourly
		WHERE guild_id=${guildId} AND activity_date BETWEEN ${startDate} AND ${endDate}
		GROUP BY WEEKDAY(activity_date), half_hour_slot
	`;
	const counts = Array.from({ length: 7 }, () => Array<number>(48).fill(0));
	for (const row of rows) {
		counts[Number(row.weekday)][Number(row.half_hour_slot)] = Number(row.message_count);
	}
	return { startDate, endDate, counts };
}

export async function recordVoiceActivity(
	guildId: string,
	userId: string,
	seconds: number,
	now = new Date()
) {
	if (!Number.isSafeInteger(seconds) || seconds <= 0)
		throw new TypeError('seconds must be positive');
	const db = await getDB();
	await db`
		INSERT INTO member_activity_daily (guild_id, user_id, activity_date, voice_seconds)
		VALUES (${guildId}, ${userId}, ${koreanActivityDate(now)}, ${seconds})
		ON DUPLICATE KEY UPDATE voice_seconds=voice_seconds+VALUES(voice_seconds)
	`;
}

export async function getMemberActivityRanking(
	guildId: string,
	startDate: string,
	endDate: string
) {
	const db = await getDB();
	const rows = await db`
		SELECT activity.user_id, users.username, users.avatar_url,
			SUM(activity.message_count) AS message_count,
			SUM(activity.voice_seconds) AS voice_seconds
		FROM member_activity_daily activity
		JOIN users ON users.id=activity.user_id
		WHERE activity.guild_id=${guildId}
			AND activity.activity_date BETWEEN ${startDate} AND ${endDate}
		GROUP BY activity.user_id, users.username, users.avatar_url
		ORDER BY (SUM(activity.message_count) + FLOOR(SUM(activity.voice_seconds) / ${VOICE_SCORE_SECONDS})) DESC,
			SUM(activity.message_count) DESC, SUM(activity.voice_seconds) DESC, activity.user_id
	`;
	return rows.map((row: Record<string, unknown>, index: number) => ({
		rank: index + 1,
		userId: String(row.user_id),
		username: String(row.username),
		avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
		messageCount: Number(row.message_count),
		voiceSeconds: Number(row.voice_seconds),
		participationScore:
			Number(row.message_count) + Math.floor(Number(row.voice_seconds) / VOICE_SCORE_SECONDS)
	}));
}

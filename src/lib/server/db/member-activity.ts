import { REACTION_SCORE_POINTS, VOICE_SCORE_SECONDS } from '$lib/activity-score';
import { getDB } from '$lib/server/db';
import type { TransactionSQL } from 'bun';
import { createHash } from 'node:crypto';

const HALF_HOUR_MS = 30 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const VOICE_SCORE_MS = VOICE_SCORE_SECONDS * 1000;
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

function koreanHalfHourSlot(date: Date) {
	const [hour, minute] = KOREAN_TIME_FORMAT.format(date).split(':').map(Number);
	return hour * 2 + Math.floor(minute / 30);
}

export async function recordMessageActivity(guildId: string, userId: string, now = new Date()) {
	const date = koreanActivityDate(now);
	const slot = koreanHalfHourSlot(now);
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

async function addActivityScore(tx: TransactionSQL, guildId: string, score: number, when: Date) {
	await tx`
		INSERT INTO guild_activity_score_half_hourly (guild_id, activity_date, half_hour_slot, score)
		VALUES (${guildId}, ${koreanActivityDate(when)}, ${koreanHalfHourSlot(when)}, ${score})
		ON DUPLICATE KEY UPDATE score=score+VALUES(score)
	`;
}

export async function recordReactionActivity(
	guildId: string,
	userId: string,
	messageId: string,
	emoji: string,
	now = new Date()
) {
	const key = createHash('sha256')
		.update(JSON.stringify([userId, messageId, emoji]))
		.digest('hex');
	const db = await getDB();
	await db.begin(async (tx) => {
		const reaction = await tx`
			INSERT IGNORE INTO guild_activity_reactions (guild_id, reaction_key)
			VALUES (${guildId}, UNHEX(${key}))
		`;
		if (Number(reaction.affectedRows) === 1) {
			await tx`
				INSERT INTO member_activity_daily (guild_id, user_id, activity_date, reaction_count)
				VALUES (${guildId}, ${userId}, ${koreanActivityDate(now)}, 1)
				ON DUPLICATE KEY UPDATE reaction_count=reaction_count+1
			`;
			await addActivityScore(tx, guildId, REACTION_SCORE_POINTS, now);
		}
	});
}

export function recentActivityDateRange(now = new Date()) {
	const endDate = koreanActivityDate(now);
	const start = new Date(`${endDate}T00:00:00Z`);
	start.setUTCDate(start.getUTCDate() - 29);
	const startDate = start.toISOString().slice(0, 10);
	return { startDate, endDate };
}

export async function getGuildActivityScores(
	guildId: string,
	{ startDate, endDate }: ReturnType<typeof recentActivityDateRange>
) {
	const db = await getDB();
	const rows = await db`
		SELECT WEEKDAY(activity_date) AS weekday, half_hour_slot, SUM(score) AS total_score
		FROM (
			SELECT activity_date, half_hour_slot, message_count AS score
			FROM guild_message_activity_half_hourly
			WHERE guild_id=${guildId} AND activity_date BETWEEN ${startDate} AND ${endDate}
			UNION ALL
			SELECT activity_date, half_hour_slot, score
			FROM guild_activity_score_half_hourly
			WHERE guild_id=${guildId} AND activity_date BETWEEN ${startDate} AND ${endDate}
		) AS activity
		GROUP BY WEEKDAY(activity_date), half_hour_slot
	`;
	// Use the selected Korean calendar dates, including dates with no stored activity.
	const start = new Date(`${startDate}T00:00:00Z`);
	const end = new Date(`${endDate}T00:00:00Z`);
	const days = (end.getTime() - start.getTime()) / DAY_MS + 1;
	const firstWeekday = (start.getUTCDay() + 6) % 7;
	const fullWeeks = Math.floor(days / 7);
	const remainingDays = days % 7;
	const weekdayCounts = Array.from({ length: 7 }, (_, weekday) => {
		const offset = (weekday - firstWeekday + 7) % 7;
		return fullWeeks + Number(offset < remainingDays);
	});
	const scores = weekdayCounts.map((count) => Array<number | null>(48).fill(count ? 0 : null));
	for (const row of rows) {
		const weekday = Number(row.weekday);
		scores[weekday][Number(row.half_hour_slot)] = Number(row.total_score) / weekdayCounts[weekday];
	}
	return { startDate, endDate, scores };
}

export async function recordVoiceActivity(
	guildId: string,
	userId: string,
	seconds: number,
	endedAt = new Date()
) {
	if (!Number.isSafeInteger(seconds) || seconds <= 0)
		throw new TypeError('seconds must be positive');
	const db = await getDB();
	await db.begin(async (tx) => {
		await tx`
			INSERT INTO member_activity_daily (guild_id, user_id, activity_date, voice_seconds)
			VALUES (${guildId}, ${userId}, ${koreanActivityDate(endedAt)}, ${seconds})
			ON DUPLICATE KEY UPDATE voice_seconds=voice_seconds+VALUES(voice_seconds)
		`;
		await tx`
			INSERT INTO member_voice_score_progress (guild_id, user_id, tracked_seconds)
			VALUES (${guildId}, ${userId}, ${seconds})
			ON DUPLICATE KEY UPDATE tracked_seconds=tracked_seconds+VALUES(tracked_seconds)
		`;
		const [progress] = await tx`
			SELECT MOD(tracked_seconds - ${seconds}, ${VOICE_SCORE_SECONDS}) AS prior_remainder
			FROM member_voice_score_progress
			WHERE guild_id=${guildId} AND user_id=${userId} FOR UPDATE
		`;
		const priorRemainder = Number(progress.prior_remainder);
		let remainingPoints = Math.floor((priorRemainder + seconds) / VOICE_SCORE_SECONDS);
		let pointAt = endedAt.getTime() - (seconds + priorRemainder) * 1000 + VOICE_SCORE_MS;
		while (remainingPoints > 0) {
			// Seoul and UTC have the same half-hour boundaries for Discord-era activity.
			const nextSlot = (Math.floor(pointAt / HALF_HOUR_MS) + 1) * HALF_HOUR_MS;
			const slotPoints = Math.min(
				remainingPoints,
				Math.ceil((nextSlot - pointAt) / VOICE_SCORE_MS)
			);
			await addActivityScore(tx, guildId, slotPoints, new Date(pointAt));
			remainingPoints -= slotPoints;
			pointAt += slotPoints * VOICE_SCORE_MS;
		}
	});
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
			SUM(activity.reaction_count) AS reaction_count,
			SUM(activity.voice_seconds) AS voice_seconds
		FROM member_activity_daily activity
		JOIN users ON users.id=activity.user_id
		WHERE activity.guild_id=${guildId}
			AND activity.activity_date BETWEEN ${startDate} AND ${endDate}
		GROUP BY activity.user_id, users.username, users.avatar_url
		ORDER BY (SUM(activity.message_count) + FLOOR(SUM(activity.voice_seconds) / ${VOICE_SCORE_SECONDS})) DESC,
			SUM(activity.message_count) DESC, SUM(activity.voice_seconds) DESC, activity.user_id
	`;
	return (rows as Record<string, unknown>[]).map((row, index) => ({
		rank: index + 1,
		userId: String(row.user_id),
		username: String(row.username),
		avatarUrl: row.avatar_url ? String(row.avatar_url) : null,
		messageCount: Number(row.message_count),
		reactionCount: Number(row.reaction_count),
		voiceSeconds: Number(row.voice_seconds),
		participationScore:
			Number(row.message_count) + Math.floor(Number(row.voice_seconds) / VOICE_SCORE_SECONDS)
	}));
}

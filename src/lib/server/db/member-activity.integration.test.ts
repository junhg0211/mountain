import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { closeDB, getDB } from '$lib/server/db';
import {
	getGuildActivityScores,
	getMemberActivityRanking,
	recentActivityDateRange,
	recordMessageActivity,
	recordReactionActivity,
	recordVoiceActivity
} from './member-activity';

const integration = process.env.RUN_MESSAGE_ACTIVITY_DB_TESTS === '1' ? test : test.skip;

integration(
	'averages Korean weekday and half-hour scores including days without activity',
	async () => {
		if (!process.env.DB_NAME?.startsWith('mountain_message_activity_test')) {
			throw new Error('Use a DB_NAME beginning with mountain_message_activity_test.');
		}
		const db = await getDB();
		const guildId = randomUUID();
		const otherGuildId = randomUUID();
		const userId = randomUUID();
		const record = (timestamp: string, guild = guildId) =>
			recordMessageActivity(guild, userId, new Date(timestamp));
		const now = new Date('2026-05-11T01:00:00Z');

		try {
			await db`INSERT INTO users (id, username) VALUES (${userId}, 'Activity fixture')`;
			await db`
			INSERT INTO member_activity_daily (guild_id, user_id, activity_date, message_count)
			VALUES (${guildId}, ${userId}, '2026-04-13', 4)
		`;
			await Promise.all([
				record('2026-04-11T14:59:59Z'), // Before the reporting period in Seoul.
				record('2026-05-03T14:59:59Z'), // Sunday at 23:59.
				record('2026-05-03T15:00:00Z'), // Monday at 00:00.
				record('2026-05-03T15:29:59Z'), // Same daily bucket.
				record('2026-05-03T15:30:00Z'), // Monday at 00:30.
				record('2026-05-06T15:00:00Z'), // Thursday at 00:00.
				record('2026-05-10T15:00:00Z'), // Next Monday at 00:00.
				record('2026-05-03T15:00:00Z', otherGuildId)
			]);

			const range = recentActivityDateRange(now);
			const { startDate, endDate, scores } = await getGuildActivityScores(guildId, range);
			expect([startDate, endDate]).toEqual(['2026-04-12', '2026-05-11']);
			expect(scores.map((day) => day.length)).toEqual(Array(7).fill(48));
			expect(scores[0].slice(0, 3)).toEqual([0.6, 0.2, 0]);
			expect(scores[3][0]).toBe(0.25);
			expect(scores[6][47]).toBe(0.2);
			expect((await getGuildActivityScores(otherGuildId, range)).scores[0][0]).toBe(0.2);
			const singleDay = await getGuildActivityScores(guildId, {
				startDate: '2026-05-04',
				endDate: '2026-05-04'
			});
			expect(singleDay.scores[0].slice(0, 3)).toEqual([2, 1, 0]);
			expect(singleDay.scores[6]).toEqual(Array(48).fill(null));
			const ranking = await getMemberActivityRanking(guildId, startDate, endDate);
			expect(ranking[0].messageCount).toBe(10);
			expect(ranking[0].reactionCount).toBe(0);
		} finally {
			await db`DELETE FROM guild_message_activity_half_hourly WHERE guild_id IN (${guildId}, ${otherGuildId})`;
			await db`DELETE FROM users WHERE id=${userId}`;
			await closeDB();
		}
	}
);

integration('scores each member’s voice milestones and each distinct reaction', async () => {
	if (!process.env.DB_NAME?.startsWith('mountain_message_activity_test')) {
		throw new Error('Use a DB_NAME beginning with mountain_message_activity_test.');
	}
	const db = await getDB();
	const guildId = randomUUID();
	const otherGuildId = randomUUID();
	const first = randomUUID();
	const second = randomUUID();
	const reactionOnly = randomUUID();
	const range = { startDate: '2026-05-03', endDate: '2026-05-04' };
	const voice = (userId: string, seconds: number, end: string) =>
		recordVoiceActivity(guildId, userId, seconds, new Date(end));
	const react = (userId: string, emoji: string, time: string, guild = guildId) =>
		recordReactionActivity(guild, userId, 'fixture-message', emoji, new Date(time));

	try {
		await db`
			INSERT INTO users (id, username)
			VALUES (${first}, 'First'), (${second}, 'Second'), (${reactionOnly}, 'Reaction only')
		`;
		await voice(first, 30, '2026-05-03T14:59:30Z');
		await voice(second, 15, '2026-05-03T14:59:30Z');
		expect((await getGuildActivityScores(guildId, range)).scores[6][47]).toBe(0);
		await voice(first, 15, '2026-05-03T14:59:45Z');
		await voice(second, 30, '2026-05-03T15:00:00Z'); // Point at Seoul midnight.
		await voice(second, 90, '2026-05-03T15:30:10Z'); // One point before and one after 00:30.
		await recordMessageActivity(guildId, first, new Date('2026-05-03T15:30:30Z'));
		await Promise.all([
			react(first, '👍', '2026-05-03T15:30:40Z'),
			react(first, '👍', '2026-05-03T15:30:40Z'),
			react(first, '😀', '2026-05-03T15:30:40Z'),
			react(second, '👍', '2026-05-03T15:30:40Z'),
			react(first, '👍', '2026-05-03T15:30:40Z', otherGuildId)
		]);
		await react(first, '👍', '2026-05-03T16:00:00Z'); // Re-adding does not award more points.
		await react(reactionOnly, '👍', '2026-05-03T16:40:00Z');
		await react(reactionOnly, '😀', '2026-05-04T15:00:00Z'); // Tuesday in Seoul, outside the range.

		const { scores } = await getGuildActivityScores(guildId, range);
		expect(scores[6][47]).toBe(1);
		expect(scores[0].slice(0, 3)).toEqual([2, 17, 0]);
		expect((await getGuildActivityScores(otherGuildId, range)).scores[0][1]).toBe(5);
		const ranking = await getMemberActivityRanking(guildId, range.startDate, range.endDate);
		expect(ranking[0].participationScore).toBe(3);
		expect(ranking[1].participationScore).toBe(2);
		expect(ranking.map((member) => [member.userId, member.reactionCount])).toEqual([
			[second, 1],
			[first, 2],
			[reactionOnly, 1]
		]);
		expect(ranking[2].participationScore).toBe(0);
		expect(
			(await getMemberActivityRanking(otherGuildId, range.startDate, range.endDate))[0]
				.reactionCount
		).toBe(1);
	} finally {
		await db`DELETE FROM guild_activity_reactions WHERE guild_id IN (${guildId}, ${otherGuildId})`;
		await db`DELETE FROM guild_activity_score_half_hourly WHERE guild_id IN (${guildId}, ${otherGuildId})`;
		await db`DELETE FROM guild_message_activity_half_hourly WHERE guild_id=${guildId}`;
		await db`DELETE FROM users WHERE id IN (${first}, ${second}, ${reactionOnly})`;
		await closeDB();
	}
});

import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { closeDB, getDB } from '$lib/server/db';
import {
	getGuildMessageActivity,
	getMemberActivityRanking,
	recentActivityDateRange,
	recordMessageActivity
} from './member-activity';

const integration = process.env.RUN_MESSAGE_ACTIVITY_DB_TESTS === '1' ? test : test.skip;

integration(
	'combines Korean weekday and half-hour slots without mixing dates or guilds',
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
				record('2026-05-10T15:00:00Z'), // Next Monday at 00:00.
				record('2026-05-03T15:00:00Z', otherGuildId)
			]);

			const range = recentActivityDateRange(now);
			const { startDate, endDate, counts } = await getGuildMessageActivity(guildId, range);
			expect([startDate, endDate]).toEqual(['2026-04-12', '2026-05-11']);
			expect(counts.map((day) => day.length)).toEqual(Array(7).fill(48));
			expect(counts[0].slice(0, 3)).toEqual([3, 1, 0]);
			expect(counts[6][47]).toBe(1);
			expect(counts.flat().reduce((sum, count) => sum + count, 0)).toBe(5);
			expect((await getGuildMessageActivity(otherGuildId, range)).counts[0][0]).toBe(1);
			const singleDay = await getGuildMessageActivity(guildId, {
				startDate: '2026-05-04',
				endDate: '2026-05-04'
			});
			expect(singleDay.counts[0].slice(0, 2)).toEqual([2, 1]);
			expect(singleDay.counts.flat().reduce((sum, count) => sum + count, 0)).toBe(3);
			const ranking = await getMemberActivityRanking(guildId, startDate, endDate);
			expect(ranking[0].messageCount).toBe(9);
		} finally {
			await db`DELETE FROM guild_message_activity_half_hourly WHERE guild_id IN (${guildId}, ${otherGuildId})`;
			await db`DELETE FROM users WHERE id=${userId}`;
			await closeDB();
		}
	}
);

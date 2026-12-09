import { afterEach, expect, setSystemTime, spyOn, test } from 'bun:test';
import { DiscordGuildUnavailableError, lookupGuildResource } from './guild-lookups';

const testTime = new Date('2026-01-01T00:00:00Z').getTime();

afterEach(() => setSystemTime());

test('parallel member requests share a lookup and mutations recheck cached membership', async () => {
	setSystemTime(testTime);
	const lookup = () =>
		lookupGuildResource<{ id: string }>(
			'https://discord.invalid/dedup-member',
			'Bot fixture',
			'members:dedup',
			true
		);
	const fetchMock = spyOn(globalThis, 'fetch').mockResolvedValueOnce(
		Response.json({ id: 'member' })
	);
	try {
		expect(await Promise.all([lookup(), lookup(), lookup()])).toEqual([
			{ id: 'member' },
			{ id: 'member' },
			{ id: 'member' }
		]);
		expect(await lookup()).toEqual({ id: 'member' });
		expect(fetchMock).toHaveBeenCalledTimes(1);

		fetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }));
		expect(
			await lookupGuildResource(
				'https://discord.invalid/dedup-member',
				'Bot fixture',
				'members:dedup',
				false
			)
		).toBeNull();
		expect(await lookup()).toBeNull();
		expect(fetchMock).toHaveBeenCalledTimes(2);
	} finally {
		fetchMock.mockRestore();
	}
});

test('Discord 429 pauses the guild route and only allows a still-valid read snapshot', async () => {
	setSystemTime(testTime);
	const lookup = (userId: string, allowCached = false) =>
		lookupGuildResource<{ id: string }>(
			`https://discord.invalid/scoped/${userId}`,
			'Bot fixture',
			'members:scoped',
			allowCached
		);
	const fetchMock = spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ id: 'a' }));
	try {
		await lookup('a');
		fetchMock.mockResolvedValueOnce(
			Response.json(
				{ retry_after: 35.25 },
				{
					status: 429,
					headers: { 'Retry-After': '36' }
				}
			)
		);
		const [first, queued, warmRead] = await Promise.allSettled([
			lookup('a'),
			lookup('b'),
			lookup('a', true)
		]);
		expect(warmRead).toEqual({ status: 'fulfilled', value: { id: 'a' } });
		for (const result of [first, queued]) {
			expect(result.status).toBe('rejected');
			if (result.status !== 'rejected') throw new Error('Expected rate limit');
			expect(result.reason).toBeInstanceOf(DiscordGuildUnavailableError);
			expect(result.reason.retryAfter).toBe(36);
		}
		expect(await lookup('a', true)).toEqual({ id: 'a' });
		expect(fetchMock).toHaveBeenCalledTimes(2);

		setSystemTime(testTime + 31_000);
		await expect(lookup('a', true)).rejects.toBeInstanceOf(DiscordGuildUnavailableError);
		expect(fetchMock).toHaveBeenCalledTimes(2);

		setSystemTime(testTime + 36_000);
		fetchMock.mockResolvedValueOnce(Response.json({ id: 'b' }));
		expect(await lookup('b', true)).toEqual({ id: 'b' });
		expect(fetchMock).toHaveBeenCalledTimes(3);
	} finally {
		fetchMock.mockRestore();
	}
});

test('exhausted routes pause before another fetch and global 429 applies across guilds', async () => {
	setSystemTime(testTime);
	const lookup = (bucket: string, path: string) =>
		lookupGuildResource(`https://discord.invalid/${path}`, 'Bot fixture', bucket, false);
	const fetchMock = spyOn(globalThis, 'fetch').mockResolvedValueOnce(
		Response.json(
			{ id: 'first' },
			{ headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset-after': '1.25' } }
		)
	);
	try {
		await lookup('members:one', 'first');
		await expect(lookup('members:one', 'second')).rejects.toBeInstanceOf(
			DiscordGuildUnavailableError
		);
		expect(fetchMock).toHaveBeenCalledTimes(1);

		fetchMock.mockResolvedValueOnce(
			Response.json({ global: true, retry_after: 2.5 }, { status: 429 })
		);
		await expect(lookup('members:two', 'third')).rejects.toBeInstanceOf(
			DiscordGuildUnavailableError
		);
		await expect(lookup('guild:three', 'fourth')).rejects.toBeInstanceOf(
			DiscordGuildUnavailableError
		);
		expect(fetchMock).toHaveBeenCalledTimes(2);

		setSystemTime(testTime + 2_500);
		fetchMock.mockResolvedValueOnce(Response.json({ id: 'fourth' }));
		expect(await lookup('guild:three', 'fourth')).toEqual({ id: 'fourth' });
		expect(fetchMock).toHaveBeenCalledTimes(3);
	} finally {
		// Leave the shared global cooldown in the past for subsequent files.
		setSystemTime();
		fetchMock.mockRestore();
	}
});

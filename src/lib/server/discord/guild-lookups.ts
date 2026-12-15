const READ_CACHE_MS = 30_000;
const DEFAULT_RETRY_MS = 5_000;

export class DiscordGuildUnavailableError extends Error {
	readonly code = 'DISCORD_GUILD_UNAVAILABLE';

	constructor(public readonly retryAt: number) {
		super('Discord guild lookup temporarily unavailable.');
	}

	get retryAfter() {
		return Math.max(1, Math.ceil((this.retryAt - Date.now()) / 1000));
	}
}

export function isDiscordGuildUnavailable(error: unknown): error is DiscordGuildUnavailableError {
	return error instanceof Error && 'code' in error && error.code === 'DISCORD_GUILD_UNAVAILABLE';
}

interface LookupState {
	cache: Map<string, { value: unknown; checkedAt: number }>;
	inFlight: Map<string, Promise<unknown>>;
	queue: Map<string, Promise<unknown>>;
	cooldowns: Map<string, number>;
	globalCooldown: number;
}

// The standalone socket/bot server and SvelteKit build can load separate module copies.
const runtime = globalThis as typeof globalThis & { __mountainDiscordGuildLookups?: LookupState };
const state = (runtime.__mountainDiscordGuildLookups ??= {
	cache: new Map(),
	inFlight: new Map(),
	queue: new Map(),
	cooldowns: new Map(),
	globalCooldown: 0
});

function positiveSeconds(value: unknown) {
	if (typeof value !== 'string' && typeof value !== 'number') return 0;
	const seconds = Number(value);
	return Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
}

function coolDown(bucket: string, milliseconds: number, global = false) {
	const until = Date.now() + milliseconds;
	if (global) state.globalCooldown = Math.max(state.globalCooldown, until);
	else state.cooldowns.set(bucket, Math.max(state.cooldowns.get(bucket) ?? 0, until));
	return Math.max(state.globalCooldown, state.cooldowns.get(bucket) ?? 0);
}

function checkCooldown(bucket: string) {
	const local = state.cooldowns.get(bucket) ?? 0;
	const until = Math.max(state.globalCooldown, local);
	if (until > Date.now()) throw new DiscordGuildUnavailableError(until);
	if (local) state.cooldowns.delete(bucket);
}

async function fetchGuildResource(url: string, authorization: string, bucket: string) {
	checkCooldown(bucket);
	let response: Response;
	try {
		response = await fetch(url, {
			headers: { Authorization: authorization },
			signal: AbortSignal.timeout(5_000)
		});
	} catch {
		throw new DiscordGuildUnavailableError(coolDown(bucket, DEFAULT_RETRY_MS));
	}

	const resetAfter = positiveSeconds(response.headers.get('x-ratelimit-reset-after'));
	if (resetAfter && response.headers.get('x-ratelimit-remaining') === '0')
		coolDown(bucket, resetAfter * 1000);

	if (response.status === 429) {
		const body: { retry_after?: number; global?: boolean } = await response
			.json()
			.catch(() => ({}));
		const seconds = Math.max(
			positiveSeconds(response.headers.get('retry-after')),
			positiveSeconds(body.retry_after)
		);
		const global =
			body.global === true ||
			response.headers.get('x-ratelimit-global') === 'true' ||
			response.headers.get('x-ratelimit-scope') === 'global';
		throw new DiscordGuildUnavailableError(
			coolDown(bucket, seconds ? seconds * 1000 : DEFAULT_RETRY_MS, global)
		);
	}

	if (response.status === 404) return null;
	if (!response.ok) {
		const unauthorized = response.status === 401;
		const delay = unauthorized || response.status === 403 ? 30_000 : DEFAULT_RETRY_MS;
		throw new DiscordGuildUnavailableError(coolDown(bucket, delay, unauthorized));
	}
	try {
		return await response.json();
	} catch {
		throw new DiscordGuildUnavailableError(coolDown(bucket, DEFAULT_RETRY_MS));
	}
}

export function cachedGuildResource<T>(url: string, maxAgeMs = READ_CACHE_MS): T | undefined {
	const entry = state.cache.get(url);
	if (entry && Date.now() - entry.checkedAt < maxAgeMs) return entry.value as T;
}

export async function lookupGuildResource<T>(
	url: string,
	authorization: string,
	bucket: string,
	allowCached: boolean,
	maxAgeMs = READ_CACHE_MS
): Promise<T | null> {
	// If an authoritative refresh is in progress, let its result supersede any snapshot.
	const current = state.inFlight.get(url);
	if (current) {
		try {
			return (await current) as T | null;
		} catch (error) {
			const cached = allowCached ? cachedGuildResource<T | null>(url, maxAgeMs) : undefined;
			if (cached !== undefined && isDiscordGuildUnavailable(error)) return cached;
			throw error;
		}
	}
	const cached = allowCached ? cachedGuildResource<T | null>(url, maxAgeMs) : undefined;
	if (cached !== undefined) return cached;
	checkCooldown(bucket);

	// Requests for different members of the same guild share its membership route limit.
	const previous = state.queue.get(bucket);
	const pending = (async () => {
		if (previous) await previous.catch(() => undefined);
		const value = await fetchGuildResource(url, authorization, bucket);
		if (state.cache.size >= 5_000 && !state.cache.has(url))
			state.cache.delete(state.cache.keys().next().value!);
		state.cache.set(url, { value, checkedAt: Date.now() });
		return value as T | null;
	})();
	state.queue.set(bucket, pending);
	state.inFlight.set(url, pending);
	try {
		return await pending;
	} finally {
		state.inFlight.delete(url);
		if (state.queue.get(bucket) === pending) state.queue.delete(bucket);
	}
}

import { error, redirect, type Cookies, type RequestEvent } from '@sveltejs/kit';
import { getSessionUser } from '../auth';
import { getDB } from '../db';
import { isDiscordGuildUnavailable } from '../discord/guild-lookups';
import { selectGuildContext } from '../guild-context';
import { verifiedActor } from './interface';
import { CbpError } from './storage';

type VerificationOptions = { allowCached?: boolean; management?: boolean };

export async function webActor(cookies: Cookies, guildId: string, options?: VerificationOptions) {
	const user = await getSessionUser(cookies);
	if (!user) redirect(303, '/login');
	const db = await getDB();
	const rows = await db`SELECT 1 FROM user_guilds WHERE guild_id=${guildId} AND user_id=${user.id}`;
	if (!rows.length) error(403, '서버 접근 권한이 없습니다.');
	return verifiedWebActor(guildId, user.id, options);
}

// Page loads already verified the local membership through selectWebGuild.
export async function verifiedWebActor(
	guildId: string,
	userId: string,
	{ allowCached = false, management = false }: VerificationOptions = {}
) {
	try {
		return await verifiedActor(guildId, userId, { allowCached, management });
	} catch (cause) {
		if (cause instanceof CbpError && cause.code === 'membership')
			error(403, '서버 접근 권한이 없습니다.');
		throw cause;
	}
}

export function bettingUnavailable(cause: unknown, setHeaders: RequestEvent['setHeaders']) {
	if (!isDiscordGuildUnavailable(cause)) return null;
	setHeaders({ 'retry-after': String(cause.retryAfter), 'cache-control': 'private, no-store' });
	return 'Discord 서버 멤버십을 확인하는 중입니다. 잠시 후 다시 시도해 주세요.';
}

export async function selectWebGuild(cookies: Cookies, requested: string | null) {
	const user = await getSessionUser(cookies);
	if (!user) redirect(303, '/login');
	const db = await getDB();
	const rows = await db`
		SELECT guild_id, guild_name FROM user_guilds WHERE user_id=${user.id} ORDER BY guild_name
	`;
	const guilds = rows.map((row: { guild_id: string; guild_name: string }) => ({
		id: String(row.guild_id),
		name: row.guild_name
	}));
	return { guilds, userId: user.id, guildId: selectGuildContext(cookies, requested, guilds) };
}

export function formText(form: FormData, key: string) {
	const value = form.get(key);
	return typeof value === 'string' ? value : '';
}

export function formInteger(form: FormData, key: string) {
	const text = formText(form, key);
	return /^\d{1,10}$/.test(text) ? Number(text) : NaN;
}

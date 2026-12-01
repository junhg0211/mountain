import { getSessionUser } from '$lib/server/auth';
import { getDB } from '$lib/server/db';
import { getGuildMember } from '$lib/server/discord/users';
import { DhError, generatePair, limitDh, sharedKey } from '$lib/server/tokucrypt/dh';
import { TokucryptError, transform } from '$lib/server/tokucrypt';
import { selectGuildContext } from '$lib/server/guild-context';
import { fail, redirect } from '@sveltejs/kit';
import type { Cookies } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';

type Membership = { id: string };

async function requireGuildMembership(
	cookies: Cookies,
	guildId: string
): Promise<Membership | null> {
	if (!/^[1-9]\d{0,19}$/.test(guildId)) return null;
	const user = await getSessionUser(cookies);
	if (!user) return null;
	const db = await getDB();
	const rows = await db`
		SELECT 1 FROM user_guilds
		WHERE user_id = ${user.id} AND guild_id = ${guildId} LIMIT 1
	`;
	if (!rows.length) return null;
	const member = await getGuildMember(guildId, user.id);
	return member && !member.user.bot ? user : null;
}

function cryptoError(error: unknown) {
	if (!(error instanceof TokucryptError))
		return '암호화 요청을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.';
	const messages: Record<TokucryptError['code'], string> = {
		auth: '암호문 또는 비밀번호가 올바르지 않거나, 다른 서버에서 생성된 암호문입니다.',
		format: '암호문 형식이 올바르지 않습니다.',
		version: '지원하지 않는 암호문 버전입니다.',
		config: '서버 암호화 설정 오류입니다. 관리자에게 문의하세요.',
		limit: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.',
		input: '내용과 비밀번호를 입력하고 길이 제한을 확인해 주세요.'
	};
	return messages[error.code];
}

function dhError(error: unknown) {
	if (!(error instanceof DhError))
		return '키 생성 요청을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.';
	const messages: Record<DhError['code'], string> = {
		public: '상대방의 공개키가 유효하지 않습니다.',
		format: '입력한 키의 형식을 확인해 주세요.',
		limit: '요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.'
	};
	return messages[error.code];
}

async function requestTransform(cookies: Cookies, form: FormData) {
	const mode = String(form.get('mode') || '');
	if (mode !== 'encrypt' && mode !== 'decrypt')
		return fail(400, { message: '암호화 또는 복호화 작업을 선택해 주세요.' });
	const guildId = String(form.get('guildId') || '');
	const membership = await requireGuildMembership(cookies, guildId);
	if (!membership)
		return fail(403, { message: '현재 Discord 서버에 참여 중인 사용자만 사용할 수 있습니다.' });
	try {
		const value = await transform(
			mode,
			guildId,
			membership.id,
			String(form.get('text') || ''),
			String(form.get('password') || '')
		);
		return {
			success: true,
			operation: mode,
			message: mode === 'encrypt' ? '암호문을 생성했습니다.' : '원문을 복원했습니다.',
			value
		};
	} catch (error) {
		return fail(400, { operation: mode, message: cryptoError(error) });
	}
}

export const load: PageServerLoad = async ({ cookies, url }) => {
	const user = await getSessionUser(cookies);
	if (!user) redirect(303, '/login');
	const db = await getDB();
	const rows = await db`
		SELECT guild_id, guild_name FROM user_guilds
		WHERE user_id = ${user.id} ORDER BY guild_name
	`;
	const guilds = rows.map((row: Record<string, unknown>) => ({
		id: String(row.guild_id),
		name: String(row.guild_name)
	}));
	return {
		user,
		guilds,
		selectedGuildId: selectGuildContext(cookies, url.searchParams.get('guild'), guilds)
	};
};

export const actions: Actions = {
	transform: async ({ cookies, request }) => requestTransform(cookies, await request.formData()),
	keypair: async ({ cookies, request }) => {
		const form = await request.formData();
		const guildId = String(form.get('guildId') || '');
		const membership = await requireGuildMembership(cookies, guildId);
		if (!membership)
			return fail(403, { message: '현재 Discord 서버에 참여 중인 사용자만 사용할 수 있습니다.' });
		try {
			limitDh(membership.id);
			return {
				success: true,
				operation: 'keypair',
				message: 'X25519 키쌍을 생성했습니다.',
				...generatePair()
			};
		} catch (error) {
			return fail(400, { operation: 'keypair', message: dhError(error) });
		}
	},
	shared: async ({ cookies, request }) => {
		const form = await request.formData();
		const guildId = String(form.get('guildId') || '');
		const membership = await requireGuildMembership(cookies, guildId);
		if (!membership)
			return fail(403, { message: '현재 Discord 서버에 참여 중인 사용자만 사용할 수 있습니다.' });
		try {
			limitDh(membership.id);
			const result = sharedKey(
				guildId,
				String(form.get('privateKey') || ''),
				String(form.get('publicKey') || '')
			);
			return {
				success: true,
				operation: 'shared',
				message: '공유 암호키를 생성했습니다.',
				sharedKey: result.key
			};
		} catch (error) {
			return fail(400, { operation: 'shared', message: dhError(error) });
		}
	}
};

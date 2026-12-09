import { error, fail, redirect } from '@sveltejs/kit';
import { applyMutation, startInput } from '$lib/server/betting/interface';
import { errorMessage } from '$lib/server/betting/messages';
import { ACTIONS, type BettingAction } from '$lib/server/betting/protocol';
import type { Actor, Mutation } from '$lib/server/betting/service';
import { CbpError } from '$lib/server/betting/storage';
import { sessionView } from '$lib/server/betting/view';
import { formInteger, formText, selectWebGuild, webActor } from '$lib/server/betting/web';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ cookies, params, url, depends }) => {
	depends('cbp:live');
	const { guildId } = await selectWebGuild(cookies, url.searchParams.get('guild'));
	if (!guildId) redirect(303, '/bets');
	const actor = await webActor(cookies, guildId);
	try {
		const view = await sessionView({ guildId, sessionId: params.poolId }, actor.userId);
		return { guildId, view, canManage: actor.canManage, requestId: crypto.randomUUID() };
	} catch (cause) {
		if (cause instanceof CbpError && cause.code === 'not-found')
			error(404, '게임을 찾을 수 없습니다.');
		if (cause instanceof CbpError && cause.code === 'maintenance')
			redirect(303, `/bets?guild=${guildId}`);
		throw cause;
	}
};

export const actions: Actions = {
	move: async ({ cookies, params, request }) => {
		const form = await request.formData();
		const actor = await webActor(cookies, formText(form, 'guildId'));
		try {
			const mutation = await readMutation(form, actor, params.poolId);
			await applyMutation(actor, params.poolId, formText(form, 'requestId'), mutation);
			return { ok: true };
		} catch (error) {
			const message = errorMessage(error, 'ko');
			if (message)
				return fail(error instanceof CbpError && error.code === 'stale' ? 409 : 400, { message });
			throw error;
		}
	}
};

async function readMutation(form: FormData, actor: Actor, sessionId: string): Promise<Mutation> {
	const operation = formText(form, 'operation');
	const version = formInteger(form, 'version');
	const turn = formText(form, 'turn');
	const entryId = formText(form, 'entryId');
	switch (operation) {
		case 'join':
		case 'leave':
			return { operation, sequence: formInteger(form, 'sequence') };
		case 'start':
			return startInput(actor, sessionId, version);
		case 'act': {
			const action = formText(form, 'action') as BettingAction;
			if (!ACTIONS.includes(action)) throw new CbpError('invalid');
			return { operation, turn, action };
		}
		case 'result':
			return {
				operation,
				turn,
				winners: form.getAll('winner').filter((id): id is string => typeof id === 'string')
			};
		case 'settle':
		case 'cancel':
			return { operation, turn };
		case 'queue-add':
		case 'queue-edit':
			return {
				operation,
				version,
				entryId,
				base: formText(form, 'base'),
				multiplier: formText(form, 'multiplier'),
				maxCounter: formInteger(form, 'maxCounter')
			};
		case 'queue-move':
			return { operation, version, entryId, position: formInteger(form, 'position') };
		case 'queue-delete':
			return { operation, version, entryId };
		default:
			throw new CbpError('invalid');
	}
}

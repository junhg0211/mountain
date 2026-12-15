import { error, fail, redirect } from '@sveltejs/kit';
import { webActor } from '$lib/server/betting/web';
import { dealerAction, dealerView, DealerError } from '$lib/server/betting/dealer';
import { publishBettingUpdate } from '$lib/server/realtime';
import { errorMessage } from '$lib/server/betting/messages';
import type { Actions, PageServerLoad } from './$types';
export const load: PageServerLoad = async ({ cookies, url, params, depends }) => {
	depends('cbp:live');
	const actor = await webActor(cookies, url.searchParams.get('guild') ?? '', {
		allowCached: true,
		management: true
	});
	const editing = params.id === 'new';
	const id = editing ? url.searchParams.get('copy') : params.id;
	const table = id ? await dealerView(actor, id) : null;
	if (id && !table) error(404);
	return { ...actor, editing, table, id: params.id, now: Date.now() };
};
export const actions: Actions = {
	default: async ({ cookies, url, params, request }) => {
		const actor = await webActor(cookies, url.searchParams.get('guild') ?? '', {
			management: true
		});
		let id: string;
		try {
			id = await dealerAction(actor, params.id, await request.formData());
		} catch (e) {
			const message = e instanceof DealerError ? e.message : errorMessage(e, 'ko');
			if (message) return fail(400, { message });
			throw e;
		}
		publishBettingUpdate(actor.guildId, id);
		if (params.id === 'new') redirect(303, '/bets/dealer/' + id + '?guild=' + actor.guildId);
		return { message: '' };
	}
};

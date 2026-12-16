import { error, fail, redirect } from '@sveltejs/kit';
import { webActor } from '$lib/server/betting/web';
import { mutateDealer, dealerView, DealerError } from '$lib/server/betting/dealer';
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
		let mutation: Awaited<ReturnType<typeof mutateDealer>>;
		try {
			mutation = await mutateDealer(actor, params.id, await request.formData());
		} catch (e) {
			const message = e instanceof DealerError ? e.message : errorMessage(e, 'ko');
			if (message) return fail(400, { message });
			throw e;
		}
		const { id, slotUpdate, audience, repeated } = mutation;
		if (!repeated) publishBettingUpdate(actor.guildId, id, slotUpdate, audience);
		if (params.id === 'new') redirect(303, '/bets/dealer/' + id + '?guild=' + actor.guildId);
		return { message: '', slotUpdate };
	}
};

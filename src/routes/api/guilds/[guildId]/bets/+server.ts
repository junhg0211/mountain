import { json, error } from '@sveltejs/kit';
import { bettingUnavailable, webActor } from '$lib/server/betting/web';
import { listSessions, sessionView } from '$lib/server/betting/view';
import { CbpError } from '$lib/server/betting/storage';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ cookies, params, url, setHeaders }) => {
	try {
		const { guildId, userId } = await webActor(cookies, params.guildId, { allowCached: true });
		const sessionId = url.searchParams.get('pool');
		return json(
			sessionId
				? await sessionView({ guildId, sessionId }, userId)
				: { sessions: await listSessions(guildId) },
			{ headers: { 'cache-control': 'private, no-store' } }
		);
	} catch (cause) {
		const message = bettingUnavailable(cause, setHeaders);
		if (message) error(503, message);
		if (cause instanceof CbpError && cause.code === 'not-found') error(404, 'Game not found.');
		if (cause instanceof CbpError && cause.code === 'maintenance')
			error(503, 'Legacy betting migration pending.');
		throw cause;
	}
};

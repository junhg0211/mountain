import { dealerList } from '$lib/server/betting/dealer';
import { getCurrencyUnit } from '$lib/server/db/guild-settings';
import { isDiscordGuildUnavailable } from '$lib/server/discord/guild-lookups';
import { transferFluer } from '$lib/server/economy/fluer/transfer';
import { verifiedRecipient } from '$lib/server/betting/interface';
import { error, fail, redirect } from '@sveltejs/kit';
import { createSession } from '$lib/server/betting/service';
import { listSessions, listPastSessions, fluerOverview } from '$lib/server/betting/view';
import { CbpError } from '$lib/server/betting/storage';
import { errorMessage } from '$lib/server/betting/messages';
import {
	bettingUnavailable,
	formText,
	selectWebGuild,
	verifiedWebActor,
	webActor
} from '$lib/server/betting/web';
import { confirmFluerPurchase, createFluerQuote } from '$lib/server/economy/fluer/purchase';
import { publishBettingUpdate } from '$lib/server/realtime';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ cookies, url, depends, setHeaders }) => {
	depends('cbp:live');
	const { guildId, guilds, userId } = await selectWebGuild(cookies, url.searchParams.get('guild'));
	if (!guildId)
		return {
			guildId,
			guilds,
			sessions: [],
			pastSessions: null,
			personal: null,
			maintenance: false,
			requestId: ''
		};
	const actor = await verifiedWebActor(guildId, userId, { allowCached: true }).catch((cause) => {
		const message = bettingUnavailable(cause, setHeaders);
		if (message) error(503, message);
		throw cause;
	});
	const personal = await fluerOverview(guildId, actor.userId);
	const requestedPage = Number(url.searchParams.get('past'));
	const pastPage =
		Number.isSafeInteger(requestedPage) && requestedPage > 0 && requestedPage <= 1_000_000
			? requestedPage
			: 1;
	try {
		const [sessions, pastSessions] = await Promise.all([
			listSessions(guildId),
			listPastSessions(guildId, pastPage)
		]);
		return {
			guildId,
			guilds,
			sessions,
			dealers: await dealerList(guildId),
			pastSessions,
			personal,
			maintenance: false,
			requestId: crypto.randomUUID()
		};
	} catch (error) {
		if (error instanceof CbpError && error.code === 'maintenance')
			return {
				guildId,
				guilds,
				sessions: [],
				pastSessions: null,
				personal,
				maintenance: true,
				requestId: crypto.randomUUID()
			};
		throw error;
	}
};

export const actions: Actions = {
	create: async ({ cookies, request }) => {
		const form = await request.formData();
		const guildId = formText(form, 'guildId');
		let id: string;
		try {
			const actor = await webActor(cookies, guildId);
			id = await createSession(actor, formText(form, 'title'), formText(form, 'requestId'));
		} catch (error) {
			const message = errorMessage(error, 'ko');
			if (message) return fail(isDiscordGuildUnavailable(error) ? 503 : 400, { message });
			throw error;
		}
		publishBettingUpdate(guildId, id);
		redirect(303, `/bets/${id}?guild=${guildId}`);
	},
	quote: async ({ cookies, request }) => {
		const form = await request.formData();
		try {
			const { guildId, userId } = await webActor(cookies, formText(form, 'guildId'));
			return { quote: await createFluerQuote(guildId, userId) };
		} catch (error) {
			const message = errorMessage(error, 'ko');
			if (message) return fail(isDiscordGuildUnavailable(error) ? 503 : 400, { message });
			throw error;
		}
	},
	transfer: async ({ cookies, request }) => {
		const form = await request.formData();
		try {
			const { guildId, userId } = await webActor(cookies, formText(form, 'guildId'));
			const recipient = formText(form, 'recipient');
			await verifiedRecipient(guildId, recipient);
			const amount = await transferFluer(
				guildId,
				userId,
				recipient,
				formText(form, 'amount'),
				formText(form, 'requestId')
			);
			return { message: `${amount} ƒ 송금 완료` };
		} catch (error) {
			const message = errorMessage(error, 'ko');
			if (message) return fail(isDiscordGuildUnavailable(error) ? 503 : 400, { message });
			throw error;
		}
	},
	purchase: async ({ cookies, request }) => {
		const form = await request.formData();
		try {
			const { guildId, userId } = await webActor(cookies, formText(form, 'guildId'));
			const unit = await getCurrencyUnit(guildId);
			const receipt = await confirmFluerPurchase(guildId, userId, formText(form, 'quoteId'));
			return { message: `${receipt.price} ${unit} 소각 · ${receipt.quantity} ƒ 지급` };
		} catch (error) {
			const message = errorMessage(error, 'ko');
			if (message) return fail(isDiscordGuildUnavailable(error) ? 503 : 400, { message });
			throw error;
		}
	}
};

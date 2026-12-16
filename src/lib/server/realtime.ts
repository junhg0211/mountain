import type { DealerWagerUpdate } from '../economy/dealer';

type RealtimePurpose = 'betting' | 'basecamp';

interface RealtimeTicket {
	guildId: string;
	userId: string;
	purpose: RealtimePurpose;
	expiresAt: number;
}

interface RealtimeState {
	tickets: Map<string, RealtimeTicket>;
	publish:
		| ((
				guildId: string,
				poolId?: string,
				slotUpdate?: DealerWagerUpdate,
				audience?: string[]
		  ) => void)
		| null;
}

const globalState = globalThis as typeof globalThis & { __mountainRealtime?: RealtimeState };
const state = (globalState.__mountainRealtime ??= { tickets: new Map(), publish: null });

export function createRealtimeTicket(guildId: string, userId: string, purpose: RealtimePurpose) {
	for (const [ticket, value] of state.tickets) {
		if (value.expiresAt <= Date.now()) state.tickets.delete(ticket);
	}
	const ticket = crypto.randomUUID();
	state.tickets.set(ticket, { guildId, userId, purpose, expiresAt: Date.now() + 30_000 });
	return ticket;
}

export function consumeRealtimeTicket(ticket: string, purpose: RealtimePurpose) {
	const value = state.tickets.get(ticket);
	if (!value) return null;
	if (value.expiresAt <= Date.now()) {
		state.tickets.delete(ticket);
		return null;
	}
	if (value.purpose !== purpose) return null;
	state.tickets.delete(ticket);
	return { guildId: value.guildId, userId: value.userId };
}

export function registerRealtimePublisher(publish: RealtimeState['publish']) {
	state.publish = publish;
}

export function publishBettingUpdate(
	guildId: string,
	poolId?: string,
	slotUpdate?: DealerWagerUpdate,
	audience?: string[]
) {
	state.publish?.(guildId, poolId, slotUpdate, audience);
}

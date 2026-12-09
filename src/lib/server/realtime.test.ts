import { expect, setSystemTime, test } from 'bun:test';
import { consumeRealtimeTicket, createRealtimeTicket } from './realtime';

test('realtime tickets are single-use and scoped to the matching socket', () => {
	const betting = createRealtimeTicket('guild', 'member', 'betting');
	const basecamp = createRealtimeTicket('guild', 'member', 'basecamp');
	expect(consumeRealtimeTicket(betting, 'basecamp')).toBeNull();
	expect(consumeRealtimeTicket(basecamp, 'betting')).toBeNull();
	expect(consumeRealtimeTicket(betting, 'betting')).toEqual({ guildId: 'guild', userId: 'member' });
	expect(consumeRealtimeTicket(basecamp, 'basecamp')).toEqual({
		guildId: 'guild',
		userId: 'member'
	});
	expect(consumeRealtimeTicket(betting, 'betting')).toBeNull();
});

test('realtime tickets expire after 30 seconds', () => {
	const now = Date.now();
	setSystemTime(now);
	try {
		const ticket = createRealtimeTicket('guild', 'member', 'betting');
		setSystemTime(now + 30_000);
		expect(consumeRealtimeTicket(ticket, 'betting')).toBeNull();
	} finally {
		setSystemTime();
	}
});

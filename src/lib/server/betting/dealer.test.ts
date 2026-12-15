import { expect, test } from 'bun:test';
import { available, exposures, risk, settle, valid } from '../../economy/dealer';
const d = {
	title: 'test',
	manual: false,
	outcomes: ['a', 'b', 'push'],
	image: '',
	areas: [],
	width: 0,
	height: 0,
	slots: ['WLR', 'LWR'].map((rules, i) => ({ name: String(i), rules, odds: '2.35', color: '' }))
};
const bet = (slot: number, amount: number) => ({
	slot,
	amount: String(amount),
	user: 'a',
	date: '2026-12-15'
});
test('dynamic limits match actual settlement including fractional carry and pushes', () => {
	expect(valid(d)).toBe(true);
	for (const manual of [true, false]) {
		const design = { ...d, manual };
		for (let i = 1; i <= 20; i++) {
			const bets = [bet(0, i), bet(1, 10)];
			const limit = available(exposures(design, bets), 50n, 500n, d.slots[0], 0, BigInt(i));
			expect(risk(design, [...bets, bet(0, Number(limit))])).toBeLessThanOrEqual(50n);
			expect(risk(design, [...bets, bet(0, Number(limit + 1n))])).toBeGreaterThan(50n);
		}
	}
	expect(settle(d, [bet(0, 100), bet(1, 100)], 'push').burn).toBe(0n);
	expect(settle(d, [bet(0, 100), bet(1, 100)], 'a').burn).toBe(5n);
	expect(valid({ ...d, slots: [{ ...d.slots[0], rules: 'LLR' }] })).toBe(false);
});

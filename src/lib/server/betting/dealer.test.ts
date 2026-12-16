import { expect, test } from 'bun:test';
import {
	available,
	exposures,
	risk,
	settle,
	valid,
	wageringExposures,
	validPlayerResults,
	initial,
	repeatWagers
} from '../../economy/dealer';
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

test('independent results reserve for simultaneous wins and settle each player separately', () => {
	const bets = [bet(0, 100), { ...bet(1, 100), user: 'b' }];
	expect(risk(d, bets)).toBe(35n);
	expect(risk(d, bets, true)).toBe(270n);
	const lines = wageringExposures(d, bets, true, 'a');
	expect(available(lines, 300n, 100n, d.slots[0], 0, 100n)).toBe(22n);

	const results = { a: 'push', b: 'b' };
	expect(validPlayerResults(d, bets, results)).toBe(true);
	expect(validPlayerResults(d, bets, { a: 'push' })).toBe(false);
	expect(validPlayerResults(d, bets, { a: 'push', b: 'unknown' })).toBe(false);
	const manual = { ...d, manual: true };
	expect(validPlayerResults(manual, bets, { a: 'R?', b: '?W' })).toBe(true);
	expect(validPlayerResults(manual, bets, { a: '?R', b: '?W' })).toBe(false);
	const settled = settle(d, bets, '', results);
	expect(settled.payouts.map(({ net }) => net)).toEqual([100n, 215n]);
	expect(settled.dealer).toBe(-135n);

	const previous = {
		...initial(),
		seq: 1,
		phase: 'settled' as const,
		bets,
		playerResults: results
	};
	const current = { ...initial(), seq: 2 };
	expect(repeatWagers(d, current, previous, 'a', true)).toEqual([]);
	expect(repeatWagers(d, current, previous, 'b', true)).toEqual([{ slot: 1, amount: '100' }]);
});

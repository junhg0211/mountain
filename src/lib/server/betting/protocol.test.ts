import { describe, expect, test } from 'bun:test';
import { resolveReservation } from '../../economy/betting-reservations';
import { MAX_FLUER, parseFluer } from '../economy/fluer/units';
import { purchasePrice } from '../economy/fluer/purchase';
import { DEFAULT_PURCHASE_LOT_PRICE } from '../economy/fluer/rate-policy';
import { targetAmount, upMultiplier, validateCondition } from './calculator';
import { actionCost, bettingFee, canFinishBetting, splitPot } from './protocol';

describe('CBP arithmetic', () => {
	const condition = validateCondition('100', '2', 10)!;

	test('calculates counters 0–10 and keeps two Ups identical to one Jump', () => {
		expect(condition.upMultiplier).toBe('1.4');
		expect(Array.from({ length: 11 }, (_, n) => targetAmount(condition, n))).toEqual([
			100n,
			140n,
			200n,
			280n,
			400n,
			560n,
			800n,
			1120n,
			1600n,
			2240n,
			3200n
		]);
		const up = actionCost(condition, 0, 100n, 'UP')!;
		const another = actionCost(condition, up.counter, 140n, 'UP')!;
		const jump = actionCost(condition, 0, 100n, 'JUMP')!;
		expect(another.counter).toBe(jump.counter);
		expect(up.additional + another.additional).toBe(jump.additional);
		expect(actionCost(condition, 2, 140n, 'CALL')?.additional).toBe(60n);
		expect(actionCost(condition, 2, 200n, 'CALL')?.additional).toBe(0n);
		expect(actionCost(condition, 9, 2240n, 'JUMP')).toBeNull();
	});

	test('derives Up from configurable Jump and rejects collapsed or overflowing schedules', () => {
		expect(validateCondition('200', '1.5', 4)?.upMultiplier).toBe('1.2');
		expect(validateCondition('50', '3', 4)?.upMultiplier).toBe('1.7');
		expect(upMultiplier('1.102')).toBe('1.0');
		expect(validateCondition('100', '1.102', 2)).toBeNull();
		expect(validateCondition('1', '2', 2)).toBeNull();
		expect(validateCondition(String(MAX_FLUER), '2', 1)).toBeNull();
		expect(validateCondition(String(MAX_FLUER), '2', 0)?.baseAmount).toBe(String(MAX_FLUER));
	});

	test('caps short all-in at the affordable call and burns the rounded-down settlement fee', () => {
		expect(actionCost(condition, 2, 100n, 'ALL_IN', 17n)).toEqual({ counter: 2, additional: 17n });
		expect(actionCost(condition, 2, 100n, 'ALL_IN', 101n)).toBeNull();
		expect(actionCost(condition, 2, 100n, 'ALL_IN', 0n)).toBeNull();
		expect(bettingFee(419n)).toBe(62n);
		expect(splitPot(357n, ['3', '1'])).toEqual([
			{ userId: '1', amount: 179n },
			{ userId: '3', amount: 178n }
		]);
	});

	test('represents whole 64-bit Fluer quantities and prices the default lot exactly', () => {
		expect(parseFluer('1.5')).toBeNull();
		expect(parseFluer(String(MAX_FLUER + 1n))).toBeNull();
		expect(parseFluer(String(MAX_FLUER))).toBe(MAX_FLUER);
		expect(
			purchasePrice({ purchaseQuantity: 10_000n, purchaseLotPrice: DEFAULT_PURCHASE_LOT_PRICE })
		).toBe('0.20');
		expect(purchasePrice({ purchaseQuantity: 15_000n, purchaseLotPrice: '1.23' })).toBe('1.85');
	});
});

test('finish is available whenever active bets are matched', () => {
	expect(canFinishBetting('BETTING', true)).toBe(true);
	expect(canFinishBetting('BETTING', false)).toBe(false);
	expect(canFinishBetting('SETTLED', true)).toBe(false);
});

test('resolves the four reservation buttons against the counter when the turn arrives', () => {
	expect(resolveReservation('FOLD_CALL', null, 2, true)).toBe('FOLD');
	expect(resolveReservation('FOLD_CALL', null, 2, false)).toBe('CALL');
	expect(resolveReservation('SAME_CALL', 2, 2, true)).toBe('CALL');
	expect(resolveReservation('SAME_CALL', 2, 3, true)).toBeNull();
	expect(resolveReservation('SAME_UP', 2, 2, true)).toBe('UP');
	expect(resolveReservation('SAME_UP', 2, 3, true)).toBe('CALL');
	expect(resolveReservation('SAME_UP', 2, 4, true)).toBeNull();
	expect(resolveReservation('JUMP_CALL', 4, 4, true)).toBe('CALL');
	expect(resolveReservation('JUMP_CALL', 4, 5, true)).toBeNull();
});

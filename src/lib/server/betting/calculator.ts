import { MAX_FLUER, parseFluer } from '../economy/fluer/units';

export const MAX_COUNTER = 64;
const SCALE = 1000n;

export interface BettingCondition {
	baseAmount: string;
	multiplier: string;
	upMultiplier: string;
	maxCounter: number;
}

function scaled(value: string) {
	const [whole, fraction = ''] = value.split('.');
	return BigInt(whole) * SCALE + BigInt(fraction.padEnd(3, '0'));
}

function upTenths(jump: bigint) {
	// Round sqrt(jump / SCALE) to tenths by comparing squared midpoint values.
	let tenths = 10n;
	while ((2n * tenths + 1n) ** 2n * SCALE <= 400n * jump) tenths++;
	return tenths;
}

export function upMultiplier(multiplier: string) {
	const up = upTenths(scaled(multiplier));
	return `${up / 10n}.${up % 10n}`;
}

export function targetAmount(condition: BettingCondition, counter: number): bigint {
	const exponent = BigInt(Math.floor(counter / 2));
	const base = BigInt(condition.baseAmount);
	const numerator = base * scaled(condition.multiplier) ** exponent;
	const denominator = SCALE ** exponent;
	return counter % 2 === 0
		? numerator / denominator
		: (numerator * scaled(condition.upMultiplier)) / (denominator * SCALE);
}

export function validateCondition(
	base: string,
	multiplier: string,
	maxCounter: number
): BettingCondition | null {
	const baseAmount = parseFluer(base);
	if (!baseAmount || !/^(?:[1-9]\d?)(?:\.\d{1,3})?$/.test(multiplier)) return null;
	const jump = scaled(multiplier);
	if (jump <= SCALE || !Number.isInteger(maxCounter) || maxCounter < 0 || maxCounter > MAX_COUNTER)
		return null;
	const condition = {
		baseAmount: String(baseAmount),
		multiplier,
		upMultiplier: upMultiplier(multiplier),
		maxCounter
	};
	let previous = 0n;
	for (let counter = 0; counter <= maxCounter; counter++) {
		const amount = targetAmount(condition, counter);
		if (amount <= previous || amount > MAX_FLUER) return null;
		previous = amount;
	}
	return condition;
}

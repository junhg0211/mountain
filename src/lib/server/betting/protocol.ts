import { targetAmount, type BettingCondition } from './calculator';

export const ACTIONS = ['FOLD', 'CALL', 'UP', 'JUMP', 'ALL_IN'] as const;
export type BettingAction = (typeof ACTIONS)[number];

export function actionCost(
	condition: BettingCondition,
	counter: number,
	committed: bigint,
	action: BettingAction,
	spendable = 0n
) {
	const next = counter + (action === 'UP' ? 1 : action === 'JUMP' ? 2 : 0);
	if (next > condition.maxCounter) return null;
	const due = targetAmount(condition, next) - committed;
	if (action === 'ALL_IN')
		return spendable > 0n && spendable <= due ? { counter, additional: spendable } : null;
	return {
		counter: next,
		additional: action === 'FOLD' ? 0n : due
	};
}

export function canAdvanceBettingStage(status: unknown, availablePlayers: number) {
	return status === 'BETTING_CLOSED' && availablePlayers >= 2;
}

export const SETTLEMENT_BURN_PERCENT = 15n;

export function bettingFee(pot: bigint) {
	return (pot * SETTLEMENT_BURN_PERCENT) / 100n;
}

export function splitPot(pot: bigint, winnerIds: readonly string[]) {
	const ordered = [...winnerIds].sort();
	const count = BigInt(ordered.length);
	return ordered.map((userId, index) => ({
		userId,
		amount: pot / count + (BigInt(index) < pot % count ? 1n : 0n)
	}));
}

export function canFinishBetting(status: unknown, allMatched: boolean) {
	return status === 'BETTING' && allMatched;
}

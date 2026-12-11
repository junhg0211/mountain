export const RESERVED_ACTIONS = [
	'FOLD',
	'FOLD_CALL',
	'CALL',
	'SAME_CALL',
	'UP_CALL',
	'JUMP_CALL',
	'UP',
	'JUMP'
] as const;
export type ReservedAction = (typeof RESERVED_ACTIONS)[number];

export function isReservedAction(value: unknown): value is ReservedAction {
	return RESERVED_ACTIONS.some((action) => action === value);
}

export const CALL_INCREASE = { SAME_CALL: 0, UP_CALL: 1, JUMP_CALL: 2 } as const;

export function isLimitedCall(action: ReservedAction | null): action is keyof typeof CALL_INCREASE {
	return action !== null && Object.hasOwn(CALL_INCREASE, action);
}

export function reservationLabel(
	action: ReservedAction,
	call = 'Call',
	sameCall = 'Call if unchanged'
) {
	if (action === 'SAME_CALL') return sameCall;
	if (action === 'FOLD_CALL') return 'Fold/Call';
	if (action === 'UP_CALL') return 'Up/Call';
	if (action === 'JUMP_CALL') return 'Jump/Call';
	return action === 'CALL' ? call : action;
}

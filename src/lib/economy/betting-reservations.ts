export const RESERVATION_BUTTONS = [
	'FOLD',
	'FOLD_CALL',
	'CALL',
	'SAME_CALL',
	'UP_CALL',
	'JUMP_CALL',
	'UP',
	'JUMP'
] as const;
type ReservationButton = (typeof RESERVATION_BUTTONS)[number];
export type StoredReservationAction = ReservationButton | 'CALL_FOLD';
export type Reservation = { action: StoredReservationAction; ceiling?: number };

export function isReservationButton(value: unknown): value is ReservationButton {
	return RESERVATION_BUTTONS.some((action) => action === value);
}

export function isStoredReservationAction(value: unknown): value is StoredReservationAction {
	return value === 'CALL_FOLD' || isReservationButton(value);
}

const CALL_INCREASE = { SAME_CALL: 0, UP_CALL: 1, JUMP_CALL: 2 } as const;

export function reservationIncrease(action: StoredReservationAction | null) {
	switch (action) {
		case 'SAME_CALL':
		case 'UP_CALL':
		case 'JUMP_CALL':
			return CALL_INCREASE[action];
		default:
			return null;
	}
}

export function reservationLabel(
	action: StoredReservationAction,
	call = 'Call',
	sameCall = 'Call if unchanged'
) {
	if (action === 'CALL' || action === 'CALL_FOLD') return call;
	if (action === 'SAME_CALL') return sameCall;
	if (action === 'FOLD_CALL') return 'Fold/Call';
	if (action === 'UP_CALL') return 'Up/Call';
	if (action === 'JUMP_CALL') return 'Jump/Call';
	return action;
}

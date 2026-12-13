export const RESERVATION_BUTTONS = ['FOLD_CALL', 'SAME_CALL', 'SAME_UP', 'JUMP_CALL'] as const;
export type ReservationButton = (typeof RESERVATION_BUTTONS)[number];
const OTHER_STORED_ACTIONS = ['FOLD', 'CALL', 'UP', 'JUMP', 'CALL_FOLD', 'UP_CALL'] as const;
export type StoredReservationAction = ReservationButton | (typeof OTHER_STORED_ACTIONS)[number];
export type Reservation = { action: StoredReservationAction; ceiling?: number };

export function isReservationButton(value: unknown): value is ReservationButton {
	return RESERVATION_BUTTONS.some((action) => action === value);
}

export function isStoredReservationAction(value: unknown): value is StoredReservationAction {
	return isReservationButton(value) || OTHER_STORED_ACTIONS.some((action) => action === value);
}

const COUNTER_INCREASE = { SAME_CALL: 0, SAME_UP: 0, UP_CALL: 1, JUMP_CALL: 2 } as const;

export function reservationIncrease(action: StoredReservationAction | null) {
	switch (action) {
		case 'SAME_CALL':
		case 'SAME_UP':
		case 'UP_CALL':
		case 'JUMP_CALL':
			return COUNTER_INCREASE[action];
		default:
			return null;
	}
}

export function resolveReservation(
	action: StoredReservationAction,
	ceiling: number | null,
	counter: number,
	paymentDue: boolean
): 'FOLD' | 'CALL' | 'UP' | 'JUMP' | null {
	switch (action) {
		case 'FOLD_CALL':
			return paymentDue ? 'FOLD' : 'CALL';
		case 'CALL_FOLD':
			return ceiling === null ? null : counter > ceiling ? 'FOLD' : 'CALL';
		case 'SAME_UP':
			if (ceiling === null || counter > ceiling + 1) return null;
			return counter > ceiling ? 'CALL' : 'UP';
		case 'SAME_CALL':
		case 'UP_CALL':
		case 'JUMP_CALL':
			return ceiling !== null && counter <= ceiling ? 'CALL' : null;
		case 'CALL':
			return ceiling === null || counter <= ceiling ? 'CALL' : null;
		default:
			return action;
	}
}

export function reservationLabel(
	action: StoredReservationAction,
	call = 'Call',
	sameCall = 'Call if unchanged',
	sameUp = 'Up if unchanged'
) {
	if (action === 'CALL' || action === 'CALL_FOLD') return call;
	if (action === 'SAME_CALL') return sameCall;
	if (action === 'SAME_UP') return sameUp;
	if (action === 'FOLD_CALL') return 'FOLD/CALL';
	if (action === 'UP_CALL') return 'UP/CALL';
	if (action === 'JUMP_CALL') return 'JUMP/CALL';
	return action;
}

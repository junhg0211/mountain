export const RESERVATION_CHOICES = ['CALL', 'FOLD', 'UP', 'JUMP'] as const;
type ReservationChoice = (typeof RESERVATION_CHOICES)[number];
export type ReservationAction = ReservationChoice | 'CALL_FOLD';
export type Reservation = { action: ReservationAction; ceiling?: number };

const LEGACY_ACTIONS = ['FOLD_CALL', 'SAME_CALL', 'UP_CALL', 'JUMP_CALL'] as const;
export type StoredReservationAction = ReservationAction | (typeof LEGACY_ACTIONS)[number];

export function isReservationAction(value: unknown): value is ReservationAction {
	return value === 'CALL_FOLD' || RESERVATION_CHOICES.some((action) => action === value);
}

export function isStoredReservationAction(value: unknown): value is StoredReservationAction {
	return isReservationAction(value) || LEGACY_ACTIONS.some((action) => action === value);
}

export function parseReservation(
	action: string,
	ceiling: string,
	overflow: string
): Reservation | undefined {
	if (action === 'FOLD' || action === 'UP' || action === 'JUMP') return { action };
	if (action !== 'CALL' || !/^\d{1,2}$/.test(ceiling)) return;
	if (overflow !== 'manual' && overflow !== 'fold') return;
	return { action: overflow === 'fold' ? 'CALL_FOLD' : 'CALL', ceiling: Number(ceiling) };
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

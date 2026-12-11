export const RESERVED_ACTIONS = ['FOLD', 'FOLD_CALL', 'UP', 'JUMP'] as const;
export type ReservedAction = (typeof RESERVED_ACTIONS)[number];

export function isReservedAction(value: unknown): value is ReservedAction {
	return RESERVED_ACTIONS.some((action) => action === value);
}

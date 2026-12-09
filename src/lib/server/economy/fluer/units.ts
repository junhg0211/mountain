export const MAX_FLUER = (1n << 64n) - 1n;

export function parseFluer(value: string): bigint | null {
	if (!/^[1-9]\d{0,19}$/.test(value)) return null;
	const quantity = BigInt(value);
	return quantity <= MAX_FLUER ? quantity : null;
}

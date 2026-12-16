export const PURCHASE_LOT_QUANTITY = 10_000n;
export const DEFAULT_PURCHASE_LOT_PRICE = '0.20';

export interface FluerSupply {
	totalSupply: bigint;
	totalMinted: bigint;
	totalBurned: bigint;
}

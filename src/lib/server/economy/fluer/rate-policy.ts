export const PURCHASE_RATE = 50_000n;

export interface FluerSupply {
	totalSupply: bigint;
	totalMinted: bigint;
	totalBurned: bigint;
	purchaseRate: bigint;
	rateUpdatedAt: string;
}

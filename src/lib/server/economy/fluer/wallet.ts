import type { SQL, TransactionSQL } from 'bun';
import { getDB } from '../../db';
import { MAX_FLUER } from './units';
import { PURCHASE_RATE, type FluerSupply } from './rate-policy';

export class FluerError extends Error {
	constructor(public code: 'balance' | 'range' | 'purchase-disabled' | 'quote' | 'purchase-limit') {
		super(code);
	}
}

type Row = Record<string, unknown>;

export interface FluerPolicy extends FluerSupply {
	attendanceReward: bigint;
	purchaseQuantity: bigint;
	purchaseEnabled: boolean;
	dailyPurchaseLimit: bigint | null;
	dailyWagerLimit: bigint;
	defaultMultiplier: string;
}

export async function ensurePolicy(db: SQL, guildId: string) {
	await db`INSERT IGNORE INTO fluer_policy (guild_id) VALUES (${guildId})`;
}

export async function readPolicy(db: SQL, guildId: string, lock = false): Promise<FluerPolicy> {
	const rows = await db.unsafe(
		`SELECT CAST(attendance_reward AS CHAR) AS attendance_reward,
			CAST(purchase_quantity AS CHAR) AS purchase_quantity, purchase_enabled,
			CAST(daily_purchase_limit AS CHAR) AS daily_purchase_limit,
			CAST(daily_wager_limit AS CHAR) AS daily_wager_limit, default_multiplier,
			rate_updated_at,
			CAST(total_minted AS CHAR) AS total_minted, CAST(total_burned AS CHAR) AS total_burned
		FROM fluer_policy WHERE guild_id=? ${lock ? 'FOR UPDATE' : ''}`,
		[guildId]
	);
	const row = rows[0] as Row;
	const totalMinted = BigInt(String(row.total_minted));
	const totalBurned = BigInt(String(row.total_burned));
	return {
		attendanceReward: BigInt(String(row.attendance_reward)),
		purchaseQuantity: BigInt(String(row.purchase_quantity)),
		purchaseEnabled: Number(row.purchase_enabled) === 1,
		dailyPurchaseLimit:
			row.daily_purchase_limit === null ? null : BigInt(String(row.daily_purchase_limit)),
		dailyWagerLimit: BigInt(String(row.daily_wager_limit)),
		defaultMultiplier: String(row.default_multiplier),
		purchaseRate: PURCHASE_RATE,
		rateUpdatedAt: new Date(row.rate_updated_at as Date | string).toISOString(),
		totalMinted,
		totalBurned,
		totalSupply: totalMinted - totalBurned
	};
}

export async function lockPolicy(tx: TransactionSQL, guildId: string) {
	await tx`
		INSERT INTO fluer_policy (guild_id) VALUES (${guildId})
		ON DUPLICATE KEY UPDATE guild_id=VALUES(guild_id)
	`;
	return readPolicy(tx, guildId, true);
}

export async function readWallet(db: SQL, guildId: string, userId: string) {
	const rows = await db`
		SELECT CAST(balance AS CHAR) AS balance FROM fluer_wallets
		WHERE guild_id=${guildId} AND user_id=${userId}
	`;
	return BigInt(String(rows[0]?.balance ?? 0));
}

export async function moveFluer(
	tx: TransactionSQL,
	guildId: string,
	userId: string,
	delta: bigint,
	type: 'ATTENDANCE' | 'PURCHASE' | 'WAGER' | 'PAYOUT' | 'REFUND' | 'ADMIN_ADJUSTMENT' | 'TRANSFER',
	referenceId: string,
	tokunTransactionId: string | null = null
) {
	if (delta === 0n) return;
	await tx`INSERT IGNORE INTO fluer_wallets (guild_id, user_id) VALUES (${guildId}, ${userId})`;
	const [wallet] = await tx`
		SELECT CAST(balance AS CHAR) AS balance FROM fluer_wallets
		WHERE guild_id=${guildId} AND user_id=${userId} FOR UPDATE
	`;
	const before = BigInt(String(wallet.balance));
	const after = before + delta;
	if (after < 0n) throw new FluerError('balance');
	if (after > MAX_FLUER) throw new FluerError('range');
	await tx`
		UPDATE fluer_wallets SET balance=${String(after)}
		WHERE guild_id=${guildId} AND user_id=${userId}
	`;
	await tx`
		INSERT INTO fluer_transactions
			(guild_id, user_id, transaction_type, amount, balance_before, balance_after, reference_id, tokun_transaction_id)
		VALUES (${guildId}, ${userId}, ${type}, ${String(delta < 0n ? -delta : delta)}, ${String(before)},
			${String(after)}, ${referenceId}, ${tokunTransactionId})
	`;
	return after;
}

export async function changeSupply(
	tx: TransactionSQL,
	guildId: string,
	policy: FluerPolicy,
	delta: bigint
) {
	const totalMinted = policy.totalMinted + (delta > 0n ? delta : 0n);
	const totalBurned = policy.totalBurned + (delta < 0n ? -delta : 0n);
	if (totalMinted > MAX_FLUER || totalBurned > totalMinted) throw new FluerError('range');
	await tx`
		UPDATE fluer_policy SET total_minted=${String(totalMinted)}, total_burned=${String(totalBurned)}
		WHERE guild_id=${guildId}
	`;
}

// Trusted maintenance callers must verify the operator's live manage-guild permission.
export async function adjustFluer(
	guildId: string,
	userId: string,
	operatorId: string,
	delta: bigint
) {
	const db = await getDB();
	return db.begin(async (tx) => {
		const policy = await lockPolicy(tx, guildId);
		await moveFluer(tx, guildId, userId, delta, 'ADMIN_ADJUSTMENT', operatorId);
		if (delta !== 0n) await changeSupply(tx, guildId, policy, delta);
	});
}

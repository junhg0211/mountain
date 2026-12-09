import { getDB } from '../db';
import { centsToMoney, moneyToCents } from '../economy/money';

const MIGRATION = 'legacy-tokun-betting-v1';
const BACKUP_TABLES = [
	['betting_pools', 'cbp_legacy_pools', ''],
	['betting_entries', 'cbp_legacy_entries', ''],
	['betting_pool_members', 'cbp_legacy_members', ''],
	['betting_events', 'cbp_legacy_events', ''],
	['betting_weighted_results', 'cbp_legacy_weighted_results', ''],
	['transactions', 'cbp_legacy_tokun_ledger', 'WHERE betting_pool_id IS NOT NULL']
] as const;

export async function inspectLegacyBetting() {
	const db = await getDB();
	return db`
		SELECT p.guild_id, COUNT(*) AS pools,
			CAST(SUM(IF(p.status='open', COALESCE(e.stakes,0), 0)) AS CHAR) AS stakes,
			CAST(SUM(p.house_balance) AS CHAR) AS house
		FROM betting_pools p
		LEFT JOIN (SELECT pool_id, SUM(amount) AS stakes FROM betting_entries GROUP BY pool_id) e ON e.pool_id=p.id
		GROUP BY p.guild_id ORDER BY p.guild_id
	`;
}

export async function migrateLegacyBetting() {
	const db = await getDB();
	// Run with the legacy app and bot stopped. DDL is separate from the refundable data transaction.
	for (const [source, backup] of BACKUP_TABLES)
		await db.unsafe(`CREATE TABLE IF NOT EXISTS ${backup} LIKE ${source}`);
	await db.unsafe(`CREATE TABLE IF NOT EXISTS cbp_legacy_refund_audit (
		guild_id VARCHAR(255) NOT NULL,
		pool_id BIGINT NOT NULL,
		tokun_transaction_id BIGINT PRIMARY KEY,
		FOREIGN KEY (tokun_transaction_id) REFERENCES transactions(id)
	) ENGINE=InnoDB`);

	return db.begin(async (tx) => {
		const inserted = await tx`INSERT IGNORE INTO cbp_migrations (name) VALUES (${MIGRATION})`;
		const pools = await tx`
			SELECT CAST(id AS CHAR) AS id, guild_id, owner_id, status, house_balance
			FROM betting_pools ORDER BY id FOR UPDATE
		`;
		if (Number(inserted.affectedRows) === 0) {
			if (pools.length)
				throw new Error(
					'Legacy betting rows appeared after cutover. Investigate before continuing.'
				);
			return { pools: 0, refunds: 0 };
		}

		for (const [source, backup, filter] of BACKUP_TABLES)
			await tx.unsafe(`INSERT INTO ${backup} SELECT * FROM ${source} ${filter}`);
		let refunds = 0;
		for (const pool of pools) {
			const guildId = String(pool.guild_id);
			const poolId = String(pool.id);
			if (!['open', 'settled', 'refunded', 'archived'].includes(String(pool.status)))
				throw new Error(`Unrecognized legacy pool status for #${poolId}.`);
			const entries =
				pool.status === 'open'
					? await tx`
				SELECT user_id, amount FROM betting_entries WHERE pool_id=${poolId} ORDER BY user_id FOR UPDATE
			`
					: [];
			const house = moneyToCents(String(pool.house_balance));
			if (house < 0n || (pool.status === 'archived' && house !== 0n))
				throw new Error(`Inconsistent house escrow for legacy pool #${poolId}.`);
			const credits = entries.map((entry: Record<string, unknown>) => ({
				userId: String(entry.user_id),
				amount: moneyToCents(String(entry.amount)),
				type: 'bet_refund'
			}));
			if (house)
				credits.push({ userId: String(pool.owner_id), amount: house, type: 'bet_house_refund' });
			for (const credit of credits) {
				if (credit.amount <= 0n) throw new Error(`Invalid legacy stake for pool #${poolId}.`);
				const amount = centsToMoney(credit.amount);
				await tx`INSERT IGNORE INTO accounts (guild_id, user_id) VALUES (${guildId}, ${credit.userId})`;
				await tx`
					SELECT balance FROM accounts WHERE guild_id=${guildId} AND user_id=${credit.userId} FOR UPDATE
				`;
				await tx`
					UPDATE accounts SET balance=balance+CAST(${amount} AS DECIMAL(15,2))
					WHERE guild_id=${guildId} AND user_id=${credit.userId}
				`;
				const ledger = await tx`
					INSERT INTO transactions (guild_id, sender_id, recipient_id, amount, transaction_type, betting_pool_id)
					VALUES (${guildId}, NULL, ${credit.userId}, ${amount}, ${credit.type}, ${poolId})
				`;
				await tx`
					INSERT INTO cbp_legacy_refund_audit (guild_id, pool_id, tokun_transaction_id)
					VALUES (${guildId}, ${poolId}, ${String(ledger.lastInsertRowid)})
				`;
				refunds++;
			}
		}
		// Explicitly unlink the general ledger, also covering older schemas without the foreign key.
		await tx`UPDATE transactions SET betting_pool_id=NULL WHERE betting_pool_id IS NOT NULL`;
		// Dependent pool data cascades; the general TOKUN ledger and unrelated data remain in place.
		await tx`DELETE FROM betting_pools`;
		return { pools: pools.length, refunds };
	});
}

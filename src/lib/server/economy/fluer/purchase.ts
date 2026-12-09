import { getDB } from '../../db';
import { adjustBalanceInTransaction } from '../../db/accounts';
import { getKoreanAttendanceDate } from '../korean-date';
import { centsToMoney, parseMoney } from '../money';
import { MAX_FLUER } from './units';
import { changeSupply, FluerError, lockPolicy, moveFluer, type FluerPolicy } from './wallet';

const QUOTE_TTL_MS = 5 * 60_000;

export function purchasePrice(policy: Pick<FluerPolicy, 'purchaseQuantity' | 'purchaseRate'>) {
	// Round up to the next TOKUN cent when the configured quantity does not divide the rate.
	const cents = (policy.purchaseQuantity * 100n + policy.purchaseRate - 1n) / policy.purchaseRate;
	return parseMoney(centsToMoney(cents));
}

export async function createFluerQuote(guildId: string, userId: string) {
	const db = await getDB();
	return db.begin(async (tx) => {
		const policy = await lockPolicy(tx, guildId);
		if (!policy.purchaseEnabled) throw new FluerError('purchase-disabled');
		const price = purchasePrice(policy);
		if (!price) throw new FluerError('range');
		const id = crypto.randomUUID();
		const now = Date.now();
		await tx`
			DELETE FROM fluer_purchase_quotes
			WHERE guild_id=${guildId} AND expires_at<${now} AND purchased_at IS NULL
		`;
		await tx`
			INSERT INTO fluer_purchase_quotes (guild_id, id, user_id, quantity, rate, price, expires_at)
			VALUES (${guildId}, ${id}, ${userId}, ${String(policy.purchaseQuantity)},
				${String(policy.purchaseRate)}, ${price}, ${now + QUOTE_TTL_MS})
		`;
		return {
			id,
			price,
			quantity: String(policy.purchaseQuantity),
			rate: String(policy.purchaseRate)
		};
	});
}

export async function confirmFluerPurchase(guildId: string, userId: string, quoteId: string) {
	const db = await getDB();
	return db.begin(async (tx) => {
		const policy = await lockPolicy(tx, guildId);
		const [quote] = await tx`
			SELECT CAST(quantity AS CHAR) AS quantity, CAST(rate AS CHAR) AS rate,
				price, expires_at, purchased_at
			FROM fluer_purchase_quotes WHERE guild_id=${guildId} AND id=${quoteId} AND user_id=${userId}
			FOR UPDATE
		`;
		if (!quote) throw new FluerError('quote');
		const quantity = BigInt(quote.quantity);
		const price = parseMoney(String(quote.price));
		if (!price) throw new FluerError('quote');
		const receipt = { quantity: String(quantity), price };
		if (quote.purchased_at) return receipt;
		if (!policy.purchaseEnabled) throw new FluerError('purchase-disabled');
		if (
			Number(quote.expires_at) < Date.now() ||
			quantity !== policy.purchaseQuantity ||
			BigInt(quote.rate) !== policy.purchaseRate ||
			price !== purchasePrice(policy)
		)
			throw new FluerError('quote');

		const date = getKoreanAttendanceDate();
		const [daily] = await tx`
			SELECT CAST(total AS CHAR) AS total FROM fluer_daily_purchases
			WHERE guild_id=${guildId} AND user_id=${userId} AND purchase_date=${date} FOR UPDATE
		`;
		const total = BigInt(daily?.total ?? 0) + quantity;
		if (
			total > MAX_FLUER ||
			(policy.dailyPurchaseLimit !== null && total > policy.dailyPurchaseLimit)
		)
			throw new FluerError('purchase-limit');

		const burned = await adjustBalanceInTransaction(tx, guildId, userId, price, 'burn');
		await moveFluer(tx, guildId, userId, quantity, 'PURCHASE', quoteId, burned.ledgerId);
		await changeSupply(tx, guildId, policy, quantity);
		await tx`
			INSERT INTO fluer_daily_purchases (guild_id, user_id, purchase_date, total)
			VALUES (${guildId}, ${userId}, ${date}, ${String(total)})
			ON DUPLICATE KEY UPDATE total=VALUES(total)
		`;
		await tx`
			UPDATE fluer_purchase_quotes SET purchased_at=CURRENT_TIMESTAMP
			WHERE guild_id=${guildId} AND id=${quoteId}
		`;
		return receipt;
	});
}

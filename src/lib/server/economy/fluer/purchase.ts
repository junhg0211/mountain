import { getDB } from '../../db';
import { adjustBalanceInTransaction } from '../../db/accounts';
import { getKoreanAttendanceDate } from '../korean-date';
import { centsToMoney, moneyToCents, parseMoney } from '../money';
import { PURCHASE_LOT_QUANTITY } from './rate-policy';
import { MAX_FLUER } from './units';
import { changeSupply, FluerError, lockPolicy, moveFluer, type FluerPolicy } from './wallet';

const QUOTE_TTL_MS = 5 * 60_000;

export function purchasePrice(policy: Pick<FluerPolicy, 'purchaseQuantity' | 'purchaseLotPrice'>) {
	const lotCents = moneyToCents(policy.purchaseLotPrice);
	// Existing policies may sell a different quantity. Round its cost up to a cent.
	const cents =
		(policy.purchaseQuantity * lotCents + PURCHASE_LOT_QUANTITY - 1n) / PURCHASE_LOT_QUANTITY;
	return parseMoney(centsToMoney(cents));
}

export async function setFluerPurchaseLotPrice(guildId: string, value: string) {
	const price = parseMoney(value);
	if (!price) throw new FluerError('range');
	const db = await getDB();
	await db.begin(async (tx) => {
		const policy = await lockPolicy(tx, guildId);
		if (price === policy.purchaseLotPrice) return;
		if (!purchasePrice({ ...policy, purchaseLotPrice: price })) throw new FluerError('range');
		await tx`
			UPDATE fluer_policy SET purchase_lot_price=${price}, rate_updated_at=CURRENT_TIMESTAMP(6)
			WHERE guild_id=${guildId}
		`;
		await tx`
			UPDATE fluer_purchase_quotes SET expires_at=0
			WHERE guild_id=${guildId} AND purchased_at IS NULL AND expires_at>${Date.now()}
		`;
	});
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
		// A zero legacy rate marks quotes priced directly in TOKUN.
		await tx`
			INSERT INTO fluer_purchase_quotes (guild_id, id, user_id, quantity, rate, price, expires_at)
			VALUES (${guildId}, ${id}, ${userId}, ${String(policy.purchaseQuantity)},
				0, ${price}, ${now + QUOTE_TTL_MS})
		`;
		return {
			id,
			price,
			quantity: String(policy.purchaseQuantity)
		};
	});
}

export async function confirmFluerPurchase(guildId: string, userId: string, quoteId: string) {
	const db = await getDB();
	return db.begin(async (tx) => {
		const policy = await lockPolicy(tx, guildId);
		const [quote] = await tx`
			SELECT CAST(quantity AS CHAR) AS quantity,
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

import { getDB } from '../../db';
import { parseFluer } from './units';
import { lockPolicy, moveFluer } from './wallet';

export class FluerTransferError extends Error {}

export async function transferFluer(
	guildId: string,
	senderId: string,
	recipientId: string,
	rawAmount: string,
	requestId: string
) {
	const amount = parseFluer(rawAmount);
	if (!amount || senderId === recipientId || !/^[\w-]{1,64}$/.test(requestId))
		throw new FluerTransferError();
	const db = await getDB();
	return db.begin(async (tx) => {
		await lockPolicy(tx, guildId);
		const [prior] = await tx`
			SELECT sender_id, recipient_id, CAST(amount AS CHAR) AS amount FROM fluer_transfers
			WHERE guild_id=${guildId} AND request_id=${requestId}
		`;
		if (prior) {
			if (
				prior.sender_id !== senderId ||
				prior.recipient_id !== recipientId ||
				prior.amount !== String(amount)
			)
				throw new FluerTransferError();
			return String(amount);
		}
		await moveFluer(tx, guildId, senderId, -amount, 'TRANSFER', requestId);
		await moveFluer(tx, guildId, recipientId, amount, 'TRANSFER', requestId);
		await tx`
			INSERT INTO fluer_transfers (guild_id, request_id, sender_id, recipient_id, amount)
			VALUES (${guildId}, ${requestId}, ${senderId}, ${recipientId}, ${String(amount)})
		`;
		return String(amount);
	});
}

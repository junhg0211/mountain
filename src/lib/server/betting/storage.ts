import type { SQL, TransactionSQL } from 'bun';
import { getKoreanAttendanceDate } from '../economy/korean-date';
import { moveFluer } from '../economy/fluer/wallet';
import { upMultiplier, type BettingCondition } from './calculator';

export const MAX_PLAYERS = 20;
export const MAX_QUEUE_ENTRIES = 50;

export type RoundStatus =
	| 'WAITING'
	| 'BETTING'
	| 'BETTING_CLOSED'
	| 'SETTLEMENT_PENDING'
	| 'SETTLED'
	| 'CANCELLED';

export type CbpErrorCode =
	| 'maintenance'
	| 'not-found'
	| 'permission'
	| 'invalid'
	| 'stale'
	| 'state'
	| 'turn'
	| 'timeout'
	| 'counter'
	| 'lobby'
	| 'membership';

export class CbpError extends Error {
	constructor(public code: CbpErrorCode) {
		super(code);
	}
}

export interface SessionKey {
	guildId: string;
	sessionId: string;
}

export interface RoundKey extends SessionKey {
	sequence: number;
}

export type Row = Record<string, unknown>;

export async function assertCbpAvailable(db: SQL, guildId: string) {
	const old = await db`SELECT id FROM betting_pools WHERE guild_id=${guildId} LIMIT 1`;
	if (old.length) throw new CbpError('maintenance');
}

export function readSession(db: SQL, { guildId, sessionId }: SessionKey, lock = false) {
	return db.unsafe(
		`SELECT * FROM cbp_sessions WHERE guild_id=? AND id=? ${lock ? 'FOR UPDATE' : ''}`,
		[guildId, sessionId]
	);
}

export async function readRound(db: SQL, { guildId, sessionId, sequence }: RoundKey) {
	const [round] = await db`
		SELECT queue_id, CAST(base_amount AS CHAR) AS base_amount, multiplier, max_counter,
			counter, CAST(pot AS CHAR) AS pot, CAST(fee AS CHAR) AS fee, status, turn_user_id, revision, finish_reserved_by,
			UNIX_TIMESTAMP(turn_deadline_at) AS turn_deadline,
			turn_deadline_at <= CURRENT_TIMESTAMP(3) AS turn_expired,
			COALESCE((SELECT action='FINISH' FROM cbp_actions
				WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=${sequence}
					AND action IN ('FINISH', 'REOPEN')
				ORDER BY id DESC LIMIT 1), FALSE) AS betting_finished
		FROM cbp_rounds WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=${sequence}
	`;
	return round as Row | undefined;
}

export const BETTING_STAGE_START = 'STAGE_START';

export async function readBettingStage(db: SQL, { guildId, sessionId, sequence }: RoundKey) {
	const [row] = await db`
		SELECT COUNT(*) AS advances FROM cbp_actions
		WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=${sequence} AND action=${BETTING_STAGE_START}
	`;
	return Number(row.advances) + 1;
}

export async function readRoundOpener(db: SQL, { guildId, sessionId, sequence }: RoundKey) {
	const [openingStake] = await db`
		SELECT user_id FROM cbp_actions
		WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=${sequence} AND action='BASE'
		ORDER BY id LIMIT 1
	`;
	return openingStake ? String(openingStake.user_id) : null;
}

export function readPastRounds(db: SQL, { guildId, sessionId, sequence }: RoundKey) {
	return db`
		SELECT r.sequence, r.status, CAST(r.base_amount AS CHAR) AS base_amount, r.multiplier,
			r.max_counter, CAST(COALESCE((SELECT SUM(p.committed_amount) FROM cbp_participants p
				WHERE p.guild_id=r.guild_id AND p.session_id=r.session_id AND p.sequence=r.sequence), 0) AS CHAR) AS gross_pot
		FROM cbp_rounds r
		WHERE r.guild_id=${guildId} AND r.session_id=${sessionId} AND r.sequence<${sequence}
			AND r.status IN ('SETTLED', 'CANCELLED')
		ORDER BY r.sequence DESC LIMIT 10
	`;
}

export function readPastRoundPayouts(
	db: SQL,
	{ guildId, sessionId, sequence }: RoundKey,
	firstSequence: number
) {
	return db`
		SELECT p.sequence, p.user_id, u.username, CAST(p.payout AS CHAR) AS payout
		FROM cbp_participants p
		JOIN cbp_rounds r
			ON r.guild_id=p.guild_id AND r.session_id=p.session_id AND r.sequence=p.sequence
		LEFT JOIN users u ON u.id=p.user_id
		WHERE p.guild_id=${guildId} AND p.session_id=${sessionId}
			AND p.sequence>=${firstSequence} AND p.sequence<${sequence}
			AND r.status='SETTLED' AND p.payout IS NOT NULL
		ORDER BY p.sequence DESC, p.user_id
	`;
}

export function readParticipants(db: SQL, { guildId, sessionId, sequence }: RoundKey) {
	return db`
		SELECT user_id, folded, all_in, committed_counter, last_action, pending_action, reserved_action, reserved_call_ceiling,
			CAST(committed_amount AS CHAR) AS committed_amount,
			CAST(payout AS CHAR) AS payout, users.username
		FROM cbp_participants LEFT JOIN users ON users.id=cbp_participants.user_id
		WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=${sequence}
		ORDER BY cbp_participants.user_id
	`;
}

export function readLobby(db: SQL, { guildId, sessionId }: SessionKey) {
	return db`
		SELECT cbp_lobby.user_id, users.username FROM cbp_lobby
		LEFT JOIN users ON users.id=cbp_lobby.user_id
		WHERE guild_id=${guildId} AND session_id=${sessionId} ORDER BY cbp_lobby.user_id
	`;
}

export function readQueue(db: SQL, { guildId, sessionId }: SessionKey) {
	return db`
		SELECT id, position, CAST(base_amount AS CHAR) AS base_amount, multiplier, max_counter
		FROM cbp_queue WHERE guild_id=${guildId} AND session_id=${sessionId} ORDER BY position
	`;
}

export function readCondition(row: Row): BettingCondition {
	return {
		baseAmount: String(row.base_amount),
		multiplier: String(row.multiplier),
		upMultiplier: upMultiplier(String(row.multiplier)),
		maxCounter: Number(row.max_counter)
	};
}

export function nextRoundCondition(queued: Row | undefined, lastRound: Row | undefined) {
	if (queued) return { queueId: String(queued.id), condition: readCondition(queued) };
	return lastRound ? { queueId: null, condition: readCondition(lastRound) } : null;
}

export function isOpenRound(round: Row | undefined) {
	return Boolean(round && !['SETTLED', 'CANCELLED'].includes(String(round.status)));
}

export async function readDailyWager(
	db: SQL,
	guildId: string,
	userId: string,
	date = getKoreanAttendanceDate()
) {
	const [daily] = await db`
		SELECT CAST(total AS CHAR) AS total FROM cbp_daily_wagers
		WHERE guild_id=${guildId} AND user_id=${userId} AND wager_date=${date}
	`;
	return BigInt(String(daily?.total ?? 0));
}

export async function recordWager(
	tx: TransactionSQL,
	key: RoundKey,
	userId: string,
	amount: bigint,
	date: string,
	requestId: string
) {
	if (!amount) return;
	const total = (await readDailyWager(tx, key.guildId, userId, date)) + amount;
	await moveFluer(
		tx,
		key.guildId,
		userId,
		-amount,
		'WAGER',
		`${key.sessionId}:${key.sequence}:${requestId}`
	);
	await tx`
		INSERT INTO cbp_daily_wagers (guild_id, user_id, wager_date, total)
		VALUES (${key.guildId}, ${userId}, ${date}, ${String(total)})
		ON DUPLICATE KEY UPDATE total=VALUES(total)
	`;
}

export async function recordAction(
	tx: TransactionSQL,
	key: RoundKey,
	userId: string,
	action: string,
	before: number,
	after: number,
	amount: bigint,
	wagerDate: string | null,
	requestId: string
) {
	await tx`
		INSERT INTO cbp_actions
			(guild_id, session_id, sequence, user_id, action, counter_before, counter_after,
				additional_amount, wager_date, request_id)
		VALUES (${key.guildId}, ${key.sessionId}, ${key.sequence}, ${userId}, ${action},
			${before}, ${after}, ${String(amount)}, ${wagerDate}, ${requestId})
	`;
}

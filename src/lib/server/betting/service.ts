import {
	reservationIncrease,
	resolveReservation,
	isStoredReservationAction,
	type Reservation
} from '../../economy/betting-reservations';
import type { TransactionSQL } from 'bun';
import { getDB } from '../db';
import { getKoreanAttendanceDate } from '../economy/korean-date';
import {
	changeSupply,
	FluerError,
	lockPolicy,
	moveFluer,
	readWallet,
	type FluerPolicy
} from '../economy/fluer/wallet';
import { MAX_FLUER } from '../economy/fluer/units';
import { TURN_TIMEOUT_SECONDS } from './turn-policy';
import { targetAmount, validateCondition, type BettingCondition } from './calculator';
import {
	ACTIONS,
	actionCost,
	bettingFee,
	canAdvanceBettingStage,
	canFinishBetting,
	splitPot,
	type BettingAction
} from './protocol';
import {
	assertCbpAvailable,
	BETTING_STAGE_START,
	CbpError,
	isOpenRound,
	MAX_PLAYERS,
	MAX_QUEUE_ENTRIES,
	nextRoundCondition,
	readBettingStage,
	readCondition,
	readLobby,
	readParticipants,
	readQueue,
	readRound,
	readRoundOpener,
	readSession,
	recordAction,
	recordWager,
	type RoundKey,
	type Row,
	type SessionKey
} from './storage';

export interface Actor {
	guildId: string;
	userId: string;
	canManage: boolean;
}

export type Mutation =
	| { operation: 'join' | 'leave'; sequence: number }
	| { operation: 'remove-player'; sequence: number; targetUserId: string }
	| { operation: 'start'; version: number; eligibleUserIds: readonly string[] }
	| { operation: 'act'; turn: string; action: BettingAction; webReservation?: boolean }
	| ({ operation: 'reserve'; sequence: number; stage: number } & (Reservation | { action: null }))
	| { operation: 'result'; turn: string; winners: string[] }
	| { operation: 'advance'; turn: string }
	| { operation: 'finish'; turn: string }
	| { operation: 'finish-reservation'; turn: string; enabled: boolean }
	| { operation: 'reopen'; turn: string }
	| { operation: 'end'; version: number }
	| { operation: 'settle' | 'cancel'; turn: string }
	| {
			operation: 'queue-add' | 'queue-edit';
			version: number;
			entryId?: string;
			base: string;
			multiplier: string;
			maxCounter: number;
	  }
	| {
			operation: 'queue-delete' | 'queue-move';
			version: number;
			entryId: string;
			position?: number;
	  }
	| { operation: 'dashboard'; channelId: string; messageId: string; locale: string };

const validRequest = /^[\w-]{1,64}$/;
const validSession = /^[a-f\d-]{36}$/;

export function roundToken(sequence: number, revision: number) {
	return `${sequence}:${revision}`;
}

async function readRequest(tx: TransactionSQL, guildId: string, requestId: string) {
	const [prior] = await tx`
		SELECT session_id, user_id, operation FROM cbp_requests
		WHERE guild_id=${guildId} AND request_id=${requestId}
	`;
	return prior;
}

async function registerRequest(
	tx: TransactionSQL,
	key: SessionKey,
	userId: string,
	requestId: string,
	operation: string
) {
	await tx`
		INSERT INTO cbp_requests (guild_id, request_id, session_id, user_id, operation)
		VALUES (${key.guildId}, ${requestId}, ${key.sessionId}, ${userId}, ${operation})
	`;
}

async function sameRequest(
	priorRequest: ReturnType<typeof readRequest>,
	userId: string,
	operation: string,
	sessionId?: string
) {
	const prior = await priorRequest;
	if (!prior) return null;
	if (
		prior.user_id !== userId ||
		prior.operation !== operation ||
		(sessionId && prior.session_id !== sessionId)
	)
		throw new CbpError('invalid');
	return String(prior.session_id);
}

export async function createSession(actor: Actor, rawTitle: string, requestId: string) {
	const { guildId, userId } = actor;
	const title = rawTitle.trim();
	if (!title || title.length > 80 || !validRequest.test(requestId)) throw new CbpError('invalid');
	const db = await getDB();
	return db.begin(async (tx) => {
		await lockPolicy(tx, guildId);
		await assertCbpAvailable(tx, guildId);
		const prior = await sameRequest(readRequest(tx, guildId, requestId), userId, 'create');
		if (prior) return prior;
		const sessionId = crypto.randomUUID();
		await tx`
			INSERT INTO cbp_sessions (guild_id, id, owner_id, title) VALUES (${guildId}, ${sessionId}, ${userId}, ${title})
		`;
		await registerRequest(tx, { guildId, sessionId }, userId, requestId, 'create');
		return sessionId;
	});
}

export function mutateSession(actor: Actor, sessionId: string, requestId: string, input: Mutation) {
	return runMutation(actor, sessionId, requestId, input);
}

export function expireTurn(key: RoundKey, userId: string, revision: number) {
	return runAutomaticTurn(key, userId, revision, 'timeout');
}

export function playReservedTurn(key: RoundKey, userId: string, revision: number) {
	return runAutomaticTurn(key, userId, revision, 'reservation');
}

function runAutomaticTurn(
	key: RoundKey,
	userId: string,
	revision: number,
	mode: 'timeout' | 'reservation'
) {
	return runMutation(
		{ guildId: key.guildId, userId, canManage: false },
		key.sessionId,
		crypto.randomUUID(),
		{ operation: 'act', action: 'FOLD', turn: roundToken(key.sequence, revision) },
		mode
	);
}

async function runMutation(
	actor: Actor,
	sessionId: string,
	requestId: string,
	input: Mutation,
	mode?: 'timeout' | 'reservation'
) {
	if (!validRequest.test(requestId) || !validSession.test(sessionId)) throw new CbpError('invalid');
	const { guildId, userId } = actor;
	const db = await getDB();
	return db.begin(async (tx) => {
		// This lock also orders wallet and wager accounting across sessions in the guild.
		const policy = await lockPolicy(tx, guildId);
		await assertCbpAvailable(tx, guildId);
		if (await sameRequest(readRequest(tx, guildId, requestId), userId, input.operation, sessionId))
			return false;
		const key = { guildId, sessionId };
		const [session] = await readSession(tx, key, true);
		if (!session) throw new CbpError('not-found');
		if (session.ended_at) throw new CbpError('state');
		const sequence = Number(session.round_sequence);
		const roundKey = { ...key, sequence };
		const round = await readRound(tx, roundKey);
		const owner = session.owner_id === userId;
		const active = isOpenRound(round);
		const date = getKoreanAttendanceDate();

		switch (input.operation) {
			case 'join':
			case 'leave':
			case 'remove-player': {
				if (sequence !== input.sequence) throw new CbpError('stale');
				if (active) throw new CbpError('state');
				if (input.operation === 'remove-player') {
					if (!owner) throw new CbpError('permission');
					if (!/^\d{17,20}$/.test(input.targetUserId) || input.targetUserId === userId)
						throw new CbpError('invalid');
				}
				if (input.operation === 'join') {
					const lobby = await readLobby(tx, key);
					if (lobby.length >= MAX_PLAYERS && !lobby.some((row: Row) => row.user_id === userId))
						throw new CbpError('lobby');
					await tx`
						INSERT IGNORE INTO cbp_lobby (guild_id, session_id, user_id) VALUES (${guildId}, ${sessionId}, ${userId})
					`;
				} else {
					const target = input.operation === 'remove-player' ? input.targetUserId : userId;
					await tx`
						DELETE FROM cbp_lobby WHERE guild_id=${guildId} AND session_id=${sessionId} AND user_id=${target}
					`;
				}
				break;
			}
			case 'queue-add':
			case 'queue-edit':
			case 'queue-delete':
			case 'queue-move':
				if (!owner) throw new CbpError('permission');
				if (Number(session.version) !== input.version) throw new CbpError('stale');
				await changeQueue(tx, key, active ? String(round?.queue_id) : '', policy, input);
				break;
			case 'end':
				if (!owner && !actor.canManage) throw new CbpError('permission');
				if (Number(session.version) !== input.version) throw new CbpError('stale');
				if (active) throw new CbpError('state');
				await tx`UPDATE cbp_sessions SET ended_at=CURRENT_TIMESTAMP WHERE guild_id=${guildId} AND id=${sessionId}`;
				await tx`DELETE FROM cbp_lobby WHERE guild_id=${guildId} AND session_id=${sessionId}`;
				await tx`DELETE FROM cbp_queue WHERE guild_id=${guildId} AND session_id=${sessionId}`;
				break;
			case 'start':
				if (!owner && !actor.canManage) throw new CbpError('permission');
				if (Number(session.version) !== input.version) throw new CbpError('stale');
				if (active) throw new CbpError('state');
				await startRound(
					tx,
					{ ...key, sequence: sequence + 1 },
					userId,
					requestId,
					input.eligibleUserIds,
					date,
					round
				);
				break;
			case 'reserve': {
				if (sequence !== input.sequence) throw new CbpError('stale');
				if (round?.status !== 'BETTING') throw new CbpError('state');
				if (input.stage !== (await readBettingStage(tx, roundKey))) throw new CbpError('stale');
				const players = (await readParticipants(tx, roundKey)) as Row[];
				const player = players.find((row) => row.user_id === userId);
				if (!player || Number(player.folded) || Number(player.all_in)) throw new CbpError('turn');
				if (input.action !== null) {
					if (!isStoredReservationAction(input.action)) throw new CbpError('invalid');
					if (round.turn_user_id === userId) throw new CbpError('state');
				}
				const increment = reservationIncrease(input.action);
				const maximum = Number(round.max_counter);
				let ceiling =
					increment === null ? null : Math.min(maximum, Number(round.counter) + increment);
				if (input.action === 'CALL' || input.action === 'CALL_FOLD') {
					const requested = input.ceiling ?? (input.action === 'CALL' ? maximum : NaN);
					if (!Number.isInteger(requested) || requested < 0 || requested > maximum)
						throw new CbpError('counter');
					ceiling = requested;
				}
				await tx`
					UPDATE cbp_participants SET reserved_action=${input.action}, reserved_call_ceiling=${ceiling}
					WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=${sequence} AND user_id=${userId}
				`;
				await registerRequest(tx, key, userId, requestId, input.operation);
				return true;
			}
			case 'act': {
				assertRoundToken(roundKey, round, input.turn);
				const expired = Boolean(Number(round.turn_expired));
				if (mode) {
					if (
						round.status !== 'BETTING' ||
						round.turn_user_id !== userId ||
						(mode === 'timeout' && !expired)
					)
						return false;
				} else if (expired) throw new CbpError('timeout');
				if (
					!(await playTurn(
						tx,
						roundKey,
						round,
						userId,
						requestId,
						policy,
						input.action,
						date,
						mode ?? (input.webReservation ? 'web-reservation' : undefined)
					))
				)
					return false;
				break;
			}
			case 'finish-reservation':
			case 'finish':
			case 'reopen':
			case 'advance':
			case 'result':
			case 'settle':
			case 'cancel':
				if (!owner && !actor.canManage) throw new CbpError('permission');
				assertRoundToken(roundKey, round, input.turn);
				if (input.operation === 'advance') {
					if (Number(round.betting_finished)) throw new CbpError('state');
					await advanceBettingStage(tx, roundKey, round, userId, requestId);
				} else if (input.operation === 'finish-reservation') {
					if (round.status !== 'BETTING') throw new CbpError('state');
					await tx`
						UPDATE cbp_rounds SET finish_reserved_by=${input.enabled ? userId : null}
						WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=${sequence}
					`;
				} else if (input.operation === 'finish') {
					const players = await readParticipants(tx, roundKey);
					const allMatched = players.every(
						(player: Row) =>
							Number(player.folded) ||
							Number(player.all_in) ||
							Number(player.committed_counter) === Number(round.counter)
					);
					if (!canFinishBetting(round.status, allMatched)) throw new CbpError('state');
					await finishBetting(tx, roundKey, Number(round.counter), userId, requestId);
				} else if (input.operation === 'reopen') {
					if (round.status !== 'BETTING_CLOSED' || !Number(round.betting_finished))
						throw new CbpError('state');
					const waiting = ((await readParticipants(tx, roundKey)) as Row[]).filter(
						(player) =>
							!Number(player.folded) && !Number(player.all_in) && Number(player.pending_action)
					);
					const next =
						waiting.find((player) => player.user_id === round.turn_user_id) ?? waiting[0];
					if (!next) throw new CbpError('state');
					await tx`
						UPDATE cbp_rounds SET status='BETTING', revision=revision+1, turn_user_id=${String(next.user_id)},
							turn_deadline_at=TIMESTAMPADD(SECOND, ${TURN_TIMEOUT_SECONDS}, CURRENT_TIMESTAMP(3))
						WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=${sequence}
					`;
					const counter = Number(round.counter);
					await recordAction(tx, roundKey, userId, 'REOPEN', counter, counter, 0n, null, requestId);
				} else await processResult(tx, roundKey, round, userId, requestId, input, policy);
				break;
			case 'dashboard':
				if (!owner && !actor.canManage) throw new CbpError('permission');
				if (!/^\d{17,20}$/.test(input.channelId) || !/^\d{17,20}$/.test(input.messageId))
					throw new CbpError('invalid');
				await tx`
					UPDATE cbp_sessions SET channel_id=${input.channelId}, dashboard_message_id=${input.messageId},
						dashboard_locale=${input.locale}
					WHERE guild_id=${guildId} AND id=${sessionId}
				`;
				await registerRequest(tx, key, userId, requestId, input.operation);
				return true;
		}
		await tx`UPDATE cbp_sessions SET version=version+1 WHERE guild_id=${guildId} AND id=${sessionId}`;
		await registerRequest(tx, key, userId, requestId, input.operation);
		return true;
	});
}

function assertRoundToken(
	key: RoundKey,
	round: Row | undefined,
	token: string
): asserts round is Row {
	if (!round || token !== roundToken(key.sequence, Number(round.revision)))
		throw new CbpError('stale');
}

type QueueMutation = Extract<Mutation, { version: number; operation: `queue-${string}` }>;

async function changeQueue(
	tx: TransactionSQL,
	key: SessionKey,
	activeId: string,
	policy: FluerPolicy,
	input: QueueMutation
) {
	const { guildId, sessionId } = key;
	const queue = (await readQueue(tx, key)) as Row[];
	const activePosition = Number(queue.find((row) => row.id === activeId)?.position ?? 0);
	const entries = queue.filter((row) => row.id !== activeId);
	const index = entries.findIndex((row) => row.id === input.entryId);
	if (input.operation !== 'queue-add' && index === -1) throw new CbpError('invalid');

	if (input.operation === 'queue-add' || input.operation === 'queue-edit') {
		const condition = validateCondition(
			input.base.trim(),
			input.multiplier.trim() || policy.defaultMultiplier,
			input.maxCounter
		);
		if (!condition) throw new CbpError('invalid');
		const { baseAmount, multiplier, maxCounter } = condition;
		if (input.operation === 'queue-edit') {
			await tx`
				UPDATE cbp_queue SET base_amount=${baseAmount}, multiplier=${multiplier}, max_counter=${maxCounter}
				WHERE guild_id=${guildId} AND session_id=${sessionId} AND id=${input.entryId!}
			`;
			return;
		}
		if (entries.length >= MAX_QUEUE_ENTRIES) throw new CbpError('invalid');
		await insertQueueEntry(tx, key, condition, Number(queue.at(-1)?.position ?? 0) + 1);
		return;
	}

	if (input.operation === 'queue-delete') {
		await tx`DELETE FROM cbp_queue WHERE guild_id=${guildId} AND session_id=${sessionId} AND id=${input.entryId!}`;
		return;
	}
	const position = ('position' in input ? input.position : 0) ?? 0;
	if (!Number.isInteger(position) || position < 1 || position > entries.length)
		throw new CbpError('invalid');
	const [moving] = entries.splice(index, 1);
	entries.splice(position - 1, 0, moving);
	await tx`
		UPDATE cbp_queue SET position=position+${Number(queue.at(-1)?.position ?? 0) + entries.length}
		WHERE guild_id=${guildId} AND session_id=${sessionId} AND id<>${activeId}
	`;
	for (const [offset, entry] of entries.entries()) {
		await tx`UPDATE cbp_queue SET position=${activePosition + offset + 1}
			WHERE guild_id=${guildId} AND session_id=${sessionId} AND id=${String(entry.id)}`;
	}
}

async function insertQueueEntry(
	tx: TransactionSQL,
	{ guildId, sessionId }: SessionKey,
	{ baseAmount, multiplier, maxCounter }: BettingCondition,
	position: number
) {
	const id = crypto.randomUUID();
	await tx`
		INSERT INTO cbp_queue (guild_id, session_id, id, position, base_amount, multiplier, max_counter)
		VALUES (${guildId}, ${sessionId}, ${id}, ${position}, ${baseAmount}, ${multiplier}, ${maxCounter})
	`;
	return id;
}

async function startRound(
	tx: TransactionSQL,
	key: RoundKey,
	actorId: string,
	requestId: string,
	eligibleIds: readonly string[],
	date: string,
	lastRound: Row | undefined
) {
	const { guildId, sessionId, sequence } = key;
	const [entry] = await readQueue(tx, key);
	const next = nextRoundCondition(entry, lastRound);
	const lobby = await readLobby(tx, key);
	const players: string[] = lobby
		.map((row: Row) => String(row.user_id))
		.filter((id: string) => eligibleIds.includes(id));
	if (!next || players.length < 2) throw new CbpError('lobby');
	const previousOpener =
		lastRound && (await readRoundOpener(tx, { ...key, sequence: sequence - 1 }));
	const openingIndex = previousOpener ? players.findIndex((id) => id > previousOpener) : 0;
	const first = Math.max(openingIndex, 0);
	const turnOrder = [...players.slice(first), ...players.slice(0, first)];
	const { baseAmount, multiplier, maxCounter } = next.condition;
	const stake = BigInt(baseAmount);
	const pot = stake * BigInt(players.length);
	if (pot > MAX_FLUER) throw new FluerError('range');
	const queueId = next.queueId ?? (await insertQueueEntry(tx, key, next.condition, 1));
	await tx`
		INSERT INTO cbp_rounds (guild_id, session_id, sequence, queue_id, base_amount, multiplier,
			max_counter, pot, turn_user_id, turn_deadline_at, status)
		VALUES (${guildId}, ${sessionId}, ${sequence}, ${queueId}, ${baseAmount}, ${multiplier},
			${maxCounter}, ${String(pot)}, ${turnOrder[0]}, TIMESTAMPADD(SECOND, ${TURN_TIMEOUT_SECONDS}, CURRENT_TIMESTAMP(3)), 'BETTING')
	`;
	// The first BASE action preserves the opener even if the round ends before anyone acts.
	for (const userId of turnOrder) {
		await recordWager(tx, key, userId, stake, date, requestId);
		await tx`
			INSERT INTO cbp_participants (guild_id, session_id, sequence, user_id, committed_amount)
			VALUES (${guildId}, ${sessionId}, ${sequence}, ${userId}, ${baseAmount})
		`;
		await recordAction(tx, key, userId, 'BASE', 0, 0, stake, date, requestId);
	}
	await tx`DELETE FROM cbp_lobby WHERE guild_id=${guildId} AND session_id=${sessionId}`;
	await tx`UPDATE cbp_sessions SET round_sequence=${sequence} WHERE guild_id=${guildId} AND id=${sessionId}`;
	await recordAction(tx, key, actorId, 'START', 0, 0, 0n, null, requestId);
}

async function playTurn(
	tx: TransactionSQL,
	key: RoundKey,
	round: Row,
	userId: string,
	requestId: string,
	policy: FluerPolicy,
	action: BettingAction,
	date: string,
	mode?: 'timeout' | 'reservation' | 'web-reservation'
) {
	const { guildId, sessionId, sequence } = key;
	if (round.status !== 'BETTING') throw new CbpError('state');
	if (round.turn_user_id !== userId || !ACTIONS.includes(action)) throw new CbpError('turn');
	const players = (await readParticipants(tx, key)) as Row[];
	const player = players.find((row) => row.user_id === userId);
	if (!player || Number(player.folded) || Number(player.all_in) || !Number(player.pending_action))
		throw new CbpError('turn');

	if (mode === 'web-reservation' && isStoredReservationAction(player.reserved_action))
		throw new CbpError('stale');

	const counter = Number(round.counter);
	const committed = BigInt(String(player.committed_amount));
	const condition = readCondition(round);
	if (mode === 'reservation') {
		const reserved = player.reserved_action;
		if (!isStoredReservationAction(reserved)) return false;
		const ceiling =
			player.reserved_call_ceiling == null ? null : Number(player.reserved_call_ceiling);
		const nextAction = resolveReservation(
			reserved,
			ceiling,
			counter,
			committed !== targetAmount(condition, counter)
		);
		const reservedCost = nextAction && actionCost(condition, counter, committed, nextAction);
		if (
			!nextAction ||
			!reservedCost ||
			BigInt(String(round.pot)) + reservedCost.additional > MAX_FLUER ||
			(reservedCost.additional > 0n &&
				reservedCost.additional > (await readWallet(tx, guildId, userId)))
		) {
			await tx`
				UPDATE cbp_participants SET reserved_action=NULL, reserved_call_ceiling=NULL
				WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=${sequence} AND user_id=${userId}
			`;
			return true;
		}
		action = nextAction;
	}
	const allIn = action === 'ALL_IN';
	const spendable = allIn ? await readWallet(tx, guildId, userId) : 0n;
	const cost = actionCost(condition, counter, committed, action, spendable);
	if (!cost) throw new CbpError(allIn ? 'state' : 'counter');
	const { counter: nextCounter, additional } = cost;
	const pot = BigInt(String(round.pot)) + additional;
	if (pot > MAX_FLUER) throw new FluerError('range');
	const revision = Number(round.revision) + 1;
	await recordWager(tx, key, userId, additional, date, requestId);
	const acceptedCounter =
		action === 'FOLD' || committed + additional < targetAmount(condition, nextCounter)
			? Number(player.committed_counter)
			: nextCounter;
	const folded = action === 'FOLD';
	if (nextCounter > counter) {
		await tx`
			UPDATE cbp_participants SET pending_action=TRUE WHERE guild_id=${guildId}
			AND session_id=${sessionId} AND sequence=${sequence} AND folded=FALSE AND all_in=FALSE AND user_id<>${userId}
		`;
		for (const other of players)
			if (!Number(other.folded) && !Number(other.all_in)) other.pending_action = 1;
	}
	player.folded = Number(folded);
	player.all_in = Number(allIn);
	player.pending_action = 0;
	await tx`
		UPDATE cbp_participants SET folded=${folded}, all_in=${allIn}, pending_action=FALSE, reserved_action=NULL, reserved_call_ceiling=NULL, last_action=${action},
			last_acted_revision=${revision}, committed_amount=${String(committed + additional)},
			committed_counter=${acceptedCounter}
		WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=${sequence} AND user_id=${userId}
	`;
	const eligible = players.filter((other) => !Number(other.folded));
	const waiting = eligible.filter((other) => Number(other.pending_action));
	const nextPlayer =
		eligible.length > 1
			? (waiting.find((other) => String(other.user_id) > userId) ?? waiting[0])
			: undefined;
	await tx`
		UPDATE cbp_rounds SET counter=${nextCounter}, pot=${String(pot)}, revision=${revision},
			turn_user_id=${nextPlayer ? String(nextPlayer.user_id) : null},
			turn_deadline_at=CASE WHEN ${Boolean(nextPlayer)}
				THEN TIMESTAMPADD(SECOND, ${TURN_TIMEOUT_SECONDS}, CURRENT_TIMESTAMP(3)) ELSE NULL END,
			status=${nextPlayer ? 'BETTING' : 'BETTING_CLOSED'}
		WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=${sequence}
	`;
	await recordAction(
		tx,
		key,
		userId,
		mode === 'timeout' ? 'TIMEOUT_FOLD' : action,
		counter,
		nextCounter,
		additional,
		additional ? date : null,
		requestId
	);
	if (eligible.length === 1) {
		await processResult(
			tx,
			key,
			{ ...round, status: 'BETTING_CLOSED', counter: nextCounter, pot: String(pot) },
			userId,
			requestId,
			{
				operation: 'result',
				turn: roundToken(sequence, revision),
				winners: [String(eligible[0].user_id)]
			},
			policy
		);
		return true;
	}
	if (!nextPlayer && eligible.filter((player) => !Number(player.all_in)).length >= 2) {
		await advanceBettingStage(
			tx,
			key,
			{ status: 'BETTING_CLOSED', counter: nextCounter },
			userId,
			requestId,
			userId
		);
		if (round.finish_reserved_by) {
			await finishBetting(tx, key, nextCounter, String(round.finish_reserved_by), requestId);
		}
	} else if (!nextPlayer && round.finish_reserved_by) {
		await tx`
			UPDATE cbp_rounds SET finish_reserved_by=NULL
			WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=${sequence}
		`;
	}
	return true;
}

async function finishBetting(
	tx: TransactionSQL,
	key: RoundKey,
	counter: number,
	userId: string,
	requestId: string
) {
	// Keep the suspended turn so reopening resumes the same stage.
	await tx`
		UPDATE cbp_rounds SET status='BETTING_CLOSED', revision=revision+1,
			turn_deadline_at=NULL, finish_reserved_by=NULL
		WHERE guild_id=${key.guildId} AND session_id=${key.sessionId} AND sequence=${key.sequence}
	`;
	await recordAction(tx, key, userId, 'FINISH', counter, counter, 0n, null, requestId);
}

async function advanceBettingStage(
	tx: TransactionSQL,
	key: RoundKey,
	round: Row,
	userId: string,
	requestId: string,
	afterUserId?: string
) {
	const { guildId, sessionId, sequence } = key;
	const players = ((await readParticipants(tx, key)) as Row[]).filter(
		(player) => !Number(player.folded) && !Number(player.all_in)
	);
	if (!canAdvanceBettingStage(round.status, players.length)) throw new CbpError('state');
	const firstPlayer =
		(afterUserId && players.find((player) => String(player.user_id) > afterUserId)) || players[0];

	await tx`
		UPDATE cbp_participants SET pending_action=TRUE, reserved_action=NULL, reserved_call_ceiling=NULL, last_action=NULL, last_acted_revision=NULL
		WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=${sequence}
			AND folded=FALSE AND all_in=FALSE
	`;
	await tx`
		UPDATE cbp_rounds SET status='BETTING', revision=revision+1, turn_user_id=${String(firstPlayer.user_id)},
			turn_deadline_at=TIMESTAMPADD(SECOND, ${TURN_TIMEOUT_SECONDS}, CURRENT_TIMESTAMP(3))
		WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=${sequence}
	`;
	const counter = Number(round.counter);
	await recordAction(tx, key, userId, BETTING_STAGE_START, counter, counter, 0n, null, requestId);
}

type ResultMutation = Extract<Mutation, { operation: 'result' | 'settle' | 'cancel' }>;

async function processResult(
	tx: TransactionSQL,
	key: RoundKey,
	round: Row,
	userId: string,
	requestId: string,
	input: ResultMutation,
	policy: FluerPolicy
) {
	const { guildId, sessionId, sequence } = key;
	const players = (await readParticipants(tx, key)) as Row[];
	const pot = BigInt(String(round.pot));
	let status: string;
	let fee = BigInt(String(round.fee));
	if (!isOpenRound(round)) throw new CbpError('state');
	const ref = `${sessionId}:${sequence}`;
	if (input.operation !== 'cancel') {
		let payouts: { userId: string; amount: bigint }[];
		if (input.operation === 'result') {
			if (round.status !== 'BETTING_CLOSED' && round.status !== 'SETTLEMENT_PENDING')
				throw new CbpError('state');
			const eligible = new Set(
				players.filter((player) => !Number(player.folded)).map((player) => String(player.user_id))
			);
			const winners = [...new Set(input.winners)];
			if (!winners.length || winners.some((winner) => !eligible.has(winner)))
				throw new CbpError('invalid');
			fee = bettingFee(pot);
			payouts = splitPot(pot - fee, winners);
			await tx`
				UPDATE cbp_participants SET payout=NULL WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=${sequence}
			`;
		} else {
			if (round.status !== 'SETTLEMENT_PENDING') throw new CbpError('state');
			payouts = players
				.filter((player) => player.payout !== null)
				.map((player) => ({
					userId: String(player.user_id),
					amount: BigInt(String(player.payout))
				}));
		}
		if (!payouts.length || payouts.reduce((sum, winner) => sum + winner.amount, 0n) + fee !== pot)
			throw new Error('CBP payout total differs from escrow.');
		for (const winner of payouts) {
			if (input.operation === 'result')
				await tx`
					UPDATE cbp_participants SET payout=${String(winner.amount)}
					WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=${sequence} AND user_id=${winner.userId}
				`;
			await moveFluer(tx, guildId, winner.userId, winner.amount, 'PAYOUT', ref);
		}
		if (fee) {
			await changeSupply(tx, guildId, policy, -fee);
			await recordAction(
				tx,
				key,
				userId,
				'FEE',
				Number(round.counter),
				Number(round.counter),
				fee,
				null,
				requestId
			);
		}
		status = 'SETTLED';
	} else {
		const committed = players.reduce(
			(sum, player) => sum + BigInt(String(player.committed_amount)),
			0n
		);
		if (committed !== pot) throw new Error('CBP stake total differs from escrow.');
		for (const player of players)
			await moveFluer(
				tx,
				guildId,
				String(player.user_id),
				BigInt(String(player.committed_amount)),
				'REFUND',
				ref
			);
		const dates = await tx`
			SELECT user_id, DATE_FORMAT(wager_date, '%Y-%m-%d') AS date,
				CAST(SUM(additional_amount) AS CHAR) AS amount
			FROM cbp_actions WHERE guild_id=${guildId} AND session_id=${sessionId}
				AND sequence=${sequence} AND wager_date IS NOT NULL
			GROUP BY user_id, wager_date
		`;
		for (const debit of dates as Row[]) {
			const amount = String(debit.amount);
			const updated = await tx`
				UPDATE cbp_daily_wagers SET total=total-CAST(${amount} AS UNSIGNED)
				WHERE guild_id=${guildId} AND user_id=${String(debit.user_id)} AND wager_date=${String(debit.date)}
					AND total>=CAST(${amount} AS UNSIGNED)
			`;
			if (Number(updated.affectedRows) !== 1)
				throw new Error('CBP wager total differs from recorded debits.');
		}
		fee = 0n;
		await tx`UPDATE cbp_participants SET payout=NULL WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=${sequence}`;
		status = 'CANCELLED';
	}
	await tx`
		DELETE FROM cbp_queue WHERE guild_id=${guildId} AND session_id=${sessionId} AND id=${String(round.queue_id)}
	`;
	await tx`
		INSERT INTO cbp_lobby (guild_id, session_id, user_id)
		SELECT guild_id, session_id, user_id FROM cbp_participants
		WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=${sequence}
	`;
	await tx`
		UPDATE cbp_rounds SET status=${status}, revision=revision+1, turn_user_id=NULL, turn_deadline_at=NULL, finish_reserved_by=NULL,
			pot=0, fee=${String(fee)}, settled_at=CURRENT_TIMESTAMP
		WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=${sequence}
	`;
	await recordAction(
		tx,
		key,
		userId,
		status === 'SETTLED' ? 'SETTLE' : 'CANCEL',
		Number(round.counter),
		Number(round.counter),
		0n,
		null,
		requestId
	);
}

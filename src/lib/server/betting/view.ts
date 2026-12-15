import { isStoredReservationAction } from '../../economy/betting-reservations';
import { getDB } from '../db';
import { getCurrencyUnit } from '../db/guild-settings';
import { getGuildProfiles } from '../discord/users';
import { getKoreanAttendanceDate } from '../economy/korean-date';
import { ensurePolicy, readPolicy, readWallet } from '../economy/fluer/wallet';
import { MAX_FLUER } from '../economy/fluer/units';
import { purchasePrice } from '../economy/fluer/purchase';
import { targetAmount } from './calculator';
import { ACTIONS, actionCost, canAdvanceBettingStage, canFinishBetting } from './protocol';
import { roundToken } from './service';
import {
	assertCbpAvailable,
	BETTING_STAGE_START,
	CbpError,
	isOpenRound,
	nextRoundCondition,
	readBettingStage,
	readCondition,
	readDailyWager,
	readLobby,
	readParticipants,
	readPastRoundPayouts,
	readPastRounds,
	readQueue,
	readRound,
	readSession,
	type RoundStatus,
	type Row,
	type SessionKey
} from './storage';

export async function fluerOverview(guildId: string, userId: string) {
	const db = await getDB();
	await ensurePolicy(db, guildId);
	return db.begin((tx) => fluerDetails(tx, guildId, userId));
}

async function fluerDetails(
	db: Awaited<ReturnType<typeof getDB>>,
	guildId: string,
	userId: string
) {
	const policy = await readPolicy(db, guildId);
	const date = getKoreanAttendanceDate();
	const balance = await readWallet(db, guildId, userId);
	const wagered = await readDailyWager(db, guildId, userId, date);
	const currencyUnit = await getCurrencyUnit(guildId, db);
	return {
		balance: String(balance),
		wagered: String(wagered),
		date,
		purchaseLimit: policy.dailyPurchaseLimit?.toString() ?? null,
		purchaseRate: String(policy.purchaseRate),
		currencyUnit,
		rateUpdatedAt: policy.rateUpdatedAt,
		purchaseQuantity: String(policy.purchaseQuantity),
		purchasePrice: purchasePrice(policy),
		purchaseEnabled: policy.purchaseEnabled,
		defaultMultiplier: policy.defaultMultiplier,
		totalSupply: String(policy.totalSupply)
	};
}

export async function listSessions(guildId: string) {
	const db = await getDB();
	await assertCbpAvailable(db, guildId);
	const rows = await db`
		SELECT s.id, s.title, s.owner_id, s.round_sequence, u.username AS owner_name, r.status,
			CAST(r.pot AS CHAR) AS pot,
			CAST(CASE WHEN r.status IN ('BETTING','BETTING_CLOSED','SETTLEMENT_PENDING')
				THEN r.base_amount ELSE COALESCE(q.base_amount,r.base_amount) END AS CHAR) AS base_amount,
			CASE WHEN r.status IN ('BETTING','BETTING_CLOSED','SETTLEMENT_PENDING')
				THEN r.multiplier ELSE COALESCE(q.multiplier,r.multiplier) END AS multiplier,
			CASE WHEN r.status IN ('BETTING','BETTING_CLOSED','SETTLEMENT_PENDING')
				THEN r.max_counter ELSE COALESCE(q.max_counter,r.max_counter) END AS max_counter,
			(SELECT COUNT(*) FROM cbp_lobby l WHERE l.guild_id=s.guild_id AND l.session_id=s.id) AS lobby_count,
			(SELECT COUNT(*) FROM cbp_participants p WHERE p.guild_id=s.guild_id AND p.session_id=s.id
				AND p.sequence=s.round_sequence AND p.folded=FALSE) AS active_count
		FROM cbp_sessions s JOIN users u ON u.id=s.owner_id
		LEFT JOIN cbp_rounds r ON r.guild_id=s.guild_id AND r.session_id=s.id AND r.sequence=s.round_sequence
		LEFT JOIN cbp_queue q ON q.guild_id=s.guild_id AND q.session_id=s.id
			AND q.position=(SELECT MIN(position) FROM cbp_queue x WHERE x.guild_id=s.guild_id AND x.session_id=s.id)
		WHERE s.guild_id=${guildId} AND s.ended_at IS NULL ORDER BY s.created_at DESC, s.id LIMIT 100
	`;
	const profiles = await getGuildProfiles(guildId, (rows as Row[]).map((row) => String(row.owner_id)));
	return (rows as Row[]).map((row) => {
		const active = Boolean(row.status && isOpenRound(row));
		const condition = row.base_amount === null ? null : readCondition(row);
		return {
			id: String(row.id),
			title: String(row.title),
			ownerName: profiles.get(String(row.owner_id))?.username ?? String(row.owner_name),
			ownerId: String(row.owner_id),
			ownerProfile: profiles.get(String(row.owner_id)) ?? null,
			participantCount: Number(active ? row.active_count : row.lobby_count),
			sequence: Number(row.round_sequence) + (active ? 0 : 1),
			status: (active ? row.status : 'WAITING') as RoundStatus,
			pot: String(row.pot ?? '0'),
			condition,
			maximum: condition ? String(targetAmount(condition, condition.maxCounter)) : null
		};
	});
}

const PAST_SESSION_PAGE_SIZE = 12;

export async function listPastSessions(guildId: string, page: number) {
	const db = await getDB();
	const offset = (page - 1) * PAST_SESSION_PAGE_SIZE;
	const rows = (await db`
		SELECT s.id, s.title, s.owner_id, s.round_sequence, UNIX_TIMESTAMP(s.ended_at) AS ended_epoch, u.username AS owner_name, 'cbp' AS kind
		FROM cbp_sessions s JOIN users u ON u.id=s.owner_id
		WHERE s.guild_id=${guildId} AND s.ended_at IS NOT NULL AND s.round_sequence > 0
		UNION ALL
		SELECT d.id, d.title, d.owner_id, e.sequence, UNIX_TIMESTAMP(e.created_at), u.username, 'dealer'
		FROM dealer_tables d
		JOIN dealer_events e ON e.guild_id=d.guild_id AND e.table_id=d.id AND e.operation='end'
		JOIN users u ON u.id=d.owner_id
		WHERE d.guild_id=${guildId} AND d.ended=1 AND e.sequence > 0
		ORDER BY ended_epoch DESC, id DESC, kind
		LIMIT ${PAST_SESSION_PAGE_SIZE + 1} OFFSET ${offset}
	`) as Row[];
	const sessions = rows.slice(0, PAST_SESSION_PAGE_SIZE);
	const profiles = await getGuildProfiles(guildId, sessions.map((row) => String(row.owner_id)));
	return {
		page,
		hasNext: rows.length > PAST_SESSION_PAGE_SIZE,
		games: sessions.map((row) => ({
			dealer: row.kind === 'dealer',
			id: String(row.id),
			title: String(row.title),
			ownerName: profiles.get(String(row.owner_id))?.username ?? String(row.owner_name),
			ownerId: String(row.owner_id),
			ownerProfile: profiles.get(String(row.owner_id)) ?? null,
			roundCount: Number(row.round_sequence),
			endedAt: new Date(Number(row.ended_epoch) * 1000).toISOString()
		}))
	};
}

export async function sessionView(key: SessionKey, userId?: string) {
	const { guildId, sessionId } = key;
	const db = await getDB();
	// Session creation initializes the guild policy before inserting the session.
	const view = await db.begin(async (tx) => {
		await assertCbpAvailable(tx, guildId);
		const [session] = await readSession(tx, key);
		if (!session) throw new CbpError('not-found');
		const sequence = Number(session.round_sequence);
		const roundKey = { ...key, sequence };
		const dbRound = await readRound(tx, roundKey);
		const active = isOpenRound(dbRound);
		const waitingEntries = ((await readQueue(tx, key)) as Row[]).filter(
			(entry) => !active || dbRound?.queue_id !== entry.id
		);
		const queue = waitingEntries.map((entry) => {
			const condition = readCondition(entry);
			return {
				id: String(entry.id),
				...condition,
				maximum: String(targetAmount(condition, condition.maxCounter))
			};
		});
		const next = nextRoundCondition(waitingEntries[0], dbRound);
		const upcoming =
			next && !session.ended_at
				? {
						sequence: sequence + 1,
						condition: next.condition,
						reusesCondition: next.queueId === null
					}
				: null;
		const history = sequence > 1 ? ((await readPastRounds(tx, roundKey)) as Row[]) : [];
		const oldestRound = history.at(-1);
		const payouts = oldestRound
			? ((await readPastRoundPayouts(tx, roundKey, Number(oldestRound.sequence))) as Row[])
			: [];
		const pastRounds = history.map((row) => ({
			sequence: Number(row.sequence),
			status: row.status as 'SETTLED' | 'CANCELLED',
			condition: readCondition(row),
			grossPot: String(row.gross_pot),
			payouts: payouts
				.filter((payout) => payout.sequence === row.sequence)
				.map((payout) => ({
					userId: String(payout.user_id),
					name: String(payout.username ?? '알 수 없는 사용자'),
					amount: String(payout.payout)
				}))
		}));
		const lobby = ((await readLobby(tx, key)) as Row[]).map((row) => ({
			userId: String(row.user_id),
			name: String(row.username)
		}));
		const ownerId = String(session.owner_id);
		const [owner] = await tx`SELECT username FROM users WHERE id=${ownerId}`;
		const participants = (dbRound ? ((await readParticipants(tx, roundKey)) as Row[]) : []).map(
			(row) => ({
				userId: String(row.user_id),
				name: String(row.username),
				committed: String(row.committed_amount),
				acceptedCounter: Number(row.committed_counter),
				folded: Boolean(Number(row.folded)),
				allIn: Boolean(Number(row.all_in)),
				pending: Boolean(Number(row.pending_action)),
				reservedAction: isStoredReservationAction(row.reserved_action) ? row.reserved_action : null,
				reservationCeiling:
					row.reserved_call_ceiling == null ? null : Number(row.reserved_call_ceiling),
				payout: dbRound?.status === 'SETTLED' && row.payout !== null ? String(row.payout) : null
			})
		);
		const gameParticipants =
			sequence > 1
				? (
						(await tx`
						SELECT p.user_id, u.username
						FROM cbp_participants p JOIN users u ON u.id=p.user_id
						WHERE p.guild_id=${guildId} AND p.session_id=${sessionId}
						GROUP BY p.user_id, u.username
						ORDER BY MIN(p.sequence), p.user_id
					`) as Row[]
					).map((row) => ({ userId: String(row.user_id), name: String(row.username) }))
				: participants.map(({ userId, name }) => ({ userId, name }));
		const actionRows = dbRound
			? await tx`
			SELECT CAST(a.id AS CHAR) AS id, a.user_id, u.username, a.action, a.counter_before, a.counter_after,
				CAST(a.additional_amount AS CHAR) AS amount, UNIX_TIMESTAMP(a.created_at) AS created_epoch
			FROM cbp_actions a LEFT JOIN users u ON u.id=a.user_id
			WHERE a.guild_id=${guildId} AND a.session_id=${sessionId} AND a.sequence=${sequence}
			ORDER BY a.id DESC LIMIT 20
		`
			: [];
		const events = (actionRows as Row[]).map((row) => ({
			id: String(row.id),
			userId: String(row.user_id),
			name: String(row.username ?? '알 수 없는 사용자'),
			action: String(row.action),
			before: Number(row.counter_before),
			after: Number(row.counter_after),
			amount: String(row.amount),
			createdAt: new Date(Number(row.created_epoch) * 1000).toISOString()
		}));
		const lastActions = dbRound
			? await tx`
				SELECT p.user_id,
					CASE WHEN a.action='CALL' AND a.additional_amount=0 THEN 'CHECK' ELSE a.action END AS action
				FROM cbp_participants p
				JOIN cbp_actions a ON a.id=(
					SELECT recent.id FROM cbp_actions recent
					WHERE recent.guild_id=p.guild_id AND recent.session_id=p.session_id
						AND recent.sequence=p.sequence AND recent.user_id=p.user_id
						AND recent.action IN ('FOLD', 'TIMEOUT_FOLD', 'CALL', 'UP', 'JUMP', 'ALL_IN')
					ORDER BY recent.id DESC LIMIT 1
				)
				WHERE p.guild_id=${guildId} AND p.session_id=${sessionId} AND p.sequence=${sequence}
			`
			: [];
		const lastActionByPlayer = new Map<string, string>(
			lastActions.map((row: Row) => [String(row.user_id), String(row.action)])
		);
		const stage = dbRound ? await readBettingStage(tx, roundKey) : 1;
		const [latest, previous, beforePrevious] = events;
		let stageEndingEvent: (typeof events)[number] | undefined;
		if (dbRound?.status === 'BETTING' && latest?.action === BETTING_STAGE_START) {
			stageEndingEvent = previous;
		} else if (dbRound?.status === 'BETTING_CLOSED') {
			stageEndingEvent =
				latest?.action === 'FINISH' && previous?.action === BETTING_STAGE_START
					? beforePrevious
					: latest;
		} else if (dbRound?.status === 'SETTLED' && latest?.action === 'SETTLE') {
			stageEndingEvent = previous?.action === 'FEE' ? beforePrevious : previous;
		}
		const endedByFold =
			stageEndingEvent?.action === 'FOLD' || stageEndingEvent?.action === 'TIMEOUT_FOLD';
		const agreementEvent =
			dbRound &&
			dbRound.status !== 'SETTLED' &&
			stageEndingEvent?.action === 'CALL' &&
			participants.every(
				(player) => player.folded || player.acceptedCounter === Number(dbRound.counter)
			)
				? stageEndingEvent
				: null;
		const round = dbRound
			? {
					sequence,
					stage,
					allCalled: agreementEvent !== null,
					agreementEventId: agreementEvent?.id ?? null,
					endedByFold,
					finishReserved: dbRound.status === 'BETTING' && Boolean(dbRound.finish_reserved_by),
					canReopen:
						dbRound.status === 'BETTING_CLOSED' && Boolean(Number(dbRound.betting_finished)),
					canAdvance:
						!Number(dbRound.betting_finished) &&
						canAdvanceBettingStage(
							dbRound.status,
							participants.filter((player) => !player.folded && !player.allIn).length
						),
					canFinish: canFinishBetting(
						dbRound.status,
						participants.every(
							(player) =>
								player.folded || player.allIn || player.acceptedCounter === Number(dbRound.counter)
						)
					),
					status: dbRound.status as RoundStatus,
					counter: Number(dbRound.counter),
					pot: String(dbRound.pot),
					grossPot: String(
						participants.reduce((sum, player) => sum + BigInt(player.committed), 0n)
					),
					fee: dbRound.status === 'SETTLED' ? String(dbRound.fee) : '0',
					turnDeadline:
						dbRound.turn_deadline == null ? null : Math.floor(Number(dbRound.turn_deadline) * 1000),
					turnUserId:
						dbRound.status === 'BETTING' && dbRound.turn_user_id
							? String(dbRound.turn_user_id)
							: null,
					token: roundToken(sequence, Number(dbRound.revision)),
					condition: readCondition(dbRound),
					target: String(targetAmount(readCondition(dbRound), Number(dbRound.counter))),
					maximum: String(targetAmount(readCondition(dbRound), Number(dbRound.max_counter)))
				}
			: null;

		const ownParticipant = participants.find((player) => player.userId === userId);
		const participantBalances = new Map<string, string>();
		if (ownParticipant) {
			const wallets = await tx`
				SELECT p.user_id, CAST(COALESCE(w.balance, 0) AS CHAR) AS balance
				FROM cbp_participants p LEFT JOIN fluer_wallets w
					ON w.guild_id=p.guild_id AND w.user_id=p.user_id
				WHERE p.guild_id=${guildId} AND p.session_id=${sessionId} AND p.sequence=${sequence}
			`;
			for (const wallet of wallets) {
				participantBalances.set(String(wallet.user_id), String(wallet.balance));
			}
		}
		const committed = BigInt(ownParticipant?.committed ?? '0');
		const turn = round?.status === 'BETTING' && round.turnUserId === userId;
		const fluer = userId ? await fluerDetails(tx, guildId, userId) : null;
		const balance = BigInt(fluer?.balance ?? 0);
		const actions = ACTIONS.map((action) => {
			const cost = round && actionCost(round.condition, round.counter, committed, action, balance);
			const additional = cost?.additional;
			const eligible = Boolean(
				turn &&
				fluer &&
				cost &&
				cost.additional <= balance &&
				BigInt(round!.pot) + cost.additional <= MAX_FLUER
			);
			return { action, additional: additional?.toString() ?? null, eligible };
		});
		return {
			id: sessionId,
			title: String(session.title),
			ownerId,
			ownerName: String(owner?.username ?? '알 수 없는 사용자'),
			version: Number(session.version),
			sequence,
			active,
			ended: Boolean(session.ended_at),
			round,
			upcoming,
			pastRounds,
			participants: participants.map(
				({ reservedAction: _, reservationCeiling: __, ...player }) => ({
					...player,
					lastAction: lastActionByPlayer.get(player.userId) ?? null,
					balance: participantBalances.get(player.userId) ?? null
				})
			),
			gameParticipants,
			lobby,
			queue,
			events,
			actions,
			dashboard: session.dashboard_message_id
				? {
						channelId: String(session.channel_id),
						messageId: String(session.dashboard_message_id),
						locale: String(session.dashboard_locale)
					}
				: null,
			userId,
			personal: fluer && {
				...fluer,
				committed: String(committed),
				reservedAction:
					round?.status === 'BETTING' ? (ownParticipant?.reservedAction ?? null) : null,
				reservationCeiling:
					round?.status === 'BETTING' ? (ownParticipant?.reservationCeiling ?? null) : null,
				canReserve:
					round?.status === 'BETTING' &&
					!turn &&
					Boolean(ownParticipant && !ownParticipant.folded && !ownParticipant.allIn),
				maximumAdditional:
					round?.status === 'BETTING' &&
					ownParticipant &&
					!ownParticipant.folded &&
					!ownParticipant.allIn
						? String(BigInt(round.maximum) - committed)
						: '0',
				joined: lobby.some((member) => member.userId === userId)
			}
		};
	});

	const profiles = await getGuildProfiles(guildId, [
		view.ownerId,
		...view.lobby.map((member) => member.userId),
		...view.gameParticipants.map((member) => member.userId),
		...view.participants.map((member) => member.userId),
		...view.events.map((event) => event.userId),
		...view.pastRounds.flatMap((round) => round.payouts.map((payout) => payout.userId))
	]);
	return {
		...view,
		ownerName: profiles.get(view.ownerId)?.username ?? view.ownerName,
		ownerProfile: profiles.get(view.ownerId) ?? null,
		lobby: view.lobby.map((member) => ({
			...member,
			name: profiles.get(member.userId)?.username ?? member.name,
			profile: profiles.get(member.userId) ?? null
		})),
		gameParticipants: view.gameParticipants.map((member) => ({
			...member,
			name: profiles.get(member.userId)?.username ?? member.name,
			profile: profiles.get(member.userId) ?? null
		})),
		participants: view.participants.map((member) => ({
			...member,
			name: profiles.get(member.userId)?.username ?? member.name,
			profile: profiles.get(member.userId) ?? null
		})),
		pastRounds: view.pastRounds.map((round) => ({
			...round,
			payouts: round.payouts.map((payout) => ({
				...payout,
				name: profiles.get(payout.userId)?.username ?? payout.name,
				profile: profiles.get(payout.userId) ?? null
			}))
		})),
		events: view.events.map((event) => ({ ...event, name: profiles.get(event.userId)?.username ?? event.name, profile: profiles.get(event.userId) ?? null }))
	};
}

export type SessionView = Awaited<ReturnType<typeof sessionView>>;

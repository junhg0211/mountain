import { afterAll, expect, setSystemTime, spyOn, test } from 'bun:test';
import { closeDB, getDB } from '../db';
import { adjustBalance, getOrCreateBalance, getTotalSupply } from '../db/accounts';
import { claimAttendance } from '../db/attendance';
import { getKoreanAttendanceDate } from '../economy/korean-date';
import { confirmFluerPurchase, createFluerQuote } from '../economy/fluer/purchase';
import { MAX_FLUER } from '../economy/fluer/units';
import { transferFluer } from '../economy/fluer/transfer';
import { adjustFluer, readPolicy, readWallet } from '../economy/fluer/wallet';
import { personalButtons } from './discord-dashboard';
import type { BettingAction } from './protocol';
import { migrateLegacyBetting } from './legacy-migration';
import { createSession, mutateSession, type Actor, type Mutation } from './service';
import { listSessions, sessionView } from './view';
import { readDailyWager, readRound, readSession, type RoundKey } from './storage';

const integration = process.env.RUN_CBP_DB_TESTS === '1' ? test : test.skip;

afterAll(closeDB);

async function fixture() {
	if (process.env.DB_NAME !== 'mountain_cbp_test' || process.env.DB_HOST !== '127.0.0.1')
		throw new Error('CBP tests need the isolated loopback mountain_cbp_test database.');
	const db = await getDB();
	const id = crypto.randomUUID();
	const guildId = `test-${id}`;
	const playerIds = ['a', 'b', 'c'].map((name) => `${name}-${id}`);
	for (const userId of playerIds)
		await db`INSERT INTO users (id, username) VALUES (${userId}, ${userId})`;
	const actors = playerIds.map((userId) => ({ guildId, userId, canManage: false }));
	return { db, guildId, playerIds, actors };
}

const run = (actor: Actor, session: string, input: Mutation, requestId = crypto.randomUUID()) =>
	mutateSession(actor, session, requestId, input);

async function setupGame(owner: Actor, players: Actor[], base = '100', multiplier = '2') {
	const sessionId = await createSession(owner, 'Game', crypto.randomUUID());
	await run(owner, sessionId, {
		operation: 'queue-add',
		version: 0,
		base,
		multiplier,
		maxCounter: 6
	});
	for (const player of players) await run(player, sessionId, { operation: 'join', sequence: 0 });
	const start = () =>
		run(owner, sessionId, {
			operation: 'start',
			version: 1 + players.length,
			eligibleUserIds: players.map((player) => player.userId)
		});
	return { sessionId, start };
}

integration(
	'attendance and purchases are atomic, exact, and idempotent; transfers preserve supply',
	async () => {
		const {
			db,
			guildId,
			playerIds: [a, b, c]
		} = await fixture();
		await db`INSERT INTO guild_settings (guild_id, attendance_reward) VALUES (${guildId}, '1.00')`;
		const claims = await Promise.allSettled(
			Array.from({ length: 6 }, () => claimAttendance(guildId, a))
		);
		expect(claims.filter((claim) => claim.status === 'fulfilled')).toHaveLength(1);
		expect(await readWallet(db, guildId, a)).toBe(10_000n);
		expect(await getOrCreateBalance(guildId, a)).toBe('1.00');

		const quote = await createFluerQuote(guildId, a);
		expect(quote).toMatchObject({ quantity: '10000', price: '0.20', rate: '50000' });
		const receipts = await Promise.all(
			Array.from({ length: 4 }, () => confirmFluerPurchase(guildId, a, quote.id))
		);
		expect(receipts).toEqual(Array(4).fill({ quantity: '10000', price: '0.20' }));
		expect(await readWallet(db, guildId, a)).toBe(20_000n);
		expect(await getOrCreateBalance(guildId, a)).toBe('0.80');
		const [burn] = await db`
		SELECT t.sender_id, t.recipient_id, t.amount, t.transaction_type
		FROM transactions t JOIN fluer_transactions f ON f.tokun_transaction_id=t.id
		WHERE t.guild_id=${guildId}
	`;
		expect(burn).toMatchObject({
			sender_id: a,
			recipient_id: null,
			amount: '0.20',
			transaction_type: 'burn'
		});
		const invalid = await createFluerQuote(guildId, b);
		await expect(confirmFluerPurchase(guildId, b, invalid.id)).rejects.toThrow();
		expect(await getOrCreateBalance(guildId, b)).toBe('0.00');
		expect(await readWallet(db, guildId, b)).toBe(0n);
		await expect(confirmFluerPurchase(guildId, b, quote.id)).rejects.toThrow('quote');
		expect(await getOrCreateBalance(guildId, a)).toBe('0.80');

		await db`UPDATE fluer_policy SET daily_purchase_limit=10000 WHERE guild_id=${guildId}`;
		const limited = await createFluerQuote(guildId, a);
		await expect(confirmFluerPurchase(guildId, a, limited.id)).rejects.toThrow('purchase-limit');
		expect(await getOrCreateBalance(guildId, a)).toBe('0.80');

		const simultaneous = await createFluerQuote(guildId, c);
		await adjustBalance(guildId, c, '1.00', 'mint');
		await Promise.all([
			claimAttendance(guildId, c),
			confirmFluerPurchase(guildId, c, simultaneous.id)
		]);
		expect(await readWallet(db, guildId, c)).toBe(20_000n);
		expect(await getOrCreateBalance(guildId, c)).toBe('1.80');

		const supply = await readPolicy(db, guildId);
		const transferId = crypto.randomUUID();
		await Promise.all([
			transferFluer(guildId, a, b, '9000', transferId),
			transferFluer(guildId, a, b, '9000', transferId)
		]);
		expect(await readWallet(db, guildId, a)).toBe(11_000n);
		expect(await readWallet(db, guildId, b)).toBe(9_000n);
		expect((await readPolicy(db, guildId)).totalSupply).toBe(supply.totalSupply);
		expect(await getOrCreateBalance(guildId, b)).toBe('0.00');
		await expect(transferFluer(guildId, b, a, '1.5', crypto.randomUUID())).rejects.toThrow();
		await db`UPDATE fluer_policy SET daily_purchase_limit=NULL WHERE guild_id=${guildId}`;
		await adjustFluer(guildId, b, a, MAX_FLUER - supply.totalSupply - 5_000n);
		const overflowing = await createFluerQuote(guildId, c);
		await expect(confirmFluerPurchase(guildId, c, overflowing.id)).rejects.toThrow('range');
		expect(await getOrCreateBalance(guildId, c)).toBe('1.80');
		expect(await readWallet(db, guildId, c)).toBe(20_000n);
		await db`UPDATE fluer_policy SET purchase_enabled=FALSE WHERE guild_id=${guildId}`;
		await expect(createFluerQuote(guildId, a)).rejects.toThrow('purchase-disabled');
	},
	20_000
);

integration(
	'persisted CBP turns handle replays, shortages, folding, fee and deterministic settlement',
	async () => {
		const {
			guildId,
			actors: [a, b, c],
			playerIds
		} = await fixture();
		const names = spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 404 }));
		try {
			for (const player of [a, c]) await adjustFluer(guildId, player.userId, a.userId, 10_000n);
			await adjustFluer(guildId, b.userId, a.userId, 119n);
			const { sessionId, start } = await setupGame(a, [a, b, c]);
			await start();
			let db = await getDB();
			const key: RoundKey = { guildId, sessionId, sequence: 1 };
			await expect(
				run(b, sessionId, { operation: 'act', turn: '1:0', action: 'UP' })
			).rejects.toThrow('turn');
			const requestId = crypto.randomUUID();
			const raises = await Promise.all([
				run(a, sessionId, { operation: 'act', turn: '1:0', action: 'JUMP' }, requestId),
				run(a, sessionId, { operation: 'act', turn: '1:0', action: 'JUMP' }, requestId)
			]);
			expect(raises.sort()).toEqual([false, true]);
			await expect(
				run(a, sessionId, { operation: 'act', turn: '1:0', action: 'JUMP' })
			).rejects.toThrow('stale');
			await expect(
				run(b, sessionId, { operation: 'act', turn: '1:1', action: 'CALL' })
			).rejects.toThrow('balance');
			const beforeReboot = await sessionView(key, b.userId);
			expect(beforeReboot.actions.find((action) => action.action === 'ALL_IN')).toMatchObject({
				eligible: true,
				additional: '19'
			});
			expect(beforeReboot.actions.find((action) => action.action === 'CALL')?.eligible).toBe(false);
			await closeDB();
			db = await getDB();
			expect(await readRound(db, key)).toMatchObject({
				status: 'BETTING',
				counter: 2,
				pot: '400',
				turn_user_id: b.userId
			});
			expect((await listSessions(guildId))[0]).toMatchObject({
				status: 'BETTING',
				participantCount: 3
			});
			await run(b, sessionId, { operation: 'act', turn: '1:1', action: 'ALL_IN' });
			await run(c, sessionId, { operation: 'act', turn: '1:2', action: 'FOLD' });
			expect(await readRound(db, key)).toMatchObject({ status: 'BETTING_CLOSED', pot: '419' });
			await expect(
				run(c, sessionId, { operation: 'act', turn: '1:3', action: 'CALL' })
			).rejects.toThrow('state');
			await expect(
				run(b, sessionId, { operation: 'result', turn: '1:3', winners: [b.userId] })
			).rejects.toThrow('permission');
			await expect(
				run(a, sessionId, { operation: 'result', turn: '1:3', winners: [c.userId] })
			).rejects.toThrow('invalid');
			await run(a, sessionId, { operation: 'result', turn: '1:3', winners: [b.userId, a.userId] });
			const proposed = await sessionView(key, b.userId);
			expect(proposed.round).toMatchObject({ status: 'SETTLEMENT_PENDING', fee: '20' });
			expect(proposed.participants.map((p) => p.payout)).toEqual(['200', '199', null]);
			expect((await readPolicy(db, guildId)).totalSupply).toBe(20_119n);

			const settled = await Promise.allSettled([
				run(a, sessionId, { operation: 'settle', turn: '1:4' }),
				run(a, sessionId, { operation: 'settle', turn: '1:4' })
			]);
			expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
			expect(await readRound(db, key)).toMatchObject({ status: 'SETTLED', fee: '20', pot: '0' });
			expect((await readPolicy(db, guildId)).totalSupply).toBe(20_099n);
			const balances = await Promise.all(playerIds.map((id) => readWallet(db, guildId, id)));
			expect(balances).toEqual([10_000n, 199n, 9900n]);
			expect(await readDailyWager(db, guildId, a.userId)).toBe(200n);
			expect(await readDailyWager(db, guildId, b.userId)).toBe(119n);
			expect(await readDailyWager(db, guildId, c.userId)).toBe(100n);
		} finally {
			names.mockRestore();
		}
	},
	20_000
);

integration(
	'FIFO snapshots, cross-game limits, cross-midnight refunds and exact 64-bit values',
	async () => {
		const {
			db,
			guildId,
			actors: [a, b]
		} = await fixture();
		for (const player of [a, b])
			await adjustFluer(guildId, player.userId, a.userId, 9_007_199_254_740_993n);
		expect(await readWallet(db, guildId, a.userId)).toBe(9_007_199_254_740_993n);
		const one = await setupGame(a, [a, b], '450000', '1.5');
		const two = await setupGame(a, [a, b], '450000');
		const three = await setupGame(a, [a, b], '450000');
		try {
			setSystemTime(new Date('2026-12-01T14:59:59Z'));
			expect(getKoreanAttendanceDate()).toBe('2026-12-01');
			const results = await Promise.allSettled([one.start(), two.start(), three.start()]);
			expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(2);
			expect(await readDailyWager(db, guildId, a.userId)).toBe(900_000n);
			const games = [one, two, three];
			const first = games[results.findIndex((result) => result.status === 'fulfilled')];
			const failed = games[results.findIndex((result) => result.status === 'rejected')];
			const [unstarted] = await readSession(db, { guildId, sessionId: failed.sessionId });
			expect(unstarted.round_sequence).toBe(0);
			const key = { guildId, sessionId: first.sessionId, sequence: 1 };
			const [active] =
				await db`SELECT id FROM cbp_queue WHERE guild_id=${guildId} AND session_id=${first.sessionId}`;
			await expect(
				run(a, first.sessionId, {
					operation: 'queue-edit',
					version: 4,
					entryId: active.id,
					base: '100',
					multiplier: '3',
					maxCounter: 6
				})
			).rejects.toThrow('invalid');
			await run(a, first.sessionId, {
				operation: 'queue-add',
				version: 4,
				base: '100',
				multiplier: '3',
				maxCounter: 6
			});
			await run(a, first.sessionId, {
				operation: 'queue-add',
				version: 5,
				base: '200',
				multiplier: '2',
				maxCounter: 6
			});
			const [last] =
				await db`SELECT id FROM cbp_queue WHERE guild_id=${guildId} AND session_id=${first.sessionId} ORDER BY position DESC LIMIT 1`;
			await run(a, first.sessionId, {
				operation: 'queue-move',
				version: 6,
				entryId: last.id,
				position: 1
			});

			await expect(
				run(a, first.sessionId, { operation: 'act', turn: '1:0', action: 'JUMP' })
			).rejects.toThrow('wager-limit');
			setSystemTime(new Date('2026-12-01T15:00:01Z'));
			expect(getKoreanAttendanceDate()).toBe('2026-12-02');
			await run(a, first.sessionId, { operation: 'act', turn: '1:0', action: 'JUMP' });
			await run(b, first.sessionId, { operation: 'act', turn: '1:1', action: 'FOLD' });
			expect(await readRound(db, key)).toMatchObject({ status: 'BETTING_CLOSED' });
			const secondDayWager = await readDailyWager(db, guildId, a.userId);
			expect(secondDayWager === 225_000n || secondDayWager === 450_000n).toBe(true);
			await run(a, first.sessionId, { operation: 'cancel', turn: '1:2' });
			expect(await readDailyWager(db, guildId, a.userId)).toBe(0n);
			expect(await readDailyWager(db, guildId, a.userId, '2026-12-01')).toBe(450_000n);
			expect(await readDailyWager(db, guildId, b.userId, '2026-12-01')).toBe(450_000n);
			expect(await readWallet(db, guildId, a.userId)).toBe(9_007_199_254_290_993n);
			expect(await readWallet(db, guildId, b.userId)).toBe(9_007_199_254_290_993n);
			expect(await readRound(db, key)).toMatchObject({ status: 'CANCELLED', pot: '0', fee: '0' });
			const queue =
				await db`SELECT id FROM cbp_queue WHERE guild_id=${guildId} AND session_id=${first.sessionId} ORDER BY position`;
			expect(queue).toHaveLength(2);
			expect(queue[0].id).toBe(last.id);
		} finally {
			setSystemTime();
		}
	},
	20_000
);

integration(
	'all calls close betting and a short all-in respects the remaining daily limit',
	async () => {
		const {
			db,
			guildId,
			actors: [a, b]
		} = await fixture();
		for (const player of [a, b]) await adjustFluer(guildId, player.userId, a.userId, 10_000n);
		const normal = await setupGame(a, [a, b], '100', '1.5');
		await normal.start();
		await run(a, normal.sessionId, { operation: 'act', turn: '1:0', action: 'UP' });
		await run(b, normal.sessionId, { operation: 'act', turn: '1:1', action: 'CALL' });
		expect(
			await readRound(db, { guildId, sessionId: normal.sessionId, sequence: 1 })
		).toMatchObject({
			status: 'BETTING_CLOSED',
			pot: '240',
			counter: 1
		});
		expect(await readDailyWager(db, guildId, b.userId)).toBe(120n);
		expect(await readWallet(db, guildId, b.userId)).toBe(9_880n);

		const short = await setupGame(a, [a, b], '100', '2');
		await short.start();
		await run(a, short.sessionId, { operation: 'act', turn: '1:0', action: 'JUMP' });
		await db`UPDATE fluer_policy SET daily_wager_limit=230 WHERE guild_id=${guildId}`;
		await expect(
			run(b, short.sessionId, { operation: 'act', turn: '1:1', action: 'CALL' })
		).rejects.toThrow('wager-limit');
		await run(b, short.sessionId, { operation: 'act', turn: '1:1', action: 'ALL_IN' });
		expect(await readDailyWager(db, guildId, b.userId)).toBe(230n);
		expect(await readWallet(db, guildId, b.userId)).toBe(9_770n);
		expect(await readRound(db, { guildId, sessionId: short.sessionId, sequence: 1 })).toMatchObject(
			{
				status: 'BETTING_CLOSED',
				pot: '310'
			}
		);
	}
);

integration(
	'opens multiple betting stages in one hand and carries the pot, counter and player state',
	async () => {
		const {
			db,
			guildId,
			actors: [a, b, c]
		} = await fixture();
		const fourthId = `d-${guildId}`;
		await db`INSERT INTO users (id, username) VALUES (${fourthId}, ${fourthId})`;
		const d: Actor = { guildId, userId: fourthId, canManage: false };
		for (const player of [a, c, d]) await adjustFluer(guildId, player.userId, a.userId, 10_000n);
		await adjustFluer(guildId, b.userId, a.userId, 119n);

		const { sessionId, start } = await setupGame(a, [a, b, c, d]);
		const view = () => sessionView({ guildId, sessionId }, a.userId);
		const turn = async () => (await view()).round!.token;
		const act = async (actor: Actor, action: BettingAction) =>
			run(actor, sessionId, { operation: 'act', action, turn: await turn() });

		await start();
		await expect(run(a, sessionId, { operation: 'advance', turn: await turn() })).rejects.toThrow(
			'state'
		);
		for (const player of [a, b, c, d]) await act(player, 'CALL');
		const first = (await view()).round!;
		expect(first).toMatchObject({
			sequence: 1,
			stage: 1,
			canAdvance: true,
			counter: 0,
			pot: '400'
		});
		expect(personalButtons(await view(), 'ko', false)).toHaveLength(0);
		expect(personalButtons(await view(), 'ko', true)[0]?.toJSON().components[0]).toMatchObject({
			custom_id: `cbp:advance:${sessionId}:${first.token}`,
			label: '다음 베팅 단계 시작'
		});
		await expect(run(c, sessionId, { operation: 'advance', turn: first.token })).rejects.toThrow(
			'permission'
		);

		const advance = { operation: 'advance', turn: first.token } as const;
		const requestId = crypto.randomUUID();
		const attempts = await Promise.all([
			run(a, sessionId, advance, requestId),
			run(a, sessionId, advance, requestId)
		]);
		expect(attempts.sort()).toEqual([false, true]);
		expect((await view()).round).toMatchObject({
			sequence: 1,
			stage: 2,
			counter: 0,
			pot: '400',
			canAdvance: false
		});
		await expect(
			run(a, sessionId, { operation: 'act', action: 'CALL', turn: first.token })
		).rejects.toThrow('stale');

		await act(a, 'JUMP');
		await act(b, 'ALL_IN');
		await act(c, 'FOLD');
		await act(d, 'CALL');
		const second = (await view()).round!;
		expect(second).toMatchObject({ stage: 2, counter: 2, pot: '619', canAdvance: true });
		await run(a, sessionId, { operation: 'advance', turn: second.token });
		const third = await view();
		expect(third.round).toMatchObject({
			sequence: 1,
			stage: 3,
			counter: 2,
			pot: '619',
			turnUserId: a.userId
		});
		expect(
			third.participants.map((player) => [
				player.committed,
				player.folded,
				player.allIn,
				player.pending
			])
		).toEqual([
			['200', false, false, true],
			['119', false, true, false],
			['100', true, false, false],
			['200', false, false, true]
		]);
		await expect(act(c, 'CALL')).rejects.toThrow('turn');
		await act(a, 'UP');
		await act(d, 'CALL');
		expect((await view()).round).toMatchObject({
			stage: 3,
			counter: 3,
			pot: '779',
			canAdvance: true
		});

		await run(a, sessionId, { operation: 'advance', turn: await turn() });
		await act(a, 'CALL');
		await act(d, 'FOLD');
		expect((await view()).round).toMatchObject({
			stage: 4,
			counter: 3,
			pot: '779',
			canAdvance: false
		});
		await expect(run(a, sessionId, { operation: 'advance', turn: await turn() })).rejects.toThrow(
			'state'
		);
		await run(a, sessionId, { operation: 'result', turn: await turn(), winners: [b.userId] });
		await run(a, sessionId, { operation: 'settle', turn: await turn() });
		expect((await view()).round).toMatchObject({
			sequence: 1,
			stage: 4,
			status: 'SETTLED',
			fee: '38'
		});
		expect(await readWallet(db, guildId, b.userId)).toBe(741n);
		expect(
			await Promise.all([a, b, c, d].map((player) => readDailyWager(db, guildId, player.userId)))
		).toEqual([280n, 119n, 100n, 280n]);
	},
	20_000
);

integration(
	'starts successive rounds from the queue or the last condition with fresh rosters',
	async () => {
		const {
			db,
			guildId,
			actors: [a, b, c]
		} = await fixture();
		for (const player of [a, b, c]) await adjustFluer(guildId, player.userId, a.userId, 10_000n);

		const sessionId = await createSession(a, 'Several rounds', crypto.randomUUID());
		const key = { guildId, sessionId };
		const view = () => sessionView(key, a.userId);
		const move = (actor: Actor, mutation: Mutation) => run(actor, sessionId, mutation);
		const optIn = async (sequence: number, players: Actor[]) => {
			for (const player of players) await move(player, { operation: 'join', sequence });
		};
		const startInput = async (players: Actor[]): Promise<Mutation> => ({
			operation: 'start',
			version: (await view()).version,
			eligibleUserIds: players.map((player) => player.userId)
		});
		const queue = async (base: string, multiplier: string, maxCounter: number) =>
			move(a, {
				operation: 'queue-add',
				version: (await view()).version,
				base,
				multiplier,
				maxCounter
			});

		await optIn(0, [a, b]);
		expect((await view()).upcoming).toBeNull();
		await expect(move(a, await startInput([a, b]))).rejects.toThrow('lobby');
		await queue('100', '3', 2);
		await queue('250', '1.5', 4);
		await move(a, await startInput([a, b]));
		await move(a, { operation: 'act', action: 'JUMP', turn: '1:0' });
		await move(b, { operation: 'act', action: 'CALL', turn: '1:1' });
		await move(a, { operation: 'result', winners: [a.userId], turn: '1:2' });
		await move(a, { operation: 'settle', turn: '1:3' });
		expect((await view()).upcoming).toEqual({
			sequence: 2,
			reusesCondition: false,
			condition: { baseAmount: '250', multiplier: '1.5', upMultiplier: '1.2', maxCounter: 4 }
		});
		expect((await view()).lobby).toHaveLength(0);
		await expect(move(a, await startInput([a, b]))).rejects.toThrow('lobby');

		await optIn(1, [a, c]);
		await move(a, await startInput([a, c]));
		let current = await view();
		expect(current.round).toMatchObject({ sequence: 2, counter: 0, pot: '500', token: '2:0' });
		expect(current.participants.map((player) => player.userId)).toEqual([a.userId, c.userId]);
		expect(current.queue).toHaveLength(0);
		expect(current.upcoming).toEqual({
			sequence: 3,
			reusesCondition: true,
			condition: { baseAmount: '250', multiplier: '1.5', upMultiplier: '1.2', maxCounter: 4 }
		});
		expect(current.pastRounds).toHaveLength(1);
		expect(current.pastRounds[0]).toMatchObject({
			sequence: 1,
			status: 'SETTLED',
			grossPot: '600'
		});
		await expect(move(b, { operation: 'act', action: 'CALL', turn: '1:1' })).rejects.toThrow(
			'stale'
		);

		await move(a, { operation: 'act', action: 'CALL', turn: '2:0' });
		await move(c, { operation: 'act', action: 'FOLD', turn: '2:1' });
		await move(a, { operation: 'cancel', turn: '2:2' });
		current = await view();
		expect(current.round?.status).toBe('CANCELLED');
		expect(current.upcoming).toMatchObject({ sequence: 3, reusesCondition: true });
		expect((await listSessions(guildId))[0]).toMatchObject({
			status: 'WAITING',
			sequence: 3,
			condition: { baseAmount: '250' }
		});
		expect(await readDailyWager(db, guildId, c.userId)).toBe(0n);

		await optIn(2, [a, b]);
		const request = crypto.randomUUID();
		const startThird = await startInput([a, b]);
		const outcomes = await Promise.all([
			run(a, sessionId, startThird, request),
			run(a, sessionId, startThird, request)
		]);
		expect(outcomes.sort()).toEqual([false, true]);
		current = await view();
		expect(current.round).toMatchObject({
			sequence: 3,
			counter: 0,
			pot: '500',
			condition: { baseAmount: '250', multiplier: '1.5', upMultiplier: '1.2', maxCounter: 4 }
		});
		expect(current.pastRounds.map((past) => [past.sequence, past.status, past.grossPot])).toEqual([
			[2, 'CANCELLED', '500'],
			[1, 'SETTLED', '600']
		]);
		expect(await readDailyWager(db, guildId, a.userId)).toBe(550n);

		await queue('80', '2', 5);
		expect((await view()).upcoming).toMatchObject({
			sequence: 4,
			reusesCondition: false,
			condition: { baseAmount: '80', multiplier: '2', maxCounter: 5 }
		});
		await move(a, { operation: 'act', action: 'FOLD', turn: '3:0' });
		await move(a, { operation: 'result', winners: [b.userId], turn: '3:1' });
		await move(a, { operation: 'settle', turn: '3:2' });
		await optIn(3, [b, c]);
		await move(a, await startInput([b, c]));
		current = await view();
		expect(current.round).toMatchObject({
			sequence: 4,
			counter: 0,
			pot: '160',
			condition: { baseAmount: '80' }
		});
		expect(current.upcoming).toMatchObject({ sequence: 5, reusesCondition: true });
	},
	20_000
);

integration(
	'legacy cutover backs up records, returns only open stakes and remaining house escrow, and is repeatable',
	async () => {
		const {
			db,
			guildId,
			playerIds: [a, b]
		} = await fixture();
		// The guarded fixture schema may be reused between runs.
		await db`DELETE FROM cbp_migrations WHERE name='legacy-tokun-betting-v1'`;
		await adjustBalance(guildId, a, '4.00', 'mint');
		await adjustBalance(guildId, b, '3.00', 'mint');
		const open =
			await db`INSERT INTO betting_pools (guild_id, owner_id, title, house_balance) VALUES (${guildId}, ${a}, 'Open', '1.20')`;
		const closed =
			await db`INSERT INTO betting_pools (guild_id, owner_id, title, house_balance, status) VALUES (${guildId}, ${a}, 'Closed', '0.80', 'settled')`;
		const ids = [String(open.lastInsertRowid), String(closed.lastInsertRowid)];
		await db`INSERT INTO betting_entries (pool_id, user_id, amount) VALUES (${ids[0]}, ${b}, '2.50'), (${ids[1]}, ${b}, '8.00')`;
		await db`INSERT INTO transactions (guild_id, sender_id, amount, transaction_type, betting_pool_id) VALUES (${guildId}, ${b}, '2.50', 'bet_stake', ${ids[0]})`;
		const supply = await getTotalSupply(guildId);
		await expect(
			createSession({ guildId, userId: a, canManage: false }, 'Wait', crypto.randomUUID())
		).rejects.toThrow('maintenance');
		expect(await migrateLegacyBetting()).toEqual({ pools: 2, refunds: 3 });
		expect(await migrateLegacyBetting()).toEqual({ pools: 0, refunds: 0 });
		expect(await getOrCreateBalance(guildId, a)).toBe('6.00');
		expect(await getOrCreateBalance(guildId, b)).toBe('5.50');
		expect(await getTotalSupply(guildId)).toBe(supply);
		expect(await db`SELECT id FROM cbp_legacy_pools WHERE guild_id=${guildId}`).toHaveLength(2);
		expect(await db`SELECT id FROM cbp_legacy_tokun_ledger WHERE guild_id=${guildId}`).toHaveLength(
			1
		);
		expect(
			await db`SELECT tokun_transaction_id FROM cbp_legacy_refund_audit WHERE guild_id=${guildId}`
		).toHaveLength(3);
		expect(await db`SELECT id FROM transactions WHERE guild_id=${guildId}`).toHaveLength(6);
		expect(await db`SELECT id FROM betting_pools WHERE guild_id=${guildId}`).toHaveLength(0);
	},
	20_000
);

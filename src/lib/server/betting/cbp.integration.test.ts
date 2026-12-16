import { dealerAction, dealerView, mutateDealer } from './dealer';
import type { Reservation } from '../../economy/betting-reservations';
import { afterAll, expect, setSystemTime, spyOn, test } from 'bun:test';
import { closeDB, getDB } from '../db';
import { adjustBalance, getOrCreateBalance, getTotalSupply } from '../db/accounts';
import { claimAttendance } from '../db/attendance';
import { getKoreanAttendanceDate } from '../economy/korean-date';
import {
	confirmFluerPurchase,
	createFluerQuote,
	setFluerPurchaseLotPrice
} from '../economy/fluer/purchase';
import { MAX_FLUER } from '../economy/fluer/units';
import { transferFluer } from '../economy/fluer/transfer';
import { adjustFluer, readPolicy, readWallet } from '../economy/fluer/wallet';
import { notifyBettingParticipants } from './discord-notifications';
import { publicDashboard } from './discord-dashboard';
import { readDiscordContext, selectDiscordContext } from './discord-context';
import { migrateLegacyBetting } from './legacy-migration';
import {
	createSession,
	expireTurn,
	mutateSession,
	playReservedTurn,
	type Actor,
	type Mutation
} from './service';
import { fluerOverview, listPastSessions, listSessions, sessionView } from './view';
import {
	DEFAULT_CURRENCY_UNIT,
	setCurrencyUnit,
	setNotificationChannel
} from '../db/guild-settings';
import { readDailyWager, readRound, type RoundKey } from './storage';

const integration = process.env.RUN_CBP_DB_TESTS === '1' ? test : test.skip;

integration('dealer collateral, conditional refunds, retries, net burns and closure', async () => {
	const {
		db,
		guildId,
		actors: [owner, a, b]
	} = await fixture();
	for (const actor of [owner, a, b]) await adjustFluer(guildId, actor.userId, owner.userId, 3000n);
	let id = 'new';
	const act = (actor: Actor, op: string, amount = '', slot = 0, request = crypto.randomUUID()) => {
		const form = new FormData();
		const design = {
			title: 'coin',
			manual: false,
			outcomes: ['A', 'B'],
			slots: ['WL', 'LW'].map((rules, i) => ({ name: String(i), rules, odds: '2', color: '' })),
			image: '',
			areas: []
		};
		for (const [k, v] of Object.entries({
			op,
			request,
			amount,
			slot: String(slot),
			seq: op === 'start' ? '0' : '1',
			design: JSON.stringify(design),
			result: 'A'
		}))
			form.set(k, v);
		return dealerAction(actor, id, form);
	};
	id = await act(owner, 'create', '1000');
	await act(owner, 'start');
	const key = crypto.randomUUID();
	await Promise.all([act(a, 'bet', '1000', 0, key), act(a, 'bet', '1000', 0, key)]);
	await act(b, 'bet', '1000', 1);
	await act(a, 'bet', '1000');
	await expect(act(b, 'undo', '', 1)).rejects.toThrow('지급 보장');
	await act(a, 'undo');
	expect(await readWallet(db, guildId, a.userId)).toBe(3000n);
	await act(a, 'bet', '500');
	await act(owner, 'close');
	await expect(act(a, 'undo')).rejects.toThrow();
	await act(owner, 'settle');
	await expect(act(owner, 'settle')).rejects.toThrow();
	await act(owner, 'end');
	const played = id;
	id = 'new';
	id = await act(owner, 'create', '100');
	const end = new FormData();
	end.set('op', 'end');
	end.set('seq', '0');
	end.set('request', crypto.randomUUID());
	await dealerAction(owner, id, end);
	expect((await listPastSessions(guildId, 1)).games).toMatchObject([
		{ id: played, dealer: true, roundCount: 1 }
	]);
	expect(await readWallet(db, guildId, a.userId)).toBe(3425n);
	expect(await readWallet(db, guildId, b.userId)).toBe(2000n);
	expect(await readWallet(db, guildId, owner.userId)).toBe(3425n);
	expect((await readPolicy(db, guildId)).totalBurned).toBe(150n);
});

integration('private dealer wagers support stake changes and individual results', async () => {
	const {
		db,
		guildId,
		actors: [owner, a, b]
	} = await fixture();
	for (const actor of [owner, a, b]) await adjustFluer(guildId, actor.userId, owner.userId, 1000n);
	let id = 'new';
	let seq = '0';
	const act = (actor: Actor, op: string, fields: Record<string, string> = {}) => {
		const form = new FormData();
		for (const [k, v] of Object.entries({
			op,
			request: crypto.randomUUID(),
			seq,
			slot: '0',
			...fields
		}))
			form.set(k, v);
		return mutateDealer(actor, id, form);
	};
	const design = {
		title: 'Blackjack',
		manual: true,
		privateWagers: true,
		outcomes: [],
		slots: [{ name: 'Hand', odds: '2', rules: '', color: '' }],
		image: '',
		areas: []
	};
	id = (await act(owner, 'create', { amount: '300', design: JSON.stringify(design) })).id;
	await act(owner, 'individual-results', { amount: 'on' });
	await act(owner, 'start');
	seq = '1';
	try {
		setSystemTime(new Date('2026-12-15T14:58:00Z'));
		const bet = await act(a, 'bet', { amount: '100' });
		expect(bet.slotUpdate).toBeUndefined();
		expect(bet.audience).toEqual([owner.userId, a.userId]);
		await act(b, 'bet', { amount: '50' });
		await expect(act(a, 'propose-change', { before: '100', amount: '200' })).rejects.toThrow();
		await act(owner, 'close');
		await expect(act(owner, 'privacy', { amount: 'public' })).rejects.toThrow();

		const change = crypto.randomUUID();
		await act(a, 'propose-change', { request: change, before: '100', amount: '200' });
		expect(await readWallet(db, guildId, a.userId)).toBe(900n);
		const bView = (await dealerView(b, id))!;
		expect(bView.r.bets.map((bet) => bet.user)).toEqual([b.userId]);
		expect(bView.r.wagerChanges).toEqual([]);
		expect(bView.events.map((event) => event.user)).toEqual([b.userId]);
		expect(bView.r.reserve).toBe('0');
		expect((await dealerView(owner, id))?.r.wagerChanges?.[0].id).toBe(change);
		await expect(act(a, 'approve-change', { change })).rejects.toThrow();
		await expect(act({ ...b, canManage: true }, 'approve-change', { change })).rejects.toThrow();

		setSystemTime(new Date('2026-12-15T15:01:00Z'));
		const approval = crypto.randomUUID();
		await Promise.all([
			act(owner, 'approve-change', { change, request: approval }),
			act(owner, 'approve-change', { change, request: approval })
		]);
		expect(await readWallet(db, guildId, a.userId)).toBe(800n);
		expect(await readDailyWager(db, guildId, a.userId, '2026-12-16')).toBe(100n);
		expect(
			(await dealerView(a, id))?.events.some(
				(e) => e.operation === 'approve-change' && e.amount === '200'
			)
		).toBe(true);

		const excessive = crypto.randomUUID();
		await act(owner, 'propose-change', {
			request: excessive,
			player: a.userId,
			before: '200',
			amount: '300'
		});
		await expect(act(a, 'approve-change', { change: excessive })).rejects.toThrow('지급 한도');
		expect(await readWallet(db, guildId, a.userId)).toBe(800n);
		await act(a, 'cancel-change', { change: excessive });

		const reduction = crypto.randomUUID();
		await act(owner, 'propose-change', {
			request: reduction,
			player: a.userId,
			before: '200',
			amount: '90'
		});
		await act(a, 'approve-change', { change: reduction });
		expect(await readWallet(db, guildId, a.userId)).toBe(910n);
		expect(await readDailyWager(db, guildId, a.userId, '2026-12-15')).toBe(90n);
		expect(await readDailyWager(db, guildId, a.userId, '2026-12-16')).toBe(0n);
		await expect(act(owner, 'individual-results', { amount: 'off' })).rejects.toThrow();
		await expect(
			act(owner, 'settle', {
				playerResults: JSON.stringify({ [a.userId]: 'W' })
			})
		).rejects.toThrow('모든 참가자');
		await act(owner, 'settle', {
			playerResults: JSON.stringify({ [a.userId]: 'W', [b.userId]: 'R' })
		});
		expect(await readWallet(db, guildId, a.userId)).toBe(1077n);
		expect(await readWallet(db, guildId, b.userId)).toBe(1000n);
		expect((await dealerView(a, id))?.r.playerResults).toEqual({ [a.userId]: 'W' });
		expect((await dealerView(owner, id))?.r.playerResults).toEqual({
			[a.userId]: 'W',
			[b.userId]: 'R'
		});
		await act(owner, 'privacy', { amount: 'public' });
		await act(owner, 'individual-results', { amount: 'off' });
		await act(owner, 'start');
		expect((await dealerView(b, id))?.r.individualResults).toBe(false);
		const history = (await dealerView(b, id))?.history[0];
		expect(history?.privateWagers).toBe(true);
		expect(history?.individualResults).toBe(true);
		expect(history?.playerResults).toEqual({ [b.userId]: 'R' });
		expect(history?.bets.map((bet) => bet.user)).toEqual([b.userId]);
	} finally {
		setSystemTime();
	}
});

afterAll(closeDB);

async function fixture(discordIds = false) {
	if (process.env.DB_NAME !== 'mountain_cbp_test' || process.env.DB_HOST !== '127.0.0.1')
		throw new Error('CBP tests need the isolated loopback mountain_cbp_test database.');
	const db = await getDB();
	const id = crypto.randomUUID();
	const guildId = `test-${id}`;
	const playerIds = ['a', 'b', 'c'].map((name, index) =>
		discordIds
			? String(800_000_000_000_000_000n + BigInt(`0x${id.slice(-12)}`) * 10n + BigInt(index))
			: `${name}-${id}`
	);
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

integration('guild purchase prices charge exactly and expire outstanding quotes', async () => {
	const {
		db,
		guildId,
		playerIds: [buyer]
	} = await fixture();
	const otherGuildId = `other-${guildId}`;
	await adjustBalance(guildId, buyer, '5.00', 'mint');
	const completed = await createFluerQuote(guildId, buyer);
	await confirmFluerPurchase(guildId, buyer, completed.id);
	const old = await createFluerQuote(guildId, buyer);
	const other = await createFluerQuote(otherGuildId, buyer);

	await expect(setFluerPurchaseLotPrice(guildId, '0.001')).rejects.toThrow('range');
	await setFluerPurchaseLotPrice(guildId, '1.23');
	await expect(confirmFluerPurchase(guildId, buyer, old.id)).rejects.toThrow('quote');
	expect(await confirmFluerPurchase(guildId, buyer, completed.id)).toEqual({
		quantity: '10000',
		price: '0.20'
	});
	expect(await fluerOverview(otherGuildId, buyer)).toMatchObject({ purchasePrice: other.price });
	expect(await fluerOverview(guildId, buyer)).toMatchObject({ purchasePrice: '1.23' });
	const quote = await createFluerQuote(guildId, buyer);
	await setFluerPurchaseLotPrice(guildId, '1.23');
	expect(await confirmFluerPurchase(guildId, buyer, quote.id)).toEqual({
		quantity: '10000',
		price: '1.23'
	});
	expect(await getOrCreateBalance(guildId, buyer)).toBe('3.57');
	expect(await readWallet(db, guildId, buyer)).toBe(20_000n);
});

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
		expect(await readWallet(db, guildId, a)).toBe(0n);
		expect(await getOrCreateBalance(guildId, a)).toBe('1.00');

		expect(await fluerOverview(guildId, a)).toMatchObject({
			currencyUnit: DEFAULT_CURRENCY_UNIT,
			totalSupply: '0'
		});
		await setCurrencyUnit(guildId, '산코인');
		expect(await fluerOverview(guildId, a)).toMatchObject({
			currencyUnit: '산코인',
			purchasePrice: '0.20'
		});
		const quote = await createFluerQuote(guildId, a);
		expect(quote).toMatchObject({ quantity: '10000', price: '0.20' });
		const receipts = await Promise.all(
			Array.from({ length: 4 }, () => confirmFluerPurchase(guildId, a, quote.id))
		);
		expect(receipts).toEqual(Array(4).fill({ quantity: '10000', price: '0.20' }));
		expect(await readWallet(db, guildId, a)).toBe(10_000n);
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
		expect(await readWallet(db, guildId, c)).toBe(10_000n);
		expect(await getOrCreateBalance(guildId, c)).toBe('1.80');

		const supply = await readPolicy(db, guildId);
		const transferId = crypto.randomUUID();
		await Promise.all([
			transferFluer(guildId, a, b, '9000', transferId),
			transferFluer(guildId, a, b, '9000', transferId)
		]);
		expect(await readWallet(db, guildId, a)).toBe(1_000n);
		expect(await readWallet(db, guildId, b)).toBe(9_000n);
		expect((await readPolicy(db, guildId)).totalSupply).toBe(supply.totalSupply);
		expect(await getOrCreateBalance(guildId, b)).toBe('0.00');
		await expect(transferFluer(guildId, b, a, '1.5', crypto.randomUUID())).rejects.toThrow();
		await db`UPDATE fluer_policy SET daily_purchase_limit=NULL WHERE guild_id=${guildId}`;
		await adjustFluer(guildId, b, a, MAX_FLUER - supply.totalSupply - 5_000n);
		const overflowing = await createFluerQuote(guildId, c);
		await expect(confirmFluerPurchase(guildId, c, overflowing.id)).rejects.toThrow('range');
		expect(await getOrCreateBalance(guildId, c)).toBe('1.80');
		expect(await readWallet(db, guildId, c)).toBe(10_000n);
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
			expect(beforeReboot.participants.map((player) => player.balance)).toEqual([
				'9800',
				'19',
				'9900'
			]);
			expect((await sessionView(key)).participants.every((player) => player.balance === null)).toBe(
				true
			);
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
			expect((await readPolicy(db, guildId)).totalSupply).toBe(20_119n);

			const result: Mutation = { operation: 'result', turn: '1:3', winners: [b.userId, a.userId] };
			const settled = await Promise.allSettled([
				run(a, sessionId, result),
				run(a, sessionId, result)
			]);
			expect(settled.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
			const finalized = await sessionView(key, b.userId);
			expect(finalized.round).toMatchObject({ status: 'SETTLED', fee: '62' });
			expect(finalized.participants.map((p) => p.payout)).toEqual(['179', '178', null]);
			expect(await readRound(db, key)).toMatchObject({ status: 'SETTLED', fee: '62', pot: '0' });
			expect((await readPolicy(db, guildId)).totalSupply).toBe(20_057n);
			const balances = await Promise.all(playerIds.map((id) => readWallet(db, guildId, id)));
			expect(balances).toEqual([9979n, 178n, 9900n]);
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
	'FIFO snapshots, uncapped cross-game wagers, cross-midnight refunds and exact 64-bit values',
	async () => {
		const {
			db,
			guildId,
			actors: [a, b]
		} = await fixture();
		for (const player of [a, b])
			await adjustFluer(guildId, player.userId, a.userId, 9_007_199_254_740_993n);
		expect(await readWallet(db, guildId, a.userId)).toBe(9_007_199_254_740_993n);
		const first = await setupGame(a, [a, b], '450000', '1.5');
		const two = await setupGame(a, [a, b], '450000');
		const three = await setupGame(a, [a, b], '450000');
		try {
			setSystemTime(new Date('2026-12-01T14:59:59Z'));
			expect(getKoreanAttendanceDate()).toBe('2026-12-01');
			await Promise.all([first.start(), two.start(), three.start()]);
			expect(await readDailyWager(db, guildId, a.userId)).toBe(1_350_000n);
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

			setSystemTime(new Date('2026-12-01T15:00:01Z'));
			expect(getKoreanAttendanceDate()).toBe('2026-12-02');
			await run(a, first.sessionId, { operation: 'act', turn: '1:0', action: 'JUMP' });
			expect(await readDailyWager(db, guildId, a.userId)).toBe(225_000n);
			await run(a, first.sessionId, { operation: 'cancel', turn: '1:1' });
			expect(await readDailyWager(db, guildId, a.userId)).toBe(0n);
			expect(await readDailyWager(db, guildId, a.userId, '2026-12-01')).toBe(900_000n);
			expect(await readDailyWager(db, guildId, b.userId, '2026-12-01')).toBe(900_000n);
			expect(await readWallet(db, guildId, a.userId)).toBe(9_007_199_253_840_993n);
			expect(await readWallet(db, guildId, b.userId)).toBe(9_007_199_253_840_993n);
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
	'matching calls advance betting and a short all-in uses the remaining wallet balance',
	async () => {
		const {
			db,
			guildId,
			actors: [a, b]
		} = await fixture();
		await adjustFluer(guildId, a.userId, a.userId, 10_000n);
		await adjustFluer(guildId, b.userId, a.userId, 230n);
		const normal = await setupGame(a, [a, b], '100', '1.5');
		await normal.start();
		const key = { guildId, sessionId: normal.sessionId };
		expect((await sessionView(key)).round?.allCalled).toBe(false);
		await run(a, normal.sessionId, { operation: 'act', turn: '1:0', action: 'UP' });
		await run(b, normal.sessionId, { operation: 'act', turn: '1:1', action: 'CALL' });
		expect(
			await readRound(db, { guildId, sessionId: normal.sessionId, sequence: 1 })
		).toMatchObject({
			status: 'BETTING',
			pot: '240',
			counter: 1
		});
		const matched = await sessionView(key);
		expect(matched.round?.allCalled).toBe(true);
		expect(matched.round?.agreementEventId).toBe(
			matched.events.find((event) => event.action === 'CALL')?.id
		);
		expect(publicDashboard(guildId, matched, 'ko').content).toContain('전원 콜');
		expect(await readDailyWager(db, guildId, b.userId)).toBe(120n);
		expect(await readWallet(db, guildId, b.userId)).toBe(110n);

		const short = await setupGame(a, [a, b], '100', '2');
		await short.start();
		await run(a, short.sessionId, { operation: 'act', turn: '1:0', action: 'JUMP' });
		await expect(
			run(b, short.sessionId, { operation: 'act', turn: '1:1', action: 'CALL' })
		).rejects.toThrow('balance');
		await run(b, short.sessionId, { operation: 'act', turn: '1:1', action: 'ALL_IN' });
		expect(await readDailyWager(db, guildId, b.userId)).toBe(230n);
		expect(await readWallet(db, guildId, b.userId)).toBe(0n);
		expect(await readRound(db, { guildId, sessionId: short.sessionId, sequence: 1 })).toMatchObject(
			{
				status: 'BETTING_CLOSED',
				pot: '310'
			}
		);
	}
);

integration(
	'advances beyond four stages automatically and permanently closes a settled game',
	async () => {
		const {
			db,
			guildId,
			actors: [a, b]
		} = await fixture();
		for (const player of [a, b]) await adjustFluer(guildId, player.userId, a.userId, 10_000n);
		const { sessionId, start } = await setupGame(a, [a, b]);
		const view = () => sessionView({ guildId, sessionId }, a.userId);
		await selectDiscordContext(guildId, a.userId, sessionId);
		await selectDiscordContext(guildId, a.userId, sessionId);
		expect(await readDiscordContext(guildId, a.userId)).toBe(sessionId);
		expect(await readDiscordContext(guildId, b.userId)).toBeNull();
		await start();
		await expect(
			run(a, sessionId, { operation: 'end', version: (await view()).version })
		).rejects.toThrow('state');
		const act = async (player: Actor, action: 'CALL' | 'UP') =>
			run(player, sessionId, { operation: 'act', action, turn: (await view()).round!.token });
		await act(a, 'CALL');
		await act(b, 'UP');
		await run(b, sessionId, { operation: 'reserve', sequence: 1, stage: 1, action: 'JUMP' });
		await act(a, 'CALL');
		const fresh = await sessionView({ guildId, sessionId }, b.userId);
		expect(fresh.personal?.reservedAction).toBeNull();
		expect(await playReservedTurn({ guildId, sessionId, sequence: 1 }, b.userId, 4)).toBe(false);
		await expect(
			run(a, sessionId, { operation: 'reserve', sequence: 1, stage: 1, action: 'CALL', ceiling: 6 })
		).rejects.toThrow('stale');
		for (let stage = 2; stage <= 6; stage++) {
			expect((await view()).round).toMatchObject({
				stage,
				status: 'BETTING',
				pot: '280',
				turnUserId: b.userId
			});
			await act(b, 'CALL');
			await act(a, 'CALL');
		}
		expect((await view()).round).toMatchObject({
			stage: 7,
			status: 'BETTING',
			pot: '280',
			turnUserId: b.userId
		});
		await run(a, sessionId, { operation: 'finish', turn: (await view()).round!.token });
		const closed = (await view()).round!;
		expect(closed).toMatchObject({ canReopen: true, turnUserId: null, turnDeadline: null });
		await expect(run(b, sessionId, { operation: 'reopen', turn: closed.token })).rejects.toThrow(
			'permission'
		);
		await run(a, sessionId, { operation: 'reopen', turn: closed.token });
		const opened = (await view()).round!;
		expect(opened).toMatchObject({
			status: 'BETTING',
			stage: 7,
			pot: '280',
			counter: 1,
			turnUserId: b.userId,
			canReopen: false
		});
		expect(opened.turnDeadline).toBeGreaterThan(Date.now());
		await expect(run(a, sessionId, { operation: 'reopen', turn: closed.token })).rejects.toThrow(
			'stale'
		);
		await act(b, 'CALL');
		await run(a, sessionId, { operation: 'finish', turn: (await view()).round!.token });
		await run(a, sessionId, {
			operation: 'result',
			winners: [a.userId],
			turn: (await view()).round!.token
		});
		await expect(
			run(a, sessionId, { operation: 'reopen', turn: (await view()).round!.token })
		).rejects.toThrow('state');
		await expect(
			run(b, sessionId, { operation: 'end', version: (await view()).version })
		).rejects.toThrow('permission');
		await run(a, sessionId, { operation: 'end', version: (await view()).version });
		expect(await view()).toMatchObject({
			ended: true,
			upcoming: null,
			round: { status: 'SETTLED' }
		});
		expect(await readDiscordContext(guildId, a.userId)).toBeNull();
		await expect(selectDiscordContext(guildId, a.userId, sessionId)).rejects.toThrow('not-found');
		expect(await listSessions(guildId)).toHaveLength(0);
		const emptyGame = await createSession(a, 'Unplayed', crypto.randomUUID());
		await run(a, emptyGame, { operation: 'end', version: 0 });
		const endedAt = '2026-12-01T15:30:00.000Z';
		const endedEpoch = Date.parse(endedAt) / 1000;
		await db`UPDATE cbp_sessions SET ended_at=FROM_UNIXTIME(${endedEpoch})
			WHERE guild_id=${guildId} AND id=${sessionId}`;
		expect(await listPastSessions(guildId, 1)).toMatchObject({
			hasNext: false,
			games: [{ id: sessionId, roundCount: 1, endedAt }]
		});
		expect((await listPastSessions(guildId, 2)).games).toEqual([]);
		await expect(run(a, sessionId, { operation: 'join', sequence: 1 })).rejects.toThrow('state');
		expect(await readDailyWager(db, guildId, b.userId)).toBe(140n);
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
		expect((await view()).gameParticipants).toEqual([]);
		expect((await view()).upcoming).toBeNull();
		await expect(move(a, await startInput([a, b]))).rejects.toThrow('lobby');
		await queue('100', '3', 2);
		await queue('250', '1.5', 4);
		await move(a, await startInput([a, b]));
		await move(a, { operation: 'act', action: 'JUMP', turn: '1:0' });
		await move(b, { operation: 'act', action: 'CALL', turn: '1:1' });
		for (let stage = 2; stage <= 6; stage++) {
			for (const player of [a, b])
				await move(player, { operation: 'act', action: 'CALL', turn: (await view()).round!.token });
		}
		await move(a, { operation: 'finish', turn: (await view()).round!.token });
		await move(a, { operation: 'result', winners: [a.userId], turn: (await view()).round!.token });
		expect((await view()).upcoming).toEqual({
			sequence: 2,
			reusesCondition: false,
			condition: { baseAmount: '250', multiplier: '1.5', upMultiplier: '1.2', maxCounter: 4 }
		});
		expect((await view()).lobby.map((member) => member.userId).sort()).toEqual(
			[a.userId, b.userId].sort()
		);
		expect(await readDailyWager(db, guildId, a.userId)).toBe(300n);
		await move(b, { operation: 'leave', sequence: 1 });
		await optIn(1, [c]);
		await move(a, await startInput([a, c]));
		let current = await view();
		expect(current.round).toMatchObject({
			sequence: 2,
			counter: 0,
			pot: '500',
			token: '2:0',
			turnUserId: c.userId
		});
		expect(current.participants.map((player) => player.userId)).toEqual([a.userId, c.userId]);
		expect(current.gameParticipants.map((player) => player.userId)).toEqual([
			a.userId,
			b.userId,
			c.userId
		]);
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
			grossPot: '600',
			payouts: [{ userId: a.userId, amount: '510' }]
		});
		await expect(move(b, { operation: 'act', action: 'CALL', turn: '1:1' })).rejects.toThrow(
			'stale'
		);

		await move(a, { operation: 'cancel', turn: '2:0' });
		current = await view();
		expect(current.round?.status).toBe('CANCELLED');
		expect(current.upcoming).toMatchObject({ sequence: 3, reusesCondition: true });
		expect((await listSessions(guildId))[0]).toMatchObject({
			status: 'WAITING',
			sequence: 3,
			condition: { baseAmount: '250' }
		});
		expect(await readDailyWager(db, guildId, c.userId)).toBe(0n);

		expect(current.lobby.map((member) => member.userId)).toContain(c.userId);
		await move(c, { operation: 'leave', sequence: 2 });
		await optIn(2, [b]);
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
			turnUserId: a.userId,
			counter: 0,
			pot: '500',
			condition: { baseAmount: '250', multiplier: '1.5', upMultiplier: '1.2', maxCounter: 4 }
		});
		expect(current.pastRounds.map((past) => [past.sequence, past.status, past.grossPot])).toEqual([
			[2, 'CANCELLED', '500'],
			[1, 'SETTLED', '600']
		]);
		expect(current.pastRounds[0].payouts).toEqual([]);
		expect(await readDailyWager(db, guildId, a.userId)).toBe(550n);

		await queue('80', '2', 5);
		expect((await view()).upcoming).toMatchObject({
			sequence: 4,
			reusesCondition: false,
			condition: { baseAmount: '80', multiplier: '2', maxCounter: 5 }
		});
		const fold: Mutation = { operation: 'act', action: 'FOLD', turn: '3:0' };
		const foldRequest = crypto.randomUUID();
		const folds = await Promise.all([
			run(a, sessionId, fold, foldRequest),
			run(a, sessionId, fold, foldRequest)
		]);
		expect(folds.sort()).toEqual([false, true]);
		current = await view();
		expect(current.round).toMatchObject({ status: 'SETTLED', pot: '0', fee: '75' });
		expect(current.participants.find((p) => p.userId === b.userId)?.payout).toBe('425');
		expect(await readDailyWager(db, guildId, a.userId)).toBe(550n);
		await move(a, { operation: 'leave', sequence: 3 });
		await optIn(3, [c]);
		await move(a, await startInput([b, c]));
		current = await view();
		expect(current.round).toMatchObject({
			sequence: 4,
			turnUserId: b.userId,
			counter: 0,
			pot: '160',
			condition: { baseAmount: '80' }
		});
		expect(current.upcoming).toMatchObject({ sequence: 5, reusesCondition: true });
	},
	20_000
);

integration(
	'expires persistent turn deadlines once and settles the last remaining player',
	async () => {
		const {
			db,
			guildId,
			actors: [a, b, c]
		} = await fixture();
		for (const player of [a, b, c]) await adjustFluer(guildId, player.userId, a.userId, 1000n);
		const { sessionId, start } = await setupGame(a, [a, b, c]);
		const key = { guildId, sessionId, sequence: 1 };
		await start();
		expect(await expireTurn(key, a.userId, 0)).toBe(false);
		await db`UPDATE cbp_rounds SET turn_deadline_at=CURRENT_TIMESTAMP(3) - INTERVAL 1 SECOND
			WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=1`;
		await closeDB();
		await expect(
			run(a, sessionId, { operation: 'act', action: 'CALL', turn: '1:0' })
		).rejects.toThrow('timeout');
		const outcomes = await Promise.allSettled([
			expireTurn(key, a.userId, 0),
			expireTurn(key, a.userId, 0)
		]);
		expect(outcomes.filter((result) => result.status === 'fulfilled')).toEqual([
			{ status: 'fulfilled', value: true }
		]);
		const afterFirst = await sessionView(key);
		expect(afterFirst.round).toMatchObject({ status: 'BETTING', turnUserId: b.userId });
		expect(afterFirst.events[0].action).toBe('TIMEOUT_FOLD');
		expect(await expireTurn(key, b.userId, 1)).toBe(false);

		const reopened = await getDB();
		await reopened`UPDATE cbp_rounds SET turn_deadline_at=CURRENT_TIMESTAMP(3) - INTERVAL 1 SECOND
			WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=1`;
		expect(await expireTurn(key, b.userId, 1)).toBe(true);
		expect(await readRound(reopened, key)).toMatchObject({
			status: 'SETTLED',
			turn_deadline: null
		});
		expect(await readWallet(reopened, guildId, c.userId)).toBe(1155n);
		expect(await readDailyWager(reopened, guildId, a.userId)).toBe(100n);
	},
	20_000
);

integration(
	'executes one-shot reservations in turn order and clears unavailable raises',
	async () => {
		const {
			guildId,
			actors: [a, b, c]
		} = await fixture();
		for (const player of [a, b]) await adjustFluer(guildId, player.userId, a.userId, 1000n);
		await adjustFluer(guildId, c.userId, a.userId, 450n);
		const game = await setupGame(a, [a, b, c]);
		const key = { guildId, sessionId: game.sessionId, sequence: 1 };
		const reserve = (player: Actor, reservation: Reservation | { action: null }) =>
			run(player, game.sessionId, { operation: 'reserve', sequence: 1, stage: 1, ...reservation });
		await game.start();
		await expect(reserve(a, { action: 'UP' })).rejects.toThrow('state');
		await reserve(b, { action: 'CALL_FOLD', ceiling: 0 });
		await reserve(c, { action: 'JUMP' });
		expect((await sessionView(key, b.userId)).personal?.reservedAction).toBe('CALL_FOLD');
		expect((await sessionView(key, a.userId)).participants[1]).not.toHaveProperty('reservedAction');
		await run(a, game.sessionId, { operation: 'act', action: 'CALL', turn: '1:0' });
		await expect(
			run(b, game.sessionId, {
				operation: 'act',
				action: 'UP',
				turn: '1:1',
				webReservation: true
			})
		).rejects.toThrow('stale');
		expect(await playReservedTurn(key, b.userId, 1)).toBe(true);
		expect((await sessionView(key)).events[0]).toMatchObject({ action: 'CALL', amount: '0' });
		expect(await playReservedTurn(key, c.userId, 2)).toBe(true);
		expect((await sessionView(key)).round).toMatchObject({ counter: 2, turnUserId: a.userId });
		await reserve(b, { action: 'CALL_FOLD', ceiling: 2 });
		await reserve(c, { action: 'JUMP' });
		await run(a, game.sessionId, { operation: 'act', action: 'UP', turn: '1:3' });
		expect(await playReservedTurn(key, b.userId, 4)).toBe(true);
		expect((await sessionView(key)).events[0]).toMatchObject({ action: 'FOLD', userId: b.userId });
		expect(await playReservedTurn(key, c.userId, 5)).toBe(true);
		expect(await playReservedTurn(key, c.userId, 5)).toBe(false);
		expect((await sessionView(key, c.userId)).personal?.reservedAction).toBeNull();
		expect((await sessionView(key)).round).toMatchObject({ counter: 3, turnUserId: c.userId });
		await reserve(a, { action: 'UP' });
		await reserve(a, { action: null });
		await reserve(a, { action: 'FOLD' });
		await run(c, game.sessionId, { operation: 'act', action: 'UP', turn: '1:5' });
		expect(await playReservedTurn(key, a.userId, 6)).toBe(true);
		expect((await sessionView(key)).round?.status).toBe('SETTLED');

		const next = await setupGame(a, [a, b]);
		const nextKey = { guildId, sessionId: next.sessionId, sequence: 1 };
		await next.start();
		await run(b, next.sessionId, { operation: 'reserve', sequence: 1, stage: 1, action: 'UP' });
		await run(a, next.sessionId, { operation: 'act', action: 'CALL', turn: '1:0' });
		await run(a, next.sessionId, {
			operation: 'reserve',
			sequence: 1,
			stage: 1,
			action: 'CALL',
			ceiling: 6
		});
		expect(await playReservedTurn(nextKey, b.userId, 1)).toBe(true);
		expect((await sessionView(nextKey)).round?.counter).toBe(1);
		expect(await playReservedTurn(nextKey, a.userId, 2)).toBe(true);
		expect((await sessionView(nextKey)).events).toContainEqual(
			expect.objectContaining({ userId: a.userId, action: 'CALL', amount: '40' })
		);
	},
	20_000
);

integration(
	'reports stage completion when the last action is a fold or a timeout',
	async () => {
		const {
			db,
			guildId,
			actors: [a, b, c]
		} = await fixture();
		for (const player of [a, b, c]) await adjustFluer(guildId, player.userId, a.userId, 1000n);
		for (const timeout of [false, true]) {
			const { sessionId, start } = await setupGame(a, [a, b, c]);
			const key = { guildId, sessionId, sequence: 1 };
			await start();
			await run(a, sessionId, { operation: 'act', action: 'CALL', turn: '1:0' });
			await run(b, sessionId, { operation: 'act', action: 'CALL', turn: '1:1' });
			expect((await sessionView(key)).round?.endedByFold).toBe(false);
			if (timeout) {
				await db`UPDATE cbp_rounds SET turn_deadline_at=CURRENT_TIMESTAMP(3) - INTERVAL 1 SECOND
					WHERE guild_id=${guildId} AND session_id=${sessionId} AND sequence=1`;
				await expireTurn(key, c.userId, 2);
			} else await run(c, sessionId, { operation: 'act', action: 'FOLD', turn: '1:2' });
			const next = await sessionView(key);
			expect(next.round).toMatchObject({
				stage: 2,
				allCalled: false,
				endedByFold: true,
				turnUserId: a.userId
			});
			expect(publicDashboard(guildId, next, 'ko').content).toContain('기권으로 베팅 단계 종료');
			await run(a, sessionId, { operation: 'act', action: 'CALL', turn: next.round!.token });
			expect((await sessionView(key)).round?.endedByFold).toBe(false);
		}
	},
	20_000
);

integration(
	'finish reservation closes betting at the next stage boundary and can be undone',
	async () => {
		const {
			guildId,
			actors: [a, b]
		} = await fixture();
		for (const player of [a, b]) await adjustFluer(guildId, player.userId, a.userId, 1000n);
		const { sessionId, start } = await setupGame(a, [a, b]);
		const key = { guildId, sessionId, sequence: 1 };
		await start();
		const reserve = (actor: Actor, enabled: boolean, turn: string) =>
			run(actor, sessionId, { operation: 'finish-reservation', enabled, turn });
		await expect(reserve(b, true, '1:0')).rejects.toThrow('permission');
		await reserve(a, true, '1:0');
		await reserve(a, false, '1:0');
		expect((await sessionView(key)).round).toMatchObject({
			status: 'BETTING',
			finishReserved: false
		});
		await run(a, sessionId, { operation: 'act', action: 'UP', turn: '1:0' });
		await reserve(a, true, '1:1');
		expect((await sessionView(key)).round).toMatchObject({
			status: 'BETTING',
			turnUserId: b.userId,
			finishReserved: true
		});
		await closeDB();
		await run(b, sessionId, { operation: 'act', action: 'CALL', turn: '1:1' });
		const closed = (await sessionView(key)).round!;
		expect(closed).toMatchObject({
			status: 'BETTING_CLOSED',
			canReopen: true,
			allCalled: true,
			finishReserved: false,
			turnUserId: null,
			pot: '280'
		});
		await run(a, sessionId, { operation: 'reopen', turn: closed.token });
		const reopened = (await sessionView(key)).round!;
		expect(reopened).toMatchObject({
			status: 'BETTING',
			turnUserId: a.userId,
			finishReserved: false
		});
		await run(a, sessionId, { operation: 'act', action: 'CALL', turn: reopened.token });
		await run(b, sessionId, {
			operation: 'act',
			action: 'CALL',
			turn: (await sessionView(key)).round!.token
		});
		expect((await sessionView(key)).round?.status).toBe('BETTING');
	},
	20_000
);

integration(
	'conditional calls pay within their reserved increase and leave the turn open above it',
	async () => {
		const {
			db,
			guildId,
			actors: [a, b, c]
		} = await fixture();
		for (const player of [a, b, c]) await adjustFluer(guildId, player.userId, a.userId, 10_000n);
		const cases = [
			{ action: 'CALL', ceiling: 1, secondAction: 'CALL', debit: 40n, folded: false },
			{ action: 'CALL', ceiling: 1, secondAction: 'UP', debit: 0n, folded: false },
			{ action: 'SAME_UP', ceiling: 1, secondAction: 'CALL', debit: 100n, folded: false },
			{ action: 'SAME_UP', ceiling: 1, secondAction: 'UP', debit: 100n, folded: false },
			{ action: 'SAME_UP', ceiling: 1, secondAction: 'JUMP', debit: 0n, folded: false },
			{ action: 'UP_CALL', ceiling: 2, secondAction: 'UP', debit: 100n, folded: false },
			{ action: 'CALL', ceiling: 2, secondAction: 'JUMP', debit: 0n, folded: false },
			{ action: 'CALL', ceiling: 3, secondAction: 'JUMP', debit: 180n, folded: false },
			{ action: 'CALL_FOLD', ceiling: 2, secondAction: 'UP', debit: 100n, folded: false },
			{ action: 'CALL_FOLD', ceiling: 2, secondAction: 'JUMP', debit: 0n, folded: true }
		] as const;
		for (const { action, ceiling, secondAction, debit, folded } of cases) {
			const { sessionId, start } = await setupGame(a, [a, b, c]);
			const key = { guildId, sessionId, sequence: 1 };
			await start();
			await run(a, sessionId, { operation: 'act', action: 'UP', turn: '1:0' });
			await expect(
				run(c, sessionId, {
					operation: 'reserve',
					sequence: 1,
					stage: 1,
					action: 'CALL',
					ceiling: 7
				})
			).rejects.toThrow('counter');
			await run(c, sessionId, {
				operation: 'reserve',
				sequence: 1,
				stage: 1,
				action,
				ceiling: action === 'UP_CALL' || action === 'SAME_UP' ? undefined : ceiling
			});
			expect((await sessionView(key, c.userId)).personal?.reservationCeiling).toBe(ceiling);
			await run(b, sessionId, { operation: 'act', action: secondAction, turn: '1:1' });

			const before = await readWallet(db, guildId, c.userId);
			expect(await playReservedTurn(key, c.userId, 2)).toBe(true);
			const after = await sessionView(key, c.userId);
			expect(after.personal?.reservedAction).toBeNull();
			expect(await readWallet(db, guildId, c.userId)).toBe(before - debit);
			if (folded)
				expect(after.events[0]).toMatchObject({ userId: c.userId, action: 'FOLD', amount: '0' });
			else if (debit === 0n) expect(after.round?.turnUserId).toBe(c.userId);
			else
				expect(after.events).toContainEqual(
					expect.objectContaining({
						userId: c.userId,
						action: action === 'SAME_UP' && secondAction === 'CALL' ? 'UP' : 'CALL',
						amount: String(debit)
					})
				);
		}
	},
	20_000
);

integration(
	'reuses one notification message across turns and DB reconnects',
	async () => {
		const {
			guildId,
			actors: [a, b]
		} = await fixture();
		for (const player of [a, b]) await adjustFluer(guildId, player.userId, a.userId, 1000n);
		const { sessionId, start } = await setupGame(a, [a, b]);
		const key = { guildId, sessionId };
		const channel = '123456789012345678';
		const messageUrl = `https://discord.com/api/v10/channels/${channel}/messages`;
		await setNotificationChannel(guildId, channel);
		await start();

		const requests: { method: string | undefined; url: string; content: string }[] = [];
		let editError = 0;
		let onRateLimit: (() => void) | undefined;
		const firstRateLimit = new Promise<void>((resolve) => (onRateLimit = resolve));
		const fakeFetch = async (...[input, init]: Parameters<typeof fetch>) => {
			const url = String(input);
			if (!url.startsWith(messageUrl)) return new Response(null, { status: 404 });
			const { content } = JSON.parse(String(init?.body));
			requests.push({ method: init?.method, url, content });
			if (init?.method === 'PATCH' && editError === 429) {
				editError = 0;
				onRateLimit?.();
				return Response.json(
					{ retry_after: 0.1 },
					{ status: 429, headers: { 'Retry-After': '0.2' } }
				);
			}
			if (init?.method === 'PATCH' && editError) {
				return Response.json({ code: editError === 404 ? 10008 : 0 }, { status: editError });
			}
			return Response.json({ id: '123456789012345679' });
		};
		const fetchMock = spyOn(globalThis, 'fetch').mockImplementation(
			Object.assign(fakeFetch, { preconnect: fetch.preconnect })
		);
		const savedToken = process.env.BOT_TOKEN;
		process.env.BOT_TOKEN = 'fixture';
		try {
			await Promise.all([notifyBettingParticipants(key), notifyBettingParticipants(key)]);
			await closeDB();
			await run(a, sessionId, { operation: 'act', action: 'CALL', turn: '1:0' });
			await notifyBettingParticipants(key);
			expect(requests.map(({ method }) => method)).toEqual(['POST', 'PATCH']);
			expect(requests[1]).toMatchObject({ url: `${messageUrl}/123456789012345679` });
			expect(requests[1].content).toContain(`차례 · <@${b.userId}>`);

			editError = 429;
			const retry = notifyBettingParticipants(key);
			await firstRateLimit;
			const blockedAt = performance.now();
			await run(b, sessionId, { operation: 'act', action: 'CALL', turn: '1:1' });
			await Promise.all([retry, notifyBettingParticipants(key), notifyBettingParticipants(key)]);
			expect(performance.now() - blockedAt).toBeGreaterThanOrEqual(185);
			expect(requests.map(({ method }) => method)).toEqual(['POST', 'PATCH', 'PATCH', 'PATCH']);
			expect(requests[3].content).toContain(`차례 · <@${a.userId}>`);

			editError = 500;
			await expect(notifyBettingParticipants(key)).rejects.toThrow('edit failed');
			expect(requests.filter(({ method }) => method === 'POST')).toHaveLength(1);
			editError = 404;
			await notifyBettingParticipants(key);
			expect(requests.slice(-2).map(({ method }) => method)).toEqual(['PATCH', 'POST']);
		} finally {
			if (savedToken === undefined) delete process.env.BOT_TOKEN;
			else process.env.BOT_TOKEN = savedToken;
			fetchMock.mockRestore();
		}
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

integration('only the owner can remove a player from the next-round lobby', async () => {
	const {
		guildId,
		actors: [a, b, c]
	} = await fixture(true);
	for (const player of [a, b, c]) await adjustFluer(guildId, player.userId, a.userId, 1_000n);
	const game = await setupGame(a, [a, b, c]);
	const key = { guildId, sessionId: game.sessionId };
	await game.start();
	const removal = { operation: 'remove-player', sequence: 1, targetUserId: c.userId } as const;
	await expect(run(a, game.sessionId, removal)).rejects.toThrow('state');
	await run(a, game.sessionId, { operation: 'cancel', turn: '1:0' });
	await expect(run({ ...b, canManage: true }, game.sessionId, removal)).rejects.toThrow(
		'permission'
	);
	await run(a, game.sessionId, removal);
	const waiting = await sessionView(key);
	expect(waiting.lobby.map((member) => member.userId)).toEqual([a.userId, b.userId]);
	expect(waiting.participants).toHaveLength(3);
	await run(a, game.sessionId, {
		operation: 'start',
		version: waiting.version,
		eligibleUserIds: [a.userId, b.userId, c.userId]
	});
	expect((await sessionView(key)).participants.map((member) => member.userId)).toEqual([
		a.userId,
		b.userId
	]);
	expect(await readWallet(await getDB(), guildId, c.userId)).toBe(1_000n);
});

integration(
	'keeps each player’s latest action across betting stages and distinguishes checks from calls',
	async () => {
		const {
			guildId,
			actors: [a, b, c]
		} = await fixture();
		for (const player of [a, b, c]) await adjustFluer(guildId, player.userId, a.userId, 1_000n);
		const game = await setupGame(a, [a, b, c]);
		const key = { guildId, sessionId: game.sessionId };
		const actions = async () =>
			(await sessionView(key)).participants.map((player) => player.lastAction);
		await game.start();
		expect(await actions()).toEqual([null, null, null]);
		await run(a, game.sessionId, { operation: 'act', turn: '1:0', action: 'CALL' });
		await run(b, game.sessionId, { operation: 'act', turn: '1:1', action: 'UP' });
		expect(await actions()).toEqual(['CHECK', 'UP', null]);
		await run(c, game.sessionId, { operation: 'act', turn: '1:2', action: 'JUMP' });
		await run(a, game.sessionId, { operation: 'act', turn: '1:3', action: 'CALL' });
		expect(await actions()).toEqual(['CALL', 'UP', 'JUMP']);
		await run(b, game.sessionId, { operation: 'act', turn: '1:4', action: 'CALL' });
		expect((await sessionView(key)).round?.stage).toBe(2);
		expect(await actions()).toEqual(['CALL', 'CALL', 'JUMP']);
	}
);

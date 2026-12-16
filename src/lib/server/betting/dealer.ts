import {
	initial,
	aggregate,
	valid,
	validResult,
	validPlayerResults,
	risk,
	repeatWagers,
	total,
	settle,
	phases,
	type Design,
	type Round,
	type Stake,
	type WagerChange
} from '../../economy/dealer';
import { getDB } from '../db';
import { lockPolicy, moveFluer, changeSupply, readWallet } from '../economy/fluer/wallet';
import { parseFluer } from '../economy/fluer/units';
import { getKoreanAttendanceDate } from '../economy/korean-date';
import { getGuildProfiles } from '../discord/users';
import { assertCbpAvailable, recordWager } from './storage';
import type { Actor } from './service';
export class DealerError extends Error {}
function requireValid(condition: unknown, message = '요청을 확인해 주세요.'): asserts condition {
	if (!condition) throw new DealerError(message);
}
export function expire(r: Round) {
	if (r.phase === 'open' && r.until && Date.now() >= r.until) r.phase = 'closed';
	return r;
}
export async function dealerList(g: string) {
	const db = await getDB();
	const rows =
		await db`SELECT id,title,snapshot,owner_id FROM dealer_tables WHERE guild_id=${g} AND ended=0 ORDER BY created_at DESC`;
	const tables = rows as { id: string; title: string; snapshot: string; owner_id: string }[];
	const profiles = await getGuildProfiles(g, [...new Set(tables.map((row) => row.owner_id))]);
	return Array.from(tables, (row) => {
		const r = expire(JSON.parse(row.snapshot));
		return {
			id: row.id,
			title: row.title,
			owner: row.owner_id,
			profile: profiles.get(row.owner_id) ?? null,
			status: phases[r.phase],
			seq: r.seq,
			until: r.phase === 'open' ? r.until : 0
		};
	});
}
function visibleRound(round: Round, user: string, owner: boolean): Round {
	const {
		seq,
		phase,
		until,
		reserve,
		bets,
		privateWagers,
		individualResults,
		playerResults,
		wagerChanges,
		recentBetRequests,
		revision,
		result
	} = round;
	const restricted = privateWagers && !owner;
	return {
		seq,
		phase,
		until,
		revision: restricted ? undefined : revision,
		result,
		privateWagers,
		individualResults,
		playerResults:
			restricted && playerResults
				? Object.fromEntries(Object.entries(playerResults).filter(([player]) => player === user))
				: playerResults,
		reserve: restricted ? '0' : reserve,
		bets: restricted ? bets.filter((bet) => bet.user === user) : bets,
		recentBetRequests: restricted ? [] : recentBetRequests,
		wagerChanges: wagerChanges?.filter((change) => owner || change.user === user)
	};
}
export async function dealerView(actor: Actor, id: string) {
	const { guildId: g, userId: u } = actor;
	const db = await getDB();
	const [row] = await db`SELECT * FROM dealer_tables WHERE guild_id=${g} AND id=${id}`;
	if (!row) return null;
	const owner = String(row.owner_id) === u;
	const r = visibleRound(expire(JSON.parse(row.snapshot)), u, owner);
	const restricted = r.privateWagers && !owner;
	const [historyRows, eventRows] = await Promise.all([
		db`SELECT payload FROM dealer_events WHERE guild_id=${g} AND table_id=${id} AND operation IN ('settle','void') ORDER BY sequence DESC LIMIT 10`,
		db`SELECT actor_id, operation, payload, UNIX_TIMESTAMP(created_at) AS epoch
			FROM dealer_events WHERE guild_id=${g} AND table_id=${id} AND sequence=${r.seq}
			AND operation IN ('bet','undo','undo-all','rebet','keep-winners','approve-change')
			AND (${!restricted} OR CASE WHEN operation='approve-change'
				THEN JSON_UNQUOTE(JSON_EXTRACT(payload, '$.user'))=${u} ELSE actor_id=${u} END)
			ORDER BY created_at DESC, request_id DESC LIMIT 50`
	]);
	const history = Array.from(historyRows as { payload: string }[], (h) =>
		visibleRound(JSON.parse(h.payload), u, owner)
	);
	const events = Array.from(
		eventRows as {
			actor_id: string;
			operation: 'bet' | 'undo' | 'undo-all' | 'rebet' | 'keep-winners' | 'approve-change';
			payload: string;
			epoch: string;
		}[],
		(event) => {
			const payload = JSON.parse(event.payload) as
				| (Pick<Stake, 'slot' | 'amount'> & { user?: string })
				| Stake[];
			const bets = Array.isArray(payload) ? payload : [payload];
			const wagers =
				event.operation === 'undo'
					? [
							{
								slot: bets[0].slot,
								amount: String(bets.reduce((sum, bet) => sum + BigInt(bet.amount), 0n))
							}
						]
					: bets;
			return wagers.map((bet) => ({
				user:
					event.operation === 'approve-change' && !Array.isArray(payload)
						? String(payload.user)
						: String(event.actor_id),
				operation: event.operation,
				slot: bet.slot,
				amount: bet.amount,
				at: new Date(Number(event.epoch) * 1000).toISOString()
			}));
		}
	).flat();
	const profiles = await getGuildProfiles(g, [
		...new Set([
			String(row.owner_id),
			u,
			...r.bets.map((b) => b.user),
			...history.flatMap((round) => round.bets.map((b) => b.user)),
			...events.map((event) => event.user)
		])
	]);
	return {
		r,
		design: JSON.parse(row.design) as Design,
		owner: String(row.owner_id),
		ended: !!Number(row.ended),
		balance: String(await readWallet(db, g, u)),
		profiles: Object.fromEntries(profiles),
		history,
		events
	};
}
export async function dealerAction(actor: Actor, id: string, form: FormData) {
	return (await mutateDealer(actor, id, form)).id;
}

export async function mutateDealer(actor: Actor, id: string, form: FormData) {
	const { guildId: g, userId: u } = actor;
	const get = (k: string) => String(form.get(k) ?? '');
	const op = get('op'),
		request = get('request'),
		amount = parseFluer(get('amount')),
		slot = Number(get('slot'));
	const creating = op === 'create';
	const replay = op === 'rebet' || op === 'keep-winners';
	const undoAll = op === 'undo-all';
	requireValid(
		/^[a-f0-9-]{36}$/.test(request) && (creating ? id === 'new' : /^[a-f0-9-]{36}$/.test(id))
	);
	const db = await getDB();
	return db.begin(async (tx) => {
		const policy = await lockPolicy(tx, g);
		await assertCbpAvailable(tx, g);
		const [prior] =
			await tx`SELECT * FROM dealer_events WHERE guild_id=${g} AND request_id=${request}`;
		if (prior) {
			requireValid(
				prior.actor_id === u && prior.operation === op && (creating || prior.table_id === id)
			);
			return { id: String(prior.table_id), repeated: true };
		}
		const key = creating ? crypto.randomUUID() : id;
		const ref = key + ':' + request;
		let r = initial();
		let payload = get('amount');
		let touched: number[] = [];
		let audience: string[] | undefined;
		if (creating) {
			const raw = get('design');
			requireValid(amount && raw.length <= 460000);
			let d: Design;
			try {
				d = JSON.parse(raw);
				if (!valid(d)) throw new Error();
			} catch {
				throw new DealerError('설계 파일과 칸별 판정을 확인해 주세요.');
			}
			r.reserve = String(amount);
			await moveFluer(tx, g, u, -amount, 'TABLE_FUND', ref);
			await tx`INSERT INTO dealer_tables (guild_id,id,owner_id,title,design,snapshot) VALUES (${g},${key},${u},${d.title},${raw},${JSON.stringify(r)})`;
		} else {
			const [row] =
				await tx`SELECT * FROM dealer_tables WHERE guild_id=${g} AND id=${id} FOR UPDATE`;
			requireValid(row && !Number(row.ended));
			const d: Design = JSON.parse(row.design);
			r = expire(JSON.parse(row.snapshot));
			requireValid(String(r.seq) === get('seq'), '판이 변경되었습니다.');
			const dealer = String(row.owner_id);
			const owner = dealer === u;
			const reserve = BigInt(r.reserve);
			const active = r.phase === 'open' || r.phase === 'closed';
			const debit = (user: string, value: bigint, date: string) =>
				recordWager(tx, { guildId: g, sessionId: id, sequence: r.seq }, user, value, date, request);
			const addStake = (user: string, slot: number, value: bigint, date: string) => {
				const old = r.bets.find(
					(bet) => bet.user === user && bet.slot === slot && bet.date === date
				);
				if (old) old.amount = String(BigInt(old.amount) + value);
				else r.bets.push({ user, slot, amount: String(value), date });
			};
			const refund = async (b: Stake) => {
				await moveFluer(tx, g, b.user, BigInt(b.amount), 'REFUND', ref);
				const result =
					await tx`UPDATE cbp_daily_wagers SET total=total-CAST(${b.amount} AS UNSIGNED) WHERE guild_id=${g} AND user_id=${b.user} AND wager_date=${b.date} AND total>=CAST(${b.amount} AS UNSIGNED)`;
				requireValid(Number(result.affectedRows) === 1, '환불 기록이 일치하지 않습니다.');
			};
			if (op === 'bet' || op === 'undo' || undoAll || replay) {
				requireValid(!owner && r.phase === 'open', '베팅이 마감되었거나 참여할 수 없습니다.');
				if (r.privateWagers) audience = [dealer, u];
				if (!replay && !undoAll)
					requireValid(get('slot') !== '' && Number.isInteger(slot) && d.slots[slot]);
				const matches = (b: Stake) => b.user === u && (undoAll || b.slot === slot);
				if (op === 'undo' || undoAll) {
					const removed = r.bets.filter(matches);
					requireValid(removed.length, '회수할 베팅이 없습니다.');
					r.bets = r.bets.filter((b) => !matches(b));
					requireValid(
						risk(d, r.bets, r.individualResults) <= reserve,
						'다른 베팅의 지급 보장을 위해 지금은 취소할 수 없습니다.'
					);
					for (const b of removed) await refund(b);
					const refundedSlots = aggregate(removed);
					touched = refundedSlots.map((bet) => bet.slot);
					payload = JSON.stringify(refundedSlots);
				} else {
					let wagers: Pick<Stake, 'slot' | 'amount'>[];
					if (replay) {
						const [previous] = await tx`SELECT payload FROM dealer_events WHERE guild_id=${g}
							AND table_id=${id} AND sequence=${r.seq - 1} AND operation='settle'`;
						const last = previous ? (JSON.parse(previous.payload) as Round) : undefined;
						wagers = repeatWagers(d, r, last, u, op === 'keep-winners');
						requireValid(wagers.length, '직전 정산 판에서 다시 걸 수 있는 베팅이 없습니다.');
					} else {
						requireValid(amount);
						wagers = [{ slot, amount: String(amount) }];
					}
					const date = getKoreanAttendanceDate();
					for (const bet of wagers) addStake(u, bet.slot, BigInt(bet.amount), date);
					requireValid(
						risk(d, r.bets, r.individualResults) <= reserve,
						'딜러의 지급 한도를 초과했습니다.'
					);
					await debit(u, total(wagers), date);
					touched = wagers.map((bet) => bet.slot);
					payload = JSON.stringify(replay ? wagers : { ...wagers[0], date });
				}
			} else if (op === 'propose-change' || op === 'approve-change' || op === 'cancel-change') {
				requireValid(r.phase === 'closed', '베팅 마감 후 정산 전에만 금액을 변경할 수 있습니다.');
				const changes = (r.wagerChanges ??= []);
				if (op === 'propose-change') {
					const user = owner ? get('player') : u;
					const bets = r.bets.filter((bet) => bet.user === user && bet.slot === slot);
					const before = total(bets);
					requireValid(get('slot') !== '' && before > 0n && amount && amount !== before);
					requireValid(get('before') === String(before), '베팅 금액이 변경되었습니다.');
					audience = [dealer, user];
					requireValid(
						!changes.some((change) => change.user === user && change.slot === slot),
						'이 베팅에 이미 변경 제안이 있습니다.'
					);
					const change: WagerChange = {
						id: request,
						proposer: u,
						user,
						slot,
						before: String(before),
						amount: String(amount)
					};
					changes.push(change);
					payload = JSON.stringify(change);
				} else {
					const change = changes.find((item) => item.id === get('change'));
					requireValid(change && (owner || change.user === u), '변경 제안을 찾을 수 없습니다.');
					if (r.privateWagers || op === 'cancel-change') audience = [dealer, change.user];
					if (op === 'approve-change') {
						requireValid(change.proposer !== u, '상대방의 동의가 필요합니다.');
						const bets = r.bets.filter(
							(bet) => bet.user === change.user && bet.slot === change.slot
						);
						const before = total(bets);
						requireValid(String(before) === change.before, '베팅 금액이 변경되었습니다.');
						const delta = BigInt(change.amount) - before;
						if (delta > 0n) {
							const date = getKoreanAttendanceDate();
							addStake(change.user, change.slot, delta, date);
							requireValid(
								risk(d, r.bets, r.individualResults) <= reserve,
								'딜러의 지급 한도를 초과했습니다.'
							);
							await debit(change.user, delta, date);
						} else {
							let remaining = -delta;
							const refunds: Stake[] = [];
							// Reverse the newest debits first, keeping each debit's original wager date.
							for (const bet of bets.sort((a, b) => b.date.localeCompare(a.date))) {
								if (remaining === 0n) break;
								const stake = BigInt(bet.amount);
								const value = stake < remaining ? stake : remaining;
								refunds.push({ ...bet, amount: String(value) });
								bet.amount = String(stake - value);
								remaining -= value;
							}
							r.bets = r.bets.filter((bet) => bet.amount !== '0');
							requireValid(
								risk(d, r.bets, r.individualResults) <= reserve,
								'딜러의 지급 한도를 초과했습니다.'
							);
							for (const bet of refunds) await refund(bet);
						}
					}
					r.wagerChanges = changes.filter((item) => item.id !== change.id);
					payload = JSON.stringify(change);
				}
			} else {
				requireValid(owner || (actor.canManage && op === 'void'), '딜러 전용 기능입니다.');
				switch (op) {
					case 'fund':
					case 'withdraw':
					case 'end': {
						requireValid(!active);
						const delta = op === 'end' ? -reserve : op === 'fund' ? amount : amount && -amount;
						requireValid(delta !== null && reserve + delta >= 0n);
						await moveFluer(tx, g, u, -delta, delta > 0 ? 'TABLE_FUND' : 'TABLE_RETURN', ref);
						r.reserve = String(reserve + delta);
						payload = String(delta);
						break;
					}
					case 'privacy': {
						requireValid(!active && (payload === 'public' || payload === 'private'));
						d.privateWagers = payload === 'private';
						await tx`UPDATE dealer_tables SET design=${JSON.stringify(d)} WHERE guild_id=${g} AND id=${id}`;
						break;
					}
					case 'individual-results':
						requireValid(!active && (payload === 'on' || payload === 'off'));
						d.individualResults = payload === 'on';
						await tx`UPDATE dealer_tables SET design=${JSON.stringify(d)} WHERE guild_id=${g} AND id=${id}`;
						break;
					case 'start':
						requireValid(!active && reserve > 0n);
						r = {
							...initial(),
							phase: 'open',
							seq: r.seq + 1,
							reserve: r.reserve,
							privateWagers: d.privateWagers,
							individualResults: d.individualResults
						};
						break;
					case 'timer':
						requireValid(r.phase === 'open' && /^\d{1,5}$/.test(payload));
						r.until = amount ? Date.now() + Number(amount) * 1000 : 0;
						break;
					case 'close':
						requireValid(r.phase === 'open');
						r.phase = 'closed';
						break;
					case 'void':
						requireValid(active);
						for (const b of r.bets) await refund(b);
						r.phase = 'void';
						delete r.wagerChanges;
						payload = JSON.stringify(r);
						break;
					case 'settle': {
						requireValid(r.phase === 'closed');
						if (r.individualResults) {
							let results: unknown;
							try {
								results = JSON.parse(get('playerResults'));
							} catch {
								throw new DealerError('참가자별 결과를 확인해 주세요.');
							}
							requireValid(
								validPlayerResults(d, r.bets, results),
								'베팅한 모든 참가자의 결과를 선택해 주세요.'
							);
							r.playerResults = results;
						} else {
							r.result = get('result');
							requireValid(validResult(d, r.result), '판 결과를 선택해 주세요.');
						}
						const s = settle(d, r.bets, r.result, r.playerResults);
						const left = reserve + s.dealer - s.dealerBurn;
						requireValid(left >= 0n);
						for (const p of s.payouts) await moveFluer(tx, g, p.user, p.net, 'PAYOUT', ref);
						if (s.burn) await changeSupply(tx, g, policy, -s.burn);
						r.reserve = String(left);
						r.phase = 'settled';
						delete r.wagerChanges;
						payload = JSON.stringify({
							...r,
							burn: String(s.burn),
							dealerBurn: String(s.dealerBurn)
						});
						break;
					}
					default:
						throw new DealerError('지원하지 않는 행동입니다.');
				}
			}
			if (op === 'bet' || replay)
				r.recentBetRequests = [...(r.recentBetRequests ?? []), request].slice(-256);
			r.revision = (r.revision ?? 0) + 1;
			await tx`UPDATE dealer_tables SET snapshot=${JSON.stringify(r)},ended=${op === 'end' ? 1 : 0} WHERE guild_id=${g} AND id=${key}`;
		}
		await tx`INSERT INTO dealer_events (guild_id,request_id,table_id,actor_id,sequence,operation,payload) VALUES (${g},${request},${key},${u},${r.seq},${op},${payload})`;
		const slotUpdate =
			!r.privateWagers && touched.length
				? {
						seq: r.seq,
						revision: r.revision ?? 0,
						slots: touched.map((slot) => ({
							slot,
							total: String(total(r.bets.filter((bet) => bet.slot === slot)))
						})),
						recentBetRequests: r.recentBetRequests ?? []
					}
				: undefined;
		return { id: key, slotUpdate, audience };
	});
}

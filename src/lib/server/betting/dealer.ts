import {
	initial,
	valid,
	risk,
	settle,
	phases,
	type Design,
	type Round,
	type Stake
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
export async function dealerView(actor: Actor, id: string) {
	const { guildId: g, userId: u } = actor;
	const db = await getDB();
	const [row] = await db`SELECT * FROM dealer_tables WHERE guild_id=${g} AND id=${id}`;
	if (!row) return null;
	const r = expire(JSON.parse(row.snapshot));
	const [historyRows, eventRows] = await Promise.all([
		db`SELECT payload FROM dealer_events WHERE guild_id=${g} AND table_id=${id} AND operation IN ('settle','void') ORDER BY sequence DESC LIMIT 10`,
		db`SELECT actor_id, operation, payload, UNIX_TIMESTAMP(created_at) AS epoch
			FROM dealer_events WHERE guild_id=${g} AND table_id=${id} AND sequence=${r.seq}
			AND operation IN ('bet','undo') ORDER BY created_at DESC, request_id DESC LIMIT 50`
	]);
	const history = Array.from(
		historyRows as { payload: string }[],
		(h) => JSON.parse(h.payload) as Round
	);
	const events = Array.from(
		eventRows as { actor_id: string; operation: 'bet' | 'undo'; payload: string; epoch: string }[],
		(event) => {
			const payload = JSON.parse(event.payload) as Pick<Stake, 'slot' | 'amount'> | Stake[];
			const bets = Array.isArray(payload) ? payload : [payload];
			return {
				user: String(event.actor_id),
				operation: event.operation,
				slot: bets[0].slot,
				amount: String(bets.reduce((sum, bet) => sum + BigInt(bet.amount), 0n)),
				at: new Date(Number(event.epoch) * 1000).toISOString()
			};
		}
	);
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
			return { id: String(prior.table_id) };
		}
		const key = creating ? crypto.randomUUID() : id;
		const ref = key + ':' + request;
		let r = initial();
		let payload = get('amount');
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
			const owner = row.owner_id === u;
			const reserve = BigInt(r.reserve);
			const active = r.phase === 'open' || r.phase === 'closed';
			const refund = async (b: Stake) => {
				await moveFluer(tx, g, b.user, BigInt(b.amount), 'REFUND', ref);
				const result =
					await tx`UPDATE cbp_daily_wagers SET total=total-CAST(${b.amount} AS UNSIGNED) WHERE guild_id=${g} AND user_id=${b.user} AND wager_date=${b.date} AND total>=CAST(${b.amount} AS UNSIGNED)`;
				requireValid(Number(result.affectedRows) === 1, '환불 기록이 일치하지 않습니다.');
			};
			if (op === 'bet' || op === 'undo') {
				requireValid(!owner && r.phase === 'open', '베팅이 마감되었거나 참여할 수 없습니다.');
				requireValid(get('slot') !== '' && Number.isInteger(slot) && d.slots[slot]);
				const matches = (b: Stake) => b.slot === slot && b.user === u;
				if (op === 'undo') {
					const removed = r.bets.filter(matches);
					requireValid(removed.length);
					r.bets = r.bets.filter((b) => !matches(b));
					requireValid(
						risk(d, r.bets) <= reserve,
						'다른 베팅의 지급 보장을 위해 지금은 취소할 수 없습니다.'
					);
					for (const b of removed) await refund(b);
					payload = JSON.stringify(removed);
				} else {
					requireValid(amount);
					const date = getKoreanAttendanceDate();
					const old = r.bets.find((b) => matches(b) && b.date === date);
					if (old) old.amount = String(BigInt(old.amount) + amount);
					else r.bets.push({ user: u, slot, date, amount: String(amount) });
					requireValid(risk(d, r.bets) <= reserve, '딜러의 지급 한도를 초과했습니다.');
					await recordWager(
						tx,
						{ guildId: g, sessionId: id, sequence: r.seq },
						u,
						amount,
						date,
						request
					);
					payload = JSON.stringify({ slot, date, amount: String(amount) });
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
					case 'start':
						requireValid(!active && reserve > 0n);
						r = { ...initial(), phase: 'open', seq: r.seq + 1, reserve: r.reserve };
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
						payload = JSON.stringify(r);
						break;
					case 'settle': {
						requireValid(r.phase === 'closed');
						r.result = get('result');
						requireValid(
							d.manual
								? r.result.length === d.slots.length && /^[WLR]+$/.test(r.result)
								: d.outcomes.includes(r.result)
						);
						const s = settle(d, r.bets, r.result);
						const left = reserve + s.dealer - s.dealerBurn;
						requireValid(left >= 0n);
						for (const p of s.payouts) await moveFluer(tx, g, p.user, p.net, 'PAYOUT', ref);
						if (s.burn) await changeSupply(tx, g, policy, -s.burn);
						r.reserve = String(left);
						r.phase = 'settled';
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
			if (op === 'bet') r.recentBetRequests = [...(r.recentBetRequests ?? []), request].slice(-256);
			r.revision = (r.revision ?? 0) + 1;
			await tx`UPDATE dealer_tables SET snapshot=${JSON.stringify(r)},ended=${op === 'end' ? 1 : 0} WHERE guild_id=${g} AND id=${key}`;
		}
		await tx`INSERT INTO dealer_events (guild_id,request_id,table_id,actor_id,sequence,operation,payload) VALUES (${g},${request},${key},${u},${r.seq},${op},${payload})`;
		const slotUpdate =
			op === 'bet' || op === 'undo'
				? {
						seq: r.seq,
						revision: r.revision ?? 0,
						slot,
						total: String(
							r.bets.reduce((sum, bet) => (bet.slot === slot ? sum + BigInt(bet.amount) : sum), 0n)
						),
						recentBetRequests: r.recentBetRequests ?? []
					}
				: undefined;
		return { id: key, slotUpdate };
	});
}

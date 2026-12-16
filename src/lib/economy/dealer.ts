export const MAX_DEALER_SLOTS = 256;
export const DEALER_ODDS_PATTERN = /^[1-9]\d{0,4}(\.\d{1,2})?$/;
export type Slot = { name: string; odds: string; rules: string; color: string };
export type Area = {
	color?: string;
	slot?: number | null;
	path: string;
	x: number;
	y: number;
	matrix?: [number, number, number, number, number, number];
};
export type Design = {
	title: string;
	manual: boolean;
	privateWagers?: boolean;
	outcomes: string[];
	slots: Slot[];
	image: string;
	width: number;
	height: number;
	areas: Area[];
};
export type Stake = { user: string; slot: number; amount: string; date: string };
export type WagerChange = {
	id: string;
	proposer: string;
	user: string;
	slot: number;
	before: string;
	amount: string;
};
export type Round = {
	seq: number;
	phase: 'ready' | 'open' | 'closed' | 'settled' | 'void';
	until: number;
	reserve: string;
	bets: Stake[];
	privateWagers?: boolean;
	wagerChanges?: WagerChange[];
	recentBetRequests?: string[];
	revision?: number;
	result: string;
};
export type DealerWagerUpdate = {
	seq: number;
	revision: number;
	slots: { slot: number; total: string }[];
	recentBetRequests: string[];
};
export const phases = {
	ready: '대기',
	open: '베팅 중',
	closed: '베팅 마감',
	settled: '정산 완료',
	void: '판 취소'
};
export function initial(): Round {
	return { seq: 0, phase: 'ready', until: 0, reserve: '0', bets: [], result: '' };
}
export function areaSlot(slots: Slot[], area: Area): number {
	if (area.slot !== undefined) return area.slot ?? -1;
	return slots.findIndex((slot) => slot.color === area.color);
}

export function valid(d: Design) {
	const label = (v: string) => typeof v === 'string' && v.trim() && v.length <= 80;
	const color = (v: string) => typeof v === 'string' && /^#[\da-f]{6}$/.test(v);
	return (
		label(d.title) &&
		typeof d.manual === 'boolean' &&
		(d.privateWagers === undefined || typeof d.privateWagers === 'boolean') &&
		Array.isArray(d.outcomes) &&
		d.outcomes.length <= 128 &&
		(d.manual || d.outcomes.length >= 2) &&
		d.outcomes.every(label) &&
		new Set(d.outcomes).size === d.outcomes.length &&
		Array.isArray(d.slots) &&
		d.slots.length >= 1 &&
		d.slots.length <= MAX_DEALER_SLOTS &&
		new Set(d.slots.map((s) => s.name.trim())).size === d.slots.length &&
		d.slots.every(
			(s) =>
				label(s.name) &&
				typeof s.odds === 'string' &&
				DEALER_ODDS_PATTERN.test(s.odds) &&
				typeof s.rules === 'string' &&
				/^[WLR]*$/.test(s.rules) &&
				(d.manual || (s.rules.length === d.outcomes.length && s.rules.includes('W'))) &&
				typeof s.color === 'string'
		) &&
		typeof d.image === 'string' &&
		Array.isArray(d.areas) &&
		((!d.image && !d.areas.length) ||
			((/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(d.image) ||
				(d.image.length <= 349554 &&
					/^data:image\/svg\+xml;base64,[A-Za-z0-9+/]+={0,2}$/.test(d.image))) &&
				Number.isInteger(d.width) &&
				Number.isInteger(d.height) &&
				d.height > 0 &&
				d.width >= d.height &&
				d.width <= 2 * d.height &&
				d.width <= 2048 &&
				d.areas.length <= 512 &&
				d.areas.every(
					(a) =>
						(a.slot === undefined
							? color(a.color ?? '') && d.slots.filter((s) => s.color === a.color).length === 1
							: Number.isInteger(a.slot) &&
								a.slot !== null &&
								a.slot >= 0 &&
								a.slot < d.slots.length) &&
						typeof a.path === 'string' &&
						a.path.length <= 16000 &&
						/^[Mm][MmLlHhVvZzCcSsQqTtAa0-9., +Ee-]+$/.test(a.path) &&
						Number.isFinite(a.x) &&
						Number.isFinite(a.y) &&
						(a.matrix === undefined ||
							(Array.isArray(a.matrix) && a.matrix.length === 6 && a.matrix.every(Number.isFinite)))
				) &&
				d.slots.every((_, i) => d.areas.some((a) => areaSlot(d.slots, a) === i))))
	);
}
export function rules(d: Design, result: string) {
	return d.manual ? result : d.slots.map((s) => s.rules[d.outcomes.indexOf(result)]).join('');
}
export function choices(d: Design) {
	return d.manual ? ['W'.repeat(d.slots.length)] : d.outcomes;
}
export function units(s: Slot) {
	const [a, b = ''] = s.odds.split('.');
	return BigInt(a + b.padEnd(2, '0'));
}
export function total(b: Pick<Stake, 'amount'>[]) {
	return b.reduce((n, v) => n + BigInt(v.amount), 0n);
}
// Round down once per player and slot, even across midnight or repeated clicks.
export function aggregate(bets: Stake[]) {
	const sums = new Map<string, Stake>();
	for (const b of bets) {
		const k = b.user + ':' + b.slot;
		const prev = sums.get(k);
		sums.set(k, { ...b, amount: String(BigInt(prev?.amount ?? 0) + BigInt(b.amount)) });
	}
	return [...sums.values()];
}
// Repeat the previous stake up to its original amount, without debiting it twice.
export function repeatWagers(
	d: Design,
	current: Round,
	previous: Round | undefined,
	user: string,
	winsOnly: boolean
) {
	if (previous?.phase !== 'settled' || previous.seq !== current.seq - 1) return [];
	const marks = rules(d, previous.result);
	const currentAmounts = new Map(
		aggregate(current.bets.filter((bet) => bet.user === user)).map((bet) => [
			bet.slot,
			BigInt(bet.amount)
		])
	);
	return aggregate(
		previous.bets.filter((bet) => bet.user === user && (!winsOnly || marks[bet.slot] === 'W'))
	).flatMap((bet) => {
		const amount = BigInt(bet.amount) - (currentAmounts.get(bet.slot) ?? 0n);
		return amount > 0n ? [{ slot: bet.slot, amount: String(amount) }] : [];
	});
}
export function grossSlotPayout(slot: Slot, stake: bigint, mark: string) {
	if (mark === 'W') return (stake * units(slot)) / 100n;
	return mark === 'R' ? stake : 0n;
}

export function settle(d: Design, bets: Stake[], result: string) {
	const marks = rules(d, result);
	const players = new Map<string, { stake: bigint; gross: bigint }>();
	let dealer = 0n;
	for (const b of aggregate(bets)) {
		const amount = BigInt(b.amount);
		const gross = grossSlotPayout(d.slots[b.slot], amount, marks[b.slot]);
		const p = players.get(b.user) ?? { stake: 0n, gross: 0n };
		p.stake += amount;
		p.gross += gross;
		players.set(b.user, p);
		dealer += amount - gross;
	}
	const fee = (profit: bigint) => (profit > 0n ? (profit * 15n) / 100n : 0n);
	const payouts = [...players].map(([user, p]) => {
		const burn = fee(p.gross - p.stake);
		return { user, ...p, burn, net: p.gross - burn };
	});
	return {
		payouts,
		dealer,
		dealerBurn: fee(dealer),
		burn: payouts.reduce((sum, p) => sum + p.burn, fee(dealer))
	};
}
export function exposures(d: Design, bets: Stake[]) {
	const win = d.slots.map(() => 0n),
		stake = d.slots.map(() => 0n);
	for (const b of aggregate(bets)) {
		stake[b.slot] += BigInt(b.amount);
		win[b.slot] += (BigInt(b.amount) * units(d.slots[b.slot])) / 100n;
	}
	const escrow = total(bets);
	return choices(d).map((r) => {
		const marks = rules(d, r);
		const loss =
			win.reduce(
				(sum, w, i) => sum + (marks[i] === 'W' ? w : marks[i] === 'R' ? stake[i] : 0n),
				0n
			) - escrow;
		return { marks, loss };
	});
}
export function risk(d: Design, bets: Stake[]) {
	return exposures(d, bets).reduce((max, x) => (x.loss > max ? x.loss : max), 0n);
}
// Only winning outcomes can increase liability. Account for the fractional
// remainder of this player's existing wager before rounding the combined payout.
export function available(
	lines: ReturnType<typeof exposures>,
	reserve: bigint,
	wallet: bigint,
	slot: Slot,
	i: number,
	mine: bigint
) {
	const extra = units(slot) - 100n;
	if (!extra) return wallet;
	const remainder = (mine * extra) % 100n;
	return lines.reduce((limit, { marks, loss }) => {
		if (marks[i] !== 'W') return limit;
		const room = ((reserve - loss) * 100n + 99n - remainder) / extra;
		return room < limit ? room : limit;
	}, wallet);
}

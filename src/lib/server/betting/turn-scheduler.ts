import { getDB } from '../db';
import { queueBettingNotification, refreshBettingViews } from './interface';
import { expireTurn, playReservedTurn } from './service';
import { CbpError } from './storage';

export function watchBettingTurns() {
	let stopped = false;
	let timer: ReturnType<typeof setTimeout> | undefined;

	async function sweep() {
		try {
			const db = await getDB();
			const due = await db`
				SELECT r.guild_id, r.session_id, r.sequence, r.turn_user_id, r.revision,
					p.reserved_action
				FROM cbp_rounds r JOIN cbp_participants p ON p.guild_id=r.guild_id AND p.session_id=r.session_id
					AND p.sequence=r.sequence AND p.user_id=r.turn_user_id
				WHERE r.status='BETTING'
					AND (r.turn_deadline_at <= CURRENT_TIMESTAMP(3) OR p.reserved_action IS NOT NULL)
				ORDER BY r.turn_deadline_at LIMIT 100
			`;
			for (const row of due) {
				if (stopped) break;
				const key = {
					guildId: String(row.guild_id),
					sessionId: String(row.session_id),
					sequence: Number(row.sequence)
				};
				try {
					const apply = row.reserved_action ? playReservedTurn : expireTurn;
					if (await apply(key, String(row.turn_user_id), Number(row.revision))) {
						refreshBettingViews(key.guildId, key.sessionId);
						queueBettingNotification(key.guildId, key.sessionId);
					}
				} catch (error) {
					if (!(error instanceof CbpError && ['stale', 'state', 'not-found'].includes(error.code)))
						console.error('CBP automatic turn failed:', error);
				}
			}
		} catch (error) {
			console.error('CBP automatic turn scan failed:', error);
		} finally {
			if (!stopped) timer = setTimeout(() => void sweep(), 1000);
		}
	}

	void sweep();
	return () => {
		stopped = true;
		clearTimeout(timer);
	};
}

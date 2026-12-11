import { getDB } from '../db';
import { queueBettingNotification, refreshBettingViews } from './interface';
import { expireTurn } from './service';
import { CbpError } from './storage';

export function watchBettingTurns() {
	let stopped = false;
	let timer: ReturnType<typeof setTimeout> | undefined;

	async function sweep() {
		try {
			const db = await getDB();
			const due = await db`
				SELECT guild_id, session_id, sequence, turn_user_id, revision FROM cbp_rounds
				WHERE status='BETTING' AND turn_deadline_at <= CURRENT_TIMESTAMP(3)
					AND turn_user_id IS NOT NULL
				ORDER BY turn_deadline_at LIMIT 100
			`;
			for (const row of due) {
				if (stopped) break;
				const key = {
					guildId: String(row.guild_id),
					sessionId: String(row.session_id),
					sequence: Number(row.sequence)
				};
				try {
					if (await expireTurn(key, String(row.turn_user_id), Number(row.revision))) {
						refreshBettingViews(key.guildId, key.sessionId);
						queueBettingNotification(key.guildId, key.sessionId);
					}
				} catch (error) {
					if (!(error instanceof CbpError && ['stale', 'state', 'not-found'].includes(error.code)))
						console.error('CBP turn expiration failed:', error);
				}
			}
		} catch (error) {
			console.error('CBP turn deadline scan failed:', error);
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

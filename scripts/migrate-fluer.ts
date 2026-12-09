import { closeDB } from '../src/lib/server/db';
import {
	inspectLegacyBetting,
	migrateLegacyBetting
} from '../src/lib/server/betting/legacy-migration';

const apply = process.argv.slice(2).join(' ');
try {
	if (apply === '') {
		console.table(await inspectLegacyBetting());
	} else if (apply === '--apply --legacy-offline') {
		console.log(await migrateLegacyBetting());
	} else {
		throw new Error('Usage: bun scripts/migrate-fluer.ts [--apply --legacy-offline]');
	}
} finally {
	await closeDB();
}

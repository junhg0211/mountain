import { listRolePlans, updateRolePlanName } from '$lib/server/db/automatic-payments';
import { Events, type Client, type Guild } from 'discord.js';

export function bindRolePlanNameSync(client: Client) {
	const pending = new Map<string, Promise<void>>();

	function enqueue(guildId: string, update: () => Promise<void>) {
		// Keep a startup snapshot or an earlier rename from overwriting a newer name.
		const task = (pending.get(guildId) ?? Promise.resolve()).then(update).catch((error) => {
			console.error(`Subscription role name sync failed for guild ${guildId}:`, error);
		});
		pending.set(guildId, task);
		void task.then(() => {
			if (pending.get(guildId) === task) pending.delete(guildId);
		});
	}

	function reconcile(guild: Guild) {
		enqueue(guild.id, async () => {
			for (const plan of await listRolePlans(guild.id, true)) {
				const role = guild.roles.cache.get(plan.roleId);
				if (role && role.name !== plan.name)
					await updateRolePlanName(guild.id, role.id, role.name);
			}
		});
	}

	client.on(Events.GuildRoleUpdate, (previous, role) => {
		if (previous.name === role.name) return;
		const { id, name, guild } = role;
		enqueue(guild.id, () => updateRolePlanName(guild.id, id, name));
	});
	client.on(Events.GuildAvailable, (guild) => {
		if (client.isReady()) reconcile(guild);
	});
	client.on(Events.GuildCreate, reconcile);
	client.once(Events.ClientReady, (readyClient) => {
		for (const guild of readyClient.guilds.cache.values()) {
			if (guild.available) reconcile(guild);
		}
	});
}

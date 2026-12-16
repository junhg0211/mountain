import dotenv from 'dotenv';
import { closeDB } from '$lib/server/db';
import {
	Client,
	Events,
	ApplicationCommandType,
	GatewayDispatchEvents,
	GatewayIntentBits,
	MessageFlags,
	REST,
	Routes,
	type ChatInputCommandInteraction,
	type AutocompleteInteraction,
	type RESTGetAPIApplicationCommandsResult,
	type RESTPostAPIApplicationCommandsJSONBody,
	type RESTPostAPIChatInputApplicationCommandsJSONBody
} from 'discord.js';
import settings from './commands/administration/settings';
import attendance from './commands/economy/attendance';
import lottery from './commands/economy/lottery';
import { startLotteryScheduler, stopLotteryScheduler } from './lottery';
import balance from './commands/economy/balance';
import bet, { handleCbpButton, handleCbpModal, handleCbpSelect } from './commands/economy/bet';
import fluer, { handleFluerButton } from './commands/economy/fluer';
import pay from './commands/economy/pay';
import autopay from './commands/economy/autopay';
import subscription from './commands/economy/subscription';
import ranking from './commands/economy/ranking';
import inventory from './commands/economy/inventory';
import useItem from './commands/economy/use-item';
import fiatEconomy from './commands/economy/fiat-economy';
import holdem, { handleHoldemButton } from './commands/games/holdem';
import seotda, { handleSeotdaButton } from './commands/games/seotda';
import dashboard from './commands/utility/dashboard';
import crypt, { handleCryptModal } from './commands/utility/crypt';
import memory from './commands/utility/memory';
import record from './commands/utility/record';
import dictionary from './commands/utility/dictionary';
import memo from './commands/utility/memo';
import { getLanguage } from './i18n';
import { startMonthlyBurnScheduler, stopMonthlyBurnScheduler } from './monthly-burn';
import { startVoiceActivityRewards, stopVoiceActivityRewards } from './voice-activity';
import {
	startAutomaticPaymentScheduler,
	stopAutomaticPaymentScheduler
} from './automatic-payments';
import {
	startAttendanceReminderScheduler,
	stopAttendanceReminderScheduler
} from './attendance-reminders';
import {
	handleMemberMessage,
	handleMemberReaction,
	handleMemberVoiceJoin
} from './member-activity';
import { startDailyMemoryScheduler, stopDailyMemoryScheduler } from './daily-memories';
import { handleMemoryButton, handleMemoryModal } from './memory-interactions';
import { sendBotRestartNotifications } from './notifications';
import { bindRolePlanNameSync } from './role-plan-names';

dotenv.config();

interface BotState {
	client: Client | null;
	startPromise: Promise<void> | null;
	shutdownHandlersRegistered: boolean;
	shuttingDown: boolean;
}

const globalState = globalThis as typeof globalThis & { __mountainBot?: BotState };
const state = (globalState.__mountainBot ??= {
	client: null,
	startPromise: null,
	shutdownHandlersRegistered: false,
	shuttingDown: false
});

async function shutdown(signal: NodeJS.Signals) {
	if (state.shuttingDown) return;
	state.shuttingDown = true;
	console.log(`${signal} received. Shutting down Mountain...`);

	const forceExit = setTimeout(() => {
		console.error('Graceful shutdown timed out; forcing process exit.');
		process.exit(1);
	}, 5_000);
	forceExit.unref();

	try {
		await stopVoiceActivityRewards();
		stopMonthlyBurnScheduler();
		stopLotteryScheduler();
		stopAutomaticPaymentScheduler();
		stopAttendanceReminderScheduler();
		stopDailyMemoryScheduler();
		state.client?.removeAllListeners();
		state.client?.destroy();
		state.client = null;
		state.startPromise = null;
		await closeDB();
		console.log('Mountain shut down cleanly.');
		clearTimeout(forceExit);
		process.exit(0);
	} catch (error) {
		console.error('Mountain shutdown failed:', error);
		clearTimeout(forceExit);
		process.exit(1);
	}
}

function registerShutdownHandlers() {
	if (state.shutdownHandlersRegistered) return;
	state.shutdownHandlersRegistered = true;
	process.once('SIGINT', () => void shutdown('SIGINT'));
	process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

registerShutdownHandlers();

interface Command {
	data: {
		name: string;
		toJSON(): RESTPostAPIChatInputApplicationCommandsJSONBody;
	};
	execute(interaction: ChatInputCommandInteraction): Promise<void>;
	autocomplete?(interaction: AutocompleteInteraction): Promise<void>;
}

const commands = new Map<string, Command>([
	[settings.data.name, settings],
	[attendance.data.name, attendance],
	[lottery.data.name, lottery],
	[balance.data.name, balance],
	[bet.data.name, bet],
	[fluer.data.name, fluer],
	[pay.data.name, pay],
	[autopay.data.name, autopay],
	[subscription.data.name, subscription],
	[ranking.data.name, ranking],
	[inventory.data.name, inventory],
	[useItem.data.name, useItem],
	[fiatEconomy.data.name, fiatEconomy],
	[seotda.data.name, seotda],
	[holdem.data.name, holdem],
	[dashboard.data.name, dashboard],
	[crypt.data.name, crypt],
	[memory.data.name, memory],
	[record.data.name, record],
	[dictionary.data.name, dictionary],
	[memo.data.name, memo]
]);

const LOGIN_RETRY_DELAYS = [5_000, 15_000, 30_000, 60_000] as const;

async function reloadCommands() {
	const rest = new REST().setToken(process.env.BOT_TOKEN!);

	try {
		console.log(`Started refreshing ${commands.size} application (/) commands.`);
		const existing = (await rest.get(
			Routes.applicationCommands(process.env.CLIENT_ID!)
		)) as RESTGetAPIApplicationCommandsResult;
		const entryPoint = existing.find(
			(command) => command.type === ApplicationCommandType.PrimaryEntryPoint
		);
		const body: RESTPostAPIApplicationCommandsJSONBody[] = [...commands.values()].map((command) =>
			command.data.toJSON()
		);

		// Bulk overwrite removes every omitted command type. Preserve Discord's automatically-created
		// Activity entry point while synchronizing Mountain's slash commands.
		if (entryPoint) {
			body.push({
				type: ApplicationCommandType.PrimaryEntryPoint,
				name: entryPoint.name,
				name_localizations: entryPoint.name_localizations,
				handler: entryPoint.handler,
				integration_types: entryPoint.integration_types,
				contexts: entryPoint.contexts ?? undefined
			});
		}

		const data = (await rest.put(Routes.applicationCommands(process.env.CLIENT_ID!), {
			body
		})) as unknown[];

		console.log(`Successfully reloaded ${data.length} application (/) commands.`);
	} catch (error) {
		console.error(error);
	}
}

async function start() {
	startMonthlyBurnScheduler();
	startAutomaticPaymentScheduler();
	startAttendanceReminderScheduler();
	startDailyMemoryScheduler();
	if (!process.env.BOT_TOKEN) {
		console.warn('BOT_TOKEN is not configured; Discord bot startup skipped.');
		return;
	}

	if (!process.env.CLIENT_ID) throw new Error('CLIENT_ID is required to start the Discord bot.');

	if (process.env.REGISTER_COMMANDS === 'true') await reloadCommands();

	let attempt = 0;
	while (!state.shuttingDown) {
		const client = new Client({
			intents: [
				GatewayIntentBits.Guilds,
				GatewayIntentBits.GuildMessages,
				GatewayIntentBits.GuildMessageReactions,
				GatewayIntentBits.GuildVoiceStates
			]
		});
		state.client = client;
		bindRolePlanNameSync(client);
		client.once(Events.ClientReady, () => {
			console.log(`Logged in as ${client.user?.tag}!`);
			void sendBotRestartNotifications();
			startVoiceActivityRewards(client);
			startLotteryScheduler(client);
		});
		client.on(Events.Error, (error) => console.error('Discord client error:', error));
		client.on(Events.MessageCreate, (message) => {
			void handleMemberMessage(message).catch((error) =>
				console.error('Message activity recording failed:', error)
			);
		});
		client.ws.on(GatewayDispatchEvents.MessageReactionAdd, (reaction) => {
			void handleMemberReaction(reaction).catch((error) =>
				console.error('Reaction activity recording failed:', error)
			);
		});
		client.on(Events.VoiceStateUpdate, (previous, current) => {
			void handleMemberVoiceJoin(previous, current).catch((error) =>
				console.error('Voice attendance failed:', error)
			);
		});
		bindInteractionHandler(client);

		try {
			await client.login(process.env.BOT_TOKEN);
			return;
		} catch (error) {
			client.removeAllListeners();
			client.destroy();
			if (state.client === client) state.client = null;
			if (state.shuttingDown) return;

			const delay = LOGIN_RETRY_DELAYS[Math.min(attempt, LOGIN_RETRY_DELAYS.length - 1)];
			attempt += 1;
			console.error(
				`Discord login failed. The web server will stay online; retrying in ${delay / 1000}s.`,
				error
			);
			await new Promise((resolve) => setTimeout(resolve, delay));
		}
	}
}

function bindInteractionHandler(client: Client) {
	client.removeAllListeners(Events.InteractionCreate);
	client.on(Events.InteractionCreate, async (interaction) => {
		if (interaction.isModalSubmit() && (await handleCryptModal(interaction))) return;
		try {
			if (interaction.isStringSelectMenu() && (await handleCbpSelect(interaction))) return;
			if (interaction.isButton()) {
				if (await handleCbpButton(interaction)) return;
				if (await handleFluerButton(interaction)) return;
				if (await handleSeotdaButton(interaction)) return;
				if (await handleHoldemButton(interaction)) return;
				if (await handleMemoryButton(interaction)) return;
			}
			if (interaction.isModalSubmit() && (await handleCbpModal(interaction))) return;
			if (interaction.isModalSubmit() && (await handleMemoryModal(interaction))) return;
		} catch (error) {
			console.error('Component interaction failed:', error);
			const content = {
				en: 'The request failed. Try again shortly.',
				ko: '요청을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.',
				ja: '操作を完了できませんでした。しばらくしてからお試しください。'
			}[getLanguage(interaction.locale)];
			if (interaction.isRepliable()) {
				if (interaction.replied || interaction.deferred)
					await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
				else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
			}
			return;
		}
		if (interaction.isAutocomplete()) {
			const command = commands.get(interaction.commandName);
			try {
				await command?.autocomplete?.(interaction);
			} catch (error) {
				console.error(`Command ${interaction.commandName} autocomplete failed:`, error);
				if (!interaction.responded) await interaction.respond([]);
			}
			return;
		}
		if (!interaction.isChatInputCommand()) return;

		const command = commands.get(interaction.commandName);

		if (!command) return;

		try {
			await command.execute(interaction);
		} catch (error) {
			console.error(`Command ${interaction.commandName} failed:`, error);
			const messages = {
				en: 'The command could not be completed. Please try again later.',
				ko: '명령을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.',
				ja: 'コマンドを完了できませんでした。しばらくしてからもう一度お試しください。'
			};
			const message = messages[getLanguage(interaction.locale)];
			if (interaction.replied || interaction.deferred) {
				await interaction.followUp({ content: message, flags: MessageFlags.Ephemeral });
			} else {
				await interaction.reply({ content: message, flags: MessageFlags.Ephemeral });
			}
		}
	});
}

export function startBot(): Promise<void> {
	if (state.client?.isReady()) {
		bindInteractionHandler(state.client);
		return Promise.resolve();
	}

	state.startPromise ??= start().catch((cause) => {
		state.startPromise = null;
		throw cause;
	});
	return state.startPromise;
}

export function getClient() {
	return state.client;
}

export { reloadCommands };

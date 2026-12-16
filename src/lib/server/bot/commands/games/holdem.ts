import { randomInt, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
	ActionRowBuilder,
	AttachmentBuilder,
	ButtonBuilder,
	ButtonStyle,
	Locale,
	MessageFlags,
	SlashCommandBuilder,
	type ButtonInteraction,
	type ChatInputCommandInteraction
} from 'discord.js';

const MAX_PLAYERS = 10;
const TABLE_LIFETIME_MS = 60 * 60 * 1000;
const DECK = [...'WXYZ'].flatMap((suit) => [...'234567890JQKA'].map((rank) => suit + rank));
const STREETS = [
	{ count: 0, name: '프리플랍' },
	{ count: 3, name: '플랍' },
	{ count: 4, name: '턴' },
	{ count: 5, name: '리버' }
];

const data = new SlashCommandBuilder()
	.setName('holdem')
	.setNameLocalizations({ [Locale.Korean]: '홀덤', [Locale.Japanese]: 'ホールデム' })
	.setDescription('Deal a Texas Hold’em table.')
	.setDescriptionLocalizations({
		[Locale.Korean]: '텍사스 홀덤 카드를 나눠줍니다.',
		[Locale.Japanese]: 'テキサスホールデムのカードを配ります。'
	})
	.setDMPermission(false)
	.addSubcommand((subcommand) => {
		subcommand
			.setName('deal')
			.setNameLocalizations({ [Locale.Korean]: '나누기', [Locale.Japanese]: '配る' })
			.setDescription('Deal two private cards to each of 2–10 players.')
			.setDescriptionLocalizations({
				[Locale.Korean]: '참가자 2~10명에게 비공개 카드 두 장씩을 나눠줍니다.',
				[Locale.Japanese]: '2〜10人の参加者に手札を2枚ずつ配ります。'
			});
		for (let index = 1; index <= MAX_PLAYERS; index += 1) {
			subcommand.addUserOption((option) =>
				option
					.setName(`player${index}`)
					.setNameLocalizations({
						[Locale.Korean]: `참가자${index}`,
						[Locale.Japanese]: `参加者${index}`
					})
					.setDescription(`Player ${index}.`)
					.setDescriptionLocalizations({
						[Locale.Korean]: `${index}번째 참가자.`,
						[Locale.Japanese]: `${index}人目の参加者。`
					})
					.setRequired(index <= 2)
			);
		}
		return subcommand;
	});

interface Table {
	guildId: string;
	operatorId: string;
	hands: Map<string, string[]>;
	board: string[];
	street: number;
	revealing: boolean;
}

const tables = new Map<string, Table>();

function shuffle() {
	const cards = [...DECK];
	for (let index = cards.length - 1; index > 0; index -= 1) {
		const swap = randomInt(index + 1);
		[cards[index], cards[swap]] = [cards[swap], cards[index]];
	}
	return cards;
}

function cardFiles(cards: string[]) {
	return cards.map((card) => new AttachmentBuilder(join('static', 'playingcard', `${card}.png`)));
}

function tableMessage(id: string, table: Table, street: number) {
	const current = STREETS[street];
	const next = STREETS[street + 1];
	const controls = new ActionRowBuilder<ButtonBuilder>().addComponents(
		new ButtonBuilder()
			.setCustomId(`holdem:view:${id}`)
			.setLabel('내 패 확인')
			.setStyle(ButtonStyle.Primary)
	);
	if (next) {
		controls.addComponents(
			new ButtonBuilder()
				.setCustomId(`holdem:reveal:${id}:${street}`)
				.setLabel(`${next.name} 공개`)
				.setStyle(ButtonStyle.Secondary)
		);
	}

	const players = [...table.hands.keys()].map((userId) => `<@${userId}>`).join(' · ');
	return {
		content: `**텍사스 홀덤 · ${current.name}**\n${players}\n진행자 <@${table.operatorId}> · 버튼은 판을 연 뒤 1시간 동안 사용할 수 있어요.`,
		components: [controls],
		files: cardFiles(table.board.slice(0, current.count)),
		allowedMentions: { parse: [] as [] }
	};
}

async function execute(interaction: ChatInputCommandInteraction) {
	if (!interaction.inCachedGuild() || interaction.options.getSubcommand() !== 'deal') return;

	const players = Array.from({ length: MAX_PLAYERS }, (_, index) =>
		interaction.options.getUser(`player${index + 1}`)
	).filter((user) => user !== null);
	const ids = players.map((user) => user.id);
	if (ids.length < 2 || new Set(ids).size !== ids.length || players.some((user) => user.bot)) {
		await interaction.reply({
			content: '서로 다른 실제 서버 멤버를 2명 이상 지정해 주세요.',
			flags: MessageFlags.Ephemeral
		});
		return;
	}

	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	const channel = interaction.channel;
	if (!channel?.isSendable()) {
		await interaction.editReply('이 채널에는 홀덤 판을 게시할 수 없어요.');
		return;
	}
	await Promise.all(ids.map((id) => interaction.guild.members.fetch({ user: id, force: true })));

	const cards = shuffle();
	const remaining = cards.slice(ids.length * 2);
	const table: Table = {
		guildId: interaction.guildId,
		operatorId: interaction.user.id,
		hands: new Map(ids.map((id, index) => [id, [cards[index], cards[index + ids.length]]])),
		board: [remaining[1], remaining[2], remaining[3], remaining[5], remaining[7]],
		street: 0,
		revealing: false
	};
	const id = randomUUID();
	const message = await channel.send(tableMessage(id, table, 0));
	const key = `${message.id}:${id}`;
	tables.set(key, table);
	setTimeout(() => tables.delete(key), TABLE_LIFETIME_MS).unref();
	await interaction.editReply('홀덤 판을 열고 참가자마다 카드 두 장을 나눴어요.');
}

export async function handleHoldemButton(interaction: ButtonInteraction): Promise<boolean> {
	const [prefix, action, id, street] = interaction.customId.split(':');
	if (prefix !== 'holdem') return false;

	const table = tables.get(`${interaction.message.id}:${id}`);
	const replyPrivately = (content: string) =>
		interaction.reply({ content, flags: MessageFlags.Ephemeral });
	if (!table || table.guildId !== interaction.guildId) {
		await replyPrivately('이 홀덤 판이 만료됐어요. 새 판을 열어 주세요.');
	} else if (action === 'view') {
		const hand = table.hands.get(interaction.user.id);
		if (!hand) {
			await replyPrivately('이 판의 참가자만 자기 패를 볼 수 있어요.');
		} else {
			await interaction.reply({
				content: '내 패 두 장',
				files: cardFiles(hand),
				flags: MessageFlags.Ephemeral
			});
		}
	} else if (action === 'reveal') {
		if (interaction.user.id !== table.operatorId) {
			await replyPrivately('진행자만 공용 카드를 공개할 수 있어요.');
		} else if (table.revealing || street !== String(table.street) || !STREETS[table.street + 1]) {
			await replyPrivately('이미 처리 중이거나 지난 공개 단계예요.');
		} else {
			table.revealing = true;
			try {
				await interaction.deferUpdate();
				await interaction.editReply({
					...tableMessage(id, table, table.street + 1),
					attachments: []
				});
				table.street += 1;
			} finally {
				table.revealing = false;
			}
		}
	} else {
		return false;
	}
	return true;
}

export default { data, execute };

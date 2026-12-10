import { randomInt, randomUUID } from 'node:crypto';
import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	Locale,
	MessageFlags,
	SlashCommandBuilder,
	type ButtonInteraction,
	type ChatInputCommandInteraction
} from 'discord.js';
import {
	createSeotdaSession,
	getSeotdaSession,
	revealSeotdaSecondCard,
	setSeotdaMessageId,
	type SeotdaCard
} from '$lib/server/db/seotda';

const DECK: SeotdaCard[] = [
	'0a',
	'0b',
	'1a',
	'1b',
	'2a',
	'2b',
	'3a',
	'3b',
	'4a',
	'4b',
	'5a',
	'5b',
	'6a',
	'6b',
	'7a',
	'7b',
	'8a',
	'8b',
	'9a',
	'9b'
];
const EMOJI_IDS: Record<SeotdaCard, string> = {
	'0a': '1580492208765796472',
	'0b': '1580492211118940210',
	'1a': '1580492188352258128',
	'1b': '1580492186007376014',
	'2a': '1580492193754386462',
	'2b': '1580492190692679810',
	'3a': '1580492199638999141',
	'3b': '1580493073962508358',
	'4a': '1580492205011898369',
	'4b': '1580492202302251049',
	'5a': '1580492210405773403',
	'5b': '1580492207830343690',
	'6a': '1580492215631745135',
	'6b': '1580492212498595932',
	'7a': '1580492218186072175',
	'7b': '1580492555995455579',
	'8a': '1580492232891310173',
	'8b': '1580492236519510037',
	'9a': '1580492239099002932',
	'9b': '1580492241712062574'
};

const data = new SlashCommandBuilder()
	.setName('seotda')
	.setNameLocalizations({ [Locale.Korean]: '섯다', [Locale.Japanese]: 'ソッタ' })
	.setDescription('Deal two-card Seotda hands.')
	.setDescriptionLocalizations({
		[Locale.Korean]: '두장섯다 패를 나눠줍니다.',
		[Locale.Japanese]: '二枚ソッタの札を配ります。'
	})
	.setDMPermission(false)
	.addSubcommand((subcommand) => {
		subcommand
			.setName('deal')
			.setNameLocalizations({ [Locale.Korean]: '나누기', [Locale.Japanese]: '配る' })
			.setDescription('Start a game and deal one hidden card to each player.')
			.setDescriptionLocalizations({
				[Locale.Korean]: '게임을 열고 참가자에게 패를 나눠줍니다.',
				[Locale.Japanese]: 'ゲームを開始し、参加者に札を配ります。'
			});
		for (let index = 1; index <= 10; index += 1) {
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
					.setRequired(false)
			);
		}
		return subcommand;
	});

function shuffledDeck(): SeotdaCard[] {
	const cards = [...DECK];
	for (let index = cards.length - 1; index > 0; index -= 1) {
		const swapIndex = randomInt(index + 1);
		[cards[index], cards[swapIndex]] = [cards[swapIndex], cards[index]];
	}
	return cards;
}

function cardEmoji(card: SeotdaCard): string {
	return `<:hwatu_${card}:${EMOJI_IDS[card]}>`;
}

function controls(sessionId: string, secondRevealed: boolean) {
	return [
		new ActionRowBuilder<ButtonBuilder>().addComponents(
			new ButtonBuilder()
				.setCustomId(`seotda:view:${sessionId}`)
				.setLabel('내 패 확인')
				.setStyle(ButtonStyle.Primary),
			new ButtonBuilder()
				.setCustomId(`seotda:second:${sessionId}`)
				.setLabel('두 번째 패 공개')
				.setStyle(ButtonStyle.Secondary)
				.setDisabled(secondRevealed),
			new ButtonBuilder()
				.setCustomId(`seotda:show:${sessionId}`)
				.setLabel('내 패 공개')
				.setStyle(ButtonStyle.Success)
				.setDisabled(!secondRevealed)
		)
	];
}

async function execute(interaction: ChatInputCommandInteraction) {
	if (!interaction.inCachedGuild() || interaction.options.getSubcommand() !== 'deal') return;
	const channel = interaction.channel;
	if (!channel?.isSendable()) {
		await interaction.reply({
			content: '이 채널에는 섯다 판을 게시할 수 없습니다.',
			flags: MessageFlags.Ephemeral
		});
		return;
	}

	const participants = Array.from({ length: 10 }, (_, index) =>
		interaction.options.getUser(`player${index + 1}`)
	).filter((user): user is NonNullable<typeof user> => user !== null);
	if (participants.length < 2) {
		await interaction.reply({
			content: '참가자를 2명 이상 지정해 주세요.',
			flags: MessageFlags.Ephemeral
		});
		return;
	}
	if (new Set(participants.map((user) => user.id)).size !== participants.length) {
		await interaction.reply({
			content: '같은 참가자를 두 번 지정할 수 없습니다.',
			flags: MessageFlags.Ephemeral
		});
		return;
	}
	if (participants.some((user) => user.bot)) {
		await interaction.reply({
			content: '봇 계정은 참가자로 지정할 수 없습니다.',
			flags: MessageFlags.Ephemeral
		});
		return;
	}

	const members = await Promise.all(
		participants.map((user) => interaction.guild.members.fetch({ user: user.id, force: true }))
	);
	if (members.some((member) => member.user.bot)) {
		await interaction.reply({
			content: '봇 계정은 참가자로 지정할 수 없습니다.',
			flags: MessageFlags.Ephemeral
		});
		return;
	}

	const sessionId = randomUUID();
	const shuffled = shuffledDeck();
	const hands = Object.fromEntries(
		participants.map((user, index) => [
			user.id,
			[shuffled[index], shuffled[index + participants.length]]
		])
	) as Record<string, [SeotdaCard, SeotdaCard]>;
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	await createSeotdaSession({
		id: sessionId,
		guildId: interaction.guildId,
		channelId: channel.id,
		operatorId: interaction.user.id,
		participantIds: participants.map((user) => user.id),
		hands
	});
	const message = await channel.send({
		content: `🎴 **두장섯다**\n참가자: ${participants.map((user) => `<@${user.id}>`).join(' · ')}\n처음에는 각자 한 장만 확인할 수 있습니다.`,
		components: controls(sessionId, false),
		allowedMentions: { users: participants.map((user) => user.id) }
	});
	await setSeotdaMessageId(interaction.guildId, sessionId, message.id);
	await interaction.editReply(
		'두장섯다 판을 열고 패를 나눴어요. 참가자에게 채널의 **「내 패 확인」** 버튼을 눌러 달라고 해 주세요.'
	);
}

export async function handleSeotdaButton(interaction: ButtonInteraction): Promise<boolean> {
	const [prefix, operation, sessionId] = interaction.customId.split(':');
	if (prefix !== 'seotda' || !['view', 'second', 'show'].includes(operation)) return false;
	if (!interaction.guildId) {
		await interaction.reply({
			content: '서버에서만 사용할 수 있습니다.',
			flags: MessageFlags.Ephemeral
		});
		return true;
	}
	const session = await getSeotdaSession(interaction.guildId, sessionId);
	if (!session) {
		await interaction.reply({
			content: '이 섯다 판을 찾을 수 없습니다.',
			flags: MessageFlags.Ephemeral
		});
		return true;
	}
	if (session.messageId && session.messageId !== interaction.message.id) {
		await interaction.reply({
			content: '이 버튼은 해당 섯다 판에서 사용할 수 없습니다.',
			flags: MessageFlags.Ephemeral
		});
		return true;
	}

	if (operation === 'second') {
		if (interaction.user.id !== session.operatorId) {
			await interaction.reply({
				content: '운영자만 두 번째 패를 공개할 수 있습니다.',
				flags: MessageFlags.Ephemeral
			});
			return true;
		}
		if (session.secondRevealed) {
			await interaction.reply({
				content: '두 번째 패는 이미 공개됐습니다.',
				flags: MessageFlags.Ephemeral
			});
			return true;
		}
		await interaction.deferUpdate();
		await revealSeotdaSecondCard(interaction.guildId, session.id);
		await interaction.message.edit({
			content: `🎴 **두장섯다 — 두 번째 패 공개**\n참가자: ${session.participantIds.map((id) => `<@${id}>`).join(' · ')}\n각자 「내 패 확인」을 눌러 자기 패를 확인하세요. 원하는 사람은 「내 패 공개」로 패를 공개할 수 있습니다.`,
			components: controls(session.id, true),
			allowedMentions: { users: [] }
		});
		return true;
	}

	if (!session.participantIds.includes(interaction.user.id)) {
		await interaction.reply({
			content: '이 판의 참가자만 패를 확인하거나 공개할 수 있습니다.',
			flags: MessageFlags.Ephemeral
		});
		return true;
	}
	const hand = session.hands[interaction.user.id];
	if (!hand) {
		await interaction.reply({
			content: '배정된 패를 찾을 수 없습니다.',
			flags: MessageFlags.Ephemeral
		});
		return true;
	}

	if (operation === 'view') {
		const cards = session.secondRevealed ? hand.map(cardEmoji).join(' ') : cardEmoji(hand[0]);
		await interaction.reply({
			content: session.secondRevealed
				? `네 패: ${cards}`
				: `첫 번째 패: ${cards}\n두 번째 패는 운영자가 공개하면 확인할 수 있어요.`,
			flags: MessageFlags.Ephemeral
		});
		return true;
	}
	if (!session.secondRevealed) {
		await interaction.reply({
			content: '운영자가 두 번째 패를 공개한 뒤에 패를 공개할 수 있습니다.',
			flags: MessageFlags.Ephemeral
		});
		return true;
	}
	await interaction.reply({
		content: `🎴 <@${interaction.user.id}>의 패 공개: ${hand.map(cardEmoji).join(' ')}`,
		allowedMentions: { users: [] }
	});
	return true;
}

export default { data, execute };

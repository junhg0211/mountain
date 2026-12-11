import { getCurrencyUnit } from '../../../db/guild-settings';
import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	MessageFlags,
	SlashCommandBuilder,
	type ButtonInteraction,
	type ChatInputCommandInteraction
} from 'discord.js';
import { getLanguage } from '../../i18n';
import { ensureUser } from '../../../db/users';
import { verifiedActor, verifiedRecipient } from '../../../betting/interface';
import { errorMessage, localized, type Language } from '../../../betting/messages';
import { CbpError } from '../../../betting/storage';
import { SETTLEMENT_BURN_PERCENT } from '../../../betting/protocol';
import { fluerOverview } from '../../../betting/view';
import { confirmFluerPurchase, createFluerQuote } from '../../../economy/fluer/purchase';
import { transferFluer } from '../../../economy/fluer/transfer';
import { describe } from './cbp-options';

const data = describe(
	new SlashCommandBuilder(),
	['fluer', '플루어', 'フルーア'],
	['Fluer balance, purchase, and transfer.', 'Fluer 잔액·구매·송금.', 'Fluerの残高・購入・送金。']
)
	.addSubcommand((c) =>
		describe(
			c,
			['balance', '잔액', '残高'],
			[
				'View your Fluer balance and today’s wagers.',
				'내 Fluer 잔액과 오늘 베팅액 확인.',
				'Fluer残高と今日のベット額を表示します。'
			]
		)
	)
	.addSubcommand((c) =>
		describe(
			c,
			['buy', '구매', '購入'],
			[
				'Get a quote for a Fluer purchase.',
				'Fluer 구매 견적을 확인합니다.',
				'Fluer購入を見積もります。'
			]
		)
	)
	.addSubcommand((c) =>
		describe(
			c,
			['info', '정보', '情報'],
			[
				'View the Fluer policy and supply.',
				'Fluer 정책과 유통량을 확인합니다.',
				'Fluerの方針と流通量を表示します。'
			]
		)
	)
	.addSubcommand((c) =>
		describe(
			c,
			['pay', '송금', '送金'],
			[
				'Send Fluer to a member of this server.',
				'이 서버의 다른 멤버에게 Fluer를 보냅니다.',
				'サーバーのメンバーにFluerを送ります。'
			]
		)
			.addUserOption((o) =>
				describe(
					o,
					['recipient', '받는-사람', '受取人'],
					['The recipient.', '받는 멤버.', '受取人。']
				).setRequired(true)
			)
			.addStringOption((o) =>
				describe(
					o,
					['amount', '수량', '数量'],
					['Positive whole Fluer amount.', '양의 정수 Fluer 수량.', '正の整数のFluer数量。']
				).setRequired(true)
			)
	);

function receiptText(
	receipt: { price: string; quantity: string },
	language: Language,
	unit: string
) {
	return localized(
		language,
		`Burned ${receipt.price} ${unit} and credited ${receipt.quantity} ƒ.`,
		`${receipt.price} ${unit}을 소각하고 ${receipt.quantity} ƒ를 지급했습니다.`,
		`${receipt.price} ${unit}を焼却し、${receipt.quantity} ƒを付与しました。`
	);
}

async function execute(interaction: ChatInputCommandInteraction) {
	const language = getLanguage(interaction.locale);
	const t = (en: string, ko: string, ja: string) => localized(language, en, ko, ja);
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	try {
		if (!interaction.guildId) throw new CbpError('membership');
		const { guildId, userId } = await verifiedActor(interaction.guildId, interaction.user.id);
		await ensureUser(
			userId,
			interaction.user.globalName || interaction.user.username,
			interaction.user.displayAvatarURL()
		);
		const command = interaction.options.getSubcommand();
		if (command === 'buy') {
			const unit = await getCurrencyUnit(guildId);
			const quote = await createFluerQuote(guildId, userId);
			const button = new ButtonBuilder()
				.setCustomId(`cbp:buy:${quote.id}`)
				.setStyle(ButtonStyle.Primary)
				.setLabel(t('Confirm purchase', '구매 확인', '購入を確認'));
			await interaction.editReply({
				content: t(
					`${quote.price} ${unit} will be burned to issue ${quote.quantity} ƒ at ${quote.rate} ƒ/${unit}. Conversion back is unavailable.`,
					`${quote.price} ${unit}을 소각하고 ${quote.quantity} ƒ를 지급합니다. 구매율 ${quote.rate} ƒ/${unit}. 역환전은 불가능합니다.`,
					`${quote.price} ${unit}を焼却し、${quote.rate} ƒ/${unit}で${quote.quantity} ƒを付与します。逆両替はできません。`
				),
				components: [new ActionRowBuilder<ButtonBuilder>().addComponents(button)],
				allowedMentions: { parse: [] }
			});
			return;
		}
		if (command === 'pay') {
			const recipient = interaction.options.getUser('recipient', true).id;
			await verifiedRecipient(guildId, recipient);
			const amount = await transferFluer(
				guildId,
				userId,
				recipient,
				interaction.options.getString('amount', true),
				interaction.id
			);
			await interaction.editReply({
				content: t(
					`Sent ${amount} ƒ to <@${recipient}>.`,
					`<@${recipient}>님에게 ${amount} ƒ를 보냈습니다.`,
					`<@${recipient}>に${amount} ƒを送りました。`
				),
				allowedMentions: { parse: [] }
			});
			return;
		}
		const wallet = await fluerOverview(guildId, userId);
		const lines = [
			`${t('Balance', '잔액', '残高')} ${wallet.balance} ƒ`,
			`${t('Wagered today', '오늘 베팅액', '今日のベット額')} ${wallet.wagered} ƒ · ${wallet.date} KST`
		];
		if (command === 'info') {
			lines.push(
				`${t('Purchase rate', '구매율', '購入率')} ${wallet.purchaseRate} ƒ/${wallet.currencyUnit} · ${wallet.rateUpdatedAt}`,
				`${t('Purchase lot', '구매 단위', '購入単位')} ${wallet.purchasePrice} ${wallet.currencyUnit} → ${wallet.purchaseQuantity} ƒ`,
				`${t('Attendance reward', '출석 보상', '出席報酬')} ${wallet.attendanceReward} ƒ`,
				`${t('Supply / minted / burned', '유통 / 발행 / 소각', '流通 / 発行 / 焼却')} ${wallet.totalSupply} / ${wallet.totalMinted} / ${wallet.totalBurned} ƒ`,
				t(
					`Settlements burn ${SETTLEMENT_BURN_PERCENT}% of escrow. Conversion back is unavailable.`,
					`정산 시 판돈의 ${SETTLEMENT_BURN_PERCENT}%를 소각합니다. 역환전은 불가능합니다.`,
					`精算時に掛け金の${SETTLEMENT_BURN_PERCENT}%を焼却します。逆両替はできません。`
				)
			);
			if (!wallet.purchaseEnabled)
				lines.push(t('Purchases are disabled.', '구매가 중지되어 있습니다.', '購入は停止中です。'));
			if (wallet.purchaseLimit !== null)
				lines.push(
					`${t('Daily purchase limit', '일일 구매 한도', '一日の購入上限')} ${wallet.purchaseLimit} ƒ`
				);
		}
		await interaction.editReply({ content: lines.join('\n'), allowedMentions: { parse: [] } });
	} catch (error) {
		const message = errorMessage(error, language);
		if (!message) throw error;
		await interaction.editReply(message);
	}
}

export async function handleFluerButton(interaction: ButtonInteraction) {
	if (!interaction.customId.startsWith('cbp:buy:')) return false;
	const language = getLanguage(interaction.locale);
	await interaction.deferUpdate();
	try {
		if (!interaction.guildId) throw new CbpError('membership');
		const { guildId, userId } = await verifiedActor(interaction.guildId, interaction.user.id);
		const unit = await getCurrencyUnit(guildId);
		const receipt = await confirmFluerPurchase(
			guildId,
			userId,
			interaction.customId.slice('cbp:buy:'.length)
		);
		await interaction.editReply({
			content: receiptText(receipt, language, unit),
			components: [],
			allowedMentions: { parse: [] }
		});
	} catch (error) {
		const message = errorMessage(error, language);
		if (!message) throw error;
		await interaction.followUp({ content: message, flags: MessageFlags.Ephemeral });
	}
	return true;
}

export default { data, execute };

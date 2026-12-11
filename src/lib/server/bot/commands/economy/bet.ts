import { parseReservation, reservationLabel } from '../../../../economy/betting-reservations';
import {
	ActionRowBuilder,
	ButtonBuilder,
	ButtonStyle,
	DiscordAPIError,
	escapeMarkdown,
	MessageFlags,
	ModalBuilder,
	SlashCommandBuilder,
	StringSelectMenuBuilder,
	TextInputBuilder,
	TextInputStyle,
	type AutocompleteInteraction,
	type StringSelectMenuInteraction,
	type ButtonInteraction,
	type ModalSubmitInteraction,
	type ChatInputCommandInteraction
} from 'discord.js';
import { getLanguage } from '../../i18n';
import { ensureUser } from '../../../db/users';
import {
	automaticNextRoundText,
	personalButtons,
	publicDashboard,
	queueAttachment,
	queueText,
	refreshDiscordDashboard
} from '../../../betting/discord-dashboard';
import { readDiscordContext, selectDiscordContext } from '../../../betting/discord-context';
import { applyMutation, startInput, verifiedActor } from '../../../betting/interface';
import { errorMessage, localized, statusLabel, type Language } from '../../../betting/messages';
import { ACTIONS, type BettingAction } from '../../../betting/protocol';
import { createSession, type Mutation } from '../../../betting/service';
import { CbpError } from '../../../betting/storage';
import { listSessions, sessionView, type SessionView } from '../../../betting/view';
import { publishBettingUpdate } from '../../../realtime';
import { conditionOptions, describe, entryOption, sessionOption, turnOption } from './cbp-options';

const data = describe(
	new SlashCommandBuilder(),
	['bet', '베팅', 'ベット'],
	[
		'Play Fluer games using the Counter-based Betting Protocol.',
		'Fluer 카운터 베팅 게임을 이용합니다.',
		'Fluerのカウンターベットを利用します。'
	]
)
	.addSubcommand((c) =>
		describe(
			c,
			['create', '개설', '作成'],
			['Open a game session.', '게임을 개설합니다.', 'ゲームを作成します。']
		).addStringOption((o) =>
			describe(o, ['title', '이름', '名前'], ['Game title.', '게임 이름.', 'ゲーム名。'])
				.setRequired(true)
				.setMaxLength(80)
		)
	)
	.addSubcommand((c) =>
		describe(
			c,
			['dashboard', '대시보드', 'ダッシュボード'],
			[
				'Show the game list or game dashboard.',
				'게임 목록 또는 대시보드를 표시합니다.',
				'ゲーム一覧またはダッシュボードを表示します。'
			]
		)
			.addStringOption((o) => sessionOption(o, false))
			.addBooleanOption((o) =>
				describe(
					o,
					['publish', '게시', '公開'],
					[
						'Publish a shared dashboard in this channel.',
						'이 채널에 공유 대시보드를 게시합니다.',
						'このチャンネルにダッシュボードを公開します。'
					]
				)
			)
	)
	.addSubcommand((c) =>
		describe(
			c,
			['join', '참가', '参加'],
			['Opt into the next round.', '다음 판에 참가합니다.', '次のラウンドに参加します。']
		).addStringOption(sessionOption)
	)
	.addSubcommand((c) =>
		describe(
			c,
			['leave', '이탈', '退出'],
			[
				'Withdraw from the next round.',
				'다음 판 참가를 취소합니다.',
				'次のラウンドへの参加を取り消します。'
			]
		).addStringOption(sessionOption)
	)
	.addSubcommand((c) =>
		describe(
			c,
			['start', '시작', '開始'],
			[
				'Start the next queued round.',
				'대기열의 다음 판을 시작합니다.',
				'キューの次のラウンドを開始します。'
			]
		).addStringOption(sessionOption)
	)
	.addSubcommand((c) =>
		describe(
			c,
			['fold', '기권', 'フォールド'],
			['Fold your hand.', '이번 판에서 기권합니다.', 'このラウンドをフォールドします。']
		)
			.addStringOption(sessionOption)
			.addStringOption(turnOption)
	)
	.addSubcommand((c) =>
		describe(
			c,
			['call', '수락', 'コール'],
			['Match the current counter.', '현재 카운터를 수락합니다.', '現在のカウンターに合わせます。']
		)
			.addStringOption(sessionOption)
			.addStringOption(turnOption)
	)
	.addSubcommand((c) =>
		describe(
			c,
			['up', '인상', 'アップ'],
			['Raise the counter by one.', '카운터를 1 올립니다.', 'カウンターを1上げます。']
		)
			.addStringOption(sessionOption)
			.addStringOption(turnOption)
	)
	.addSubcommand((c) =>
		describe(
			c,
			['jump', '도약', 'ジャンプ'],
			['Raise the counter by two.', '카운터를 2 올립니다.', 'カウンターを2上げます。']
		)
			.addStringOption(sessionOption)
			.addStringOption(turnOption)
	)
	.addSubcommand((c) =>
		describe(
			c,
			['all-in', '올인', 'オールイン'],
			[
				'Commit all available Fluer toward the current call.',
				'현재 Call에 가능한 전액을 냅니다.',
				'現在のコールに可能な全額を出します。'
			]
		)
			.addStringOption(sessionOption)
			.addStringOption(turnOption)
	)
	.addSubcommand((c) =>
		describe(
			c,
			['result', '결과', '結果'],
			[
				'Select winners and settle the round.',
				'승자를 선택하고 판을 정산합니다.',
				'勝者を選んでラウンドを精算します。'
			]
		)
			.addStringOption((o) =>
				describe(
					o,
					['winners', '승자', '勝者'],
					[
						'Space-separated winner IDs or mentions.',
						'승자의 ID 또는 멘션을 공백으로 구분합니다.',
						'勝者のIDまたはメンションを空白で区切ります。'
					]
				)
					.setRequired(true)
					.setMaxLength(500)
			)
			.addStringOption(sessionOption)
			.addStringOption(turnOption)
	)
	.addSubcommand((c) =>
		describe(
			c,
			['settle', '정산', '精算'],
			[
				'Settle a round with a previously saved result.',
				'이전에 저장된 결과로 판을 정산합니다.',
				'以前に保存した結果でラウンドを精算します。'
			]
		)
			.addStringOption(sessionOption)
			.addStringOption(turnOption)
	)
	.addSubcommand((c) =>
		describe(
			c,
			['cancel', '취소', '取消'],
			[
				'Cancel the round and refund all stakes.',
				'판을 무효화하고 모든 판돈을 환불합니다.',
				'ラウンドを無効にし掛け金を返します。'
			]
		)
			.addStringOption(sessionOption)
			.addStringOption(turnOption)
	)
	.addSubcommandGroup((group) =>
		describe(
			group,
			['queue', '대기열', 'キュー'],
			['Manage round conditions.', '판 조건을 관리합니다.', 'ラウンド条件を管理します。']
		)
			.addSubcommand((c) =>
				describe(
					c,
					['list', '목록', '一覧'],
					[
						'Show all queued conditions.',
						'대기 중인 조건을 모두 표시합니다.',
						'待機中の条件をすべて表示します。'
					]
				).addStringOption(sessionOption)
			)
			.addSubcommand((c) =>
				conditionOptions(
					describe(
						c,
						['add', '추가', '追加'],
						[
							'Append a round condition.',
							'대기열 끝에 조건을 추가합니다.',
							'キューの末尾に条件を追加します。'
						]
					)
				).addStringOption(sessionOption)
			)
			.addSubcommand((c) =>
				conditionOptions(
					describe(
						c,
						['edit', '수정', '編集'],
						[
							'Edit a queued condition.',
							'대기 중인 조건을 수정합니다.',
							'待機中の条件を編集します。'
						]
					).addStringOption(entryOption)
				).addStringOption(sessionOption)
			)
			.addSubcommand((c) =>
				describe(
					c,
					['delete', '삭제', '削除'],
					[
						'Delete a queued condition.',
						'대기 중인 조건을 삭제합니다.',
						'待機中の条件を削除します。'
					]
				)
					.addStringOption(entryOption)
					.addStringOption(sessionOption)
			)
			.addSubcommand((c) =>
				describe(
					c,
					['move', '이동', '移動'],
					[
						'Change a condition’s position in the queue.',
						'조건의 대기 순번을 바꿉니다.',
						'条件のキュー内の順番を変更します。'
					]
				)
					.addStringOption(entryOption)
					.addIntegerOption((o) =>
						describe(
							o,
							['position', '순번', '順番'],
							[
								'New queue position starting at 1.',
								'1부터 시작하는 새 대기 순번.',
								'1から始まる変更後の順番。'
							]
						)
							.setRequired(true)
							.setMinValue(1)
					)
					.addStringOption(sessionOption)
			)
	);

function renderQueue(view: SessionView, language: Language) {
	const content = automaticNextRoundText(view, language) ?? queueText(view);
	if (!content)
		return {
			content: localized(
				language,
				'The queue is empty.',
				'대기열이 비어 있습니다.',
				'キューは空です。'
			)
		};
	if (content.length <= 1850) return { content };
	return {
		content: localized(language, 'Full condition queue', '전체 조건 대기열', '全条件キュー'),
		files: [queueAttachment(view)]
	};
}

function gameLabel(game: Awaited<ReturnType<typeof listSessions>>[number], language: Language) {
	return `${game.ownerName} · ${statusLabel(game.status, language)} · #${game.sequence}`.slice(
		0,
		100
	);
}

async function gamePicker(guildId: string, userId: string, language: Language, page = 0) {
	const [games, selected] = await Promise.all([
		listSessions(guildId),
		readDiscordContext(guildId, userId)
	]);
	const t = (en: string, ko: string, ja: string) => localized(language, en, ko, ja);
	const size = 25;
	page = Math.min(Math.max(page, 0), Math.max(0, Math.ceil(games.length / size) - 1));
	const components: (
		| ActionRowBuilder<StringSelectMenuBuilder>
		| ActionRowBuilder<ButtonBuilder>
	)[] = [];
	if (games.length)
		components.push(
			new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
				new StringSelectMenuBuilder()
					.setCustomId('cbp:select')
					.setPlaceholder(t('Choose a game', '게임 선택', 'ゲームを選択'))
					.addOptions(
						games.slice(page * size, (page + 1) * size).map((game) => ({
							label: game.title,
							description: gameLabel(game, language),
							value: game.id,
							default: game.id === selected
						}))
					)
			)
		);
	if (games.length > size)
		components.push(
			new ActionRowBuilder<ButtonBuilder>().addComponents(
				new ButtonBuilder()
					.setStyle(ButtonStyle.Secondary)
					.setCustomId(`cbp:games:${page - 1}`)
					.setLabel(t('Previous', '이전', '前へ'))
					.setDisabled(page === 0),
				new ButtonBuilder()
					.setStyle(ButtonStyle.Secondary)
					.setCustomId(`cbp:games:${page + 1}`)
					.setLabel(t('Next', '다음', '次へ'))
					.setDisabled((page + 1) * size >= games.length)
			)
		);
	const current = games.find((game) => game.id === selected);
	if (current)
		components.push(
			new ActionRowBuilder<ButtonBuilder>().addComponents(
				new ButtonBuilder()
					.setStyle(ButtonStyle.Primary)
					.setCustomId(`cbp:refresh:${current.id}`)
					.setLabel(t('Resume selected game', '선택한 게임 열기', '選択したゲームを開く'))
			)
		);
	return {
		content: games.length
			? t(
					'Choose an open game by name.',
					'열려 있는 게임을 이름으로 선택하세요.',
					'開催中のゲームを名前で選択してください。'
				) +
				(current
					? `
${t('Selected', '선택 중', '選択中')} · **${escapeMarkdown(current.title)}**`
					: '')
			: t('No open games.', '열려 있는 게임이 없습니다.', '開催中のゲームはありません。'),
		components,
		allowedMentions: { parse: [] as [] }
	};
}

async function autocomplete(interaction: AutocompleteInteraction) {
	if (!interaction.guildId || interaction.options.getFocused(true).name !== 'game') {
		await interaction.respond([]);
		return;
	}
	await verifiedActor(interaction.guildId, interaction.user.id, {
		allowCached: true,
		management: false
	});
	const search = interaction.options.getFocused().toLowerCase();
	const language = getLanguage(interaction.locale);
	const games = await listSessions(interaction.guildId);
	await interaction.respond(
		games
			.filter((game) => game.title.toLowerCase().includes(search))
			.slice(0, 25)
			.map((game) => ({
				name: `${game.title} · ${gameLabel(game, language)}`.slice(0, 100),
				value: game.id
			}))
	);
}

function personalPanel(view: SessionView, language: Language, canManage: boolean) {
	const p = view.personal!;
	const t = (en: string, ko: string, ja: string) => localized(language, en, ko, ja);
	const lines = [
		`**${escapeMarkdown(view.title)}**`,
		`**${t('Fluer balance', 'Fluer 잔액', 'Fluer残高')}** ${p.balance} ƒ`,
		`${t('Wagered today', '오늘 베팅액', '今日のベット額')} ${p.wagered} ƒ`,
		`${t('Committed / maximum additional', '현재 지불액 / 최대 추가 부담액', '支払済み / 最大追加負担')} ${p.committed} / ${p.maximumAdditional} ƒ`,
		`${t('Purchase rate', '구매율', '購入率')} ${p.purchaseRate} ƒ/${p.currencyUnit}`,
		view.round
			? `${t('Stage', '베팅 단계', 'ベット段階')} ${view.round.stage} · N = ${view.round.counter} · ${view.round.target} ƒ`
			: ''
	];
	if (view.actions.some((action) => action.action === 'ALL_IN' && action.eligible))
		lines.push(
			t(
				'All-in keeps you eligible for the pot and ends your betting turns.',
				'올인하면 승자 자격을 유지하며 추가 베팅은 하지 않습니다.',
				'オールイン後は勝者の資格を保ち、追加の手番はありません。'
			)
		);
	const host = canManage || view.ownerId === view.userId;
	const round = view.round;
	if (round) lines.push(statusLabel(round.status, language));
	if (round?.status === 'SETTLED') {
		const payouts = view.participants.filter((player) => player.payout !== null);
		lines.push(payouts.map((player) => `<@${player.userId}> +${player.payout} ƒ`).join(' · '));
	}
	if (!view.active && !view.ended) {
		lines.push(
			`${t('Joined', '참가', '参加')} · ${view.lobby.length} · ${p.joined ? t('You are in', '참가 중', '参加中') : t('You have not joined', '참가 전', '未参加')}`
		);
		const condition = view.upcoming?.condition;
		if (condition)
			lines.push(
				`${t('Next round', '다음 판', '次のラウンド')} · ${condition.baseAmount} ƒ · Jump ×${condition.multiplier} · N≤${condition.maxCounter}`
			);
	}
	if (round?.allCalled) lines.push(`**✓ ${t('All called', '전원 콜', '全員コール')}**`);
	else if (round?.endedByFold)
		lines.push(
			`**✓ ${t('Betting stage complete after a fold', '기권으로 베팅 단계 종료', 'フォールドでベット段階終了')}**`
		);
	if (round?.turnUserId)
		lines.push(
			`${t('Turn', '차례', '手番')} · <@${round.turnUserId}>${round.turnDeadline ? ` · <t:${Math.ceil(round.turnDeadline / 1000)}:R>` : ''}`
		);
	const components: (
		| ActionRowBuilder<ButtonBuilder>
		| ActionRowBuilder<StringSelectMenuBuilder>
	)[] = personalButtons(view, language, host);
	const controls = new ActionRowBuilder<ButtonBuilder>().addComponents(
		new ButtonBuilder()
			.setStyle(ButtonStyle.Secondary)
			.setCustomId('cbp:games:0')
			.setLabel(t('Open games', '게임 목록', 'ゲーム一覧')),
		new ButtonBuilder()
			.setStyle(ButtonStyle.Secondary)
			.setCustomId(`cbp:refresh:${view.id}`)
			.setLabel(t('Refresh', '새로고침', '更新')),
		new ButtonBuilder()
			.setStyle(ButtonStyle.Secondary)
			.setCustomId(`cbp:queue:${view.id}`)
			.setLabel(t('Conditions', '판 조건', '条件'))
	);
	if (host && view.active && round)
		controls.addComponents(
			new ButtonBuilder()
				.setStyle(ButtonStyle.Danger)
				.setCustomId(`cbp:cancel:${view.id}:${round.token}`)
				.setLabel(t('Cancel round', '판 무효화', 'ラウンド取消'))
		);
	if (view.ownerId === view.userId && !view.ended)
		controls.addComponents(
			new ButtonBuilder()
				.setStyle(ButtonStyle.Secondary)
				.setCustomId(`cbp:condition:${view.id}:${view.version}`)
				.setLabel(t('Add condition', '판 조건 추가', '条件追加'))
		);
	if (host && (round?.status === 'BETTING_CLOSED' || round?.status === 'SETTLEMENT_PENDING')) {
		const winners = view.participants.filter((player) => !player.folded);
		if (winners.length)
			components.push(
				new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
					new StringSelectMenuBuilder()
						.setCustomId(`cbp:winners:${view.id}:${round.token}`)
						.setPlaceholder(
							t('Select winners and settle', '승자 선택 및 즉시 정산', '勝者の選択と精算')
						)
						.setMaxValues(winners.length)
						.addOptions(
							winners.map((player) => ({ label: player.name.slice(0, 100), value: player.userId }))
						)
				)
			);
	}
	if (round?.status === 'BETTING' && (p.canReserve || p.reservedAction)) {
		const reservationRow = new ActionRowBuilder<ButtonBuilder>();
		if (p.canReserve)
			reservationRow.addComponents(
				new ButtonBuilder()
					.setStyle(ButtonStyle.Secondary)
					.setCustomId(
						`cbp:reservation:${view.id}:${view.sequence}:${round.stage}:${p.reservationCeiling ?? round.counter}`
					)
					.setLabel(t('Reserve action', '행동 예약', 'アクション予約'))
			);
		if (p.reservedAction) {
			reservationRow.addComponents(
				new ButtonBuilder()
					.setStyle(ButtonStyle.Secondary)
					.setCustomId(`cbp:reserve:${view.id}:${view.sequence}:${round.stage}:clear`)
					.setLabel(t('Clear reservation', '예약 취소', '予約取消'))
			);
			const label = reservationLabel(p.reservedAction, t('Call', '콜', 'コール'));
			const overflow =
				p.reservedAction === 'CALL_FOLD'
					? t('fold above', '초과 시 폴드', '超過時フォールド')
					: t('choose above', '초과 시 직접 선택', '超過時は手動');
			lines.push(
				`${t('Reserved', '예약 중', '予約中')} · ${label}${p.reservationCeiling === null ? '' : ` ≤ ${p.reservationCeiling} · ${overflow}`}`
			);
		}
		components.push(reservationRow);
	}
	components.push(controls);

	return {
		content: lines.filter(Boolean).join('\n'),
		components,
		allowedMentions: { parse: [] as [] }
	};
}

async function execute(interaction: ChatInputCommandInteraction) {
	const language = getLanguage(interaction.locale);
	const t = (en: string, ko: string, ja: string) => localized(language, en, ko, ja);
	await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	try {
		if (!interaction.guildId) throw new CbpError('membership');
		const actor = await verifiedActor(interaction.guildId, interaction.user.id);
		const { guildId, userId } = actor;
		await ensureUser(
			userId,
			interaction.user.globalName || interaction.user.username,
			interaction.user.displayAvatarURL()
		);
		const command = interaction.options.getSubcommand();
		const group = interaction.options.getSubcommandGroup();
		if (command === 'create') {
			const id = await createSession(
				actor,
				interaction.options.getString('title', true),
				interaction.id
			);
			publishBettingUpdate(guildId, id);
			await selectDiscordContext(guildId, userId, id);
			await interaction.editReply(
				personalPanel(
					await sessionView({ guildId, sessionId: id }, userId),
					language,
					actor.canManage
				)
			);
			return;
		}
		const explicitGame = interaction.options.getString('game');
		const sessionId = explicitGame ?? (await readDiscordContext(guildId, userId));
		if (
			!sessionId ||
			(command === 'dashboard' && !explicitGame && !interaction.options.getBoolean('publish'))
		) {
			await interaction.editReply(await gamePicker(guildId, userId, language));
			return;
		}
		const key = { guildId, sessionId };
		const action = command.toUpperCase().replace('-', '_') as BettingAction;
		if (!group && ACTIONS.includes(action)) {
			await applyMutation(actor, sessionId, interaction.id, {
				operation: 'act',
				turn: interaction.options.getString('turn') ?? (await sessionView(key)).round?.token ?? '',
				action
			});
			await interaction.editReply(
				personalPanel(await sessionView(key, userId), language, actor.canManage)
			);
			return;
		}
		const view = await sessionView(key, userId);
		if (command === 'dashboard') {
			if (!interaction.options.getBoolean('publish')) {
				await selectDiscordContext(guildId, userId, sessionId);
				await interaction.editReply(personalPanel(view, language, actor.canManage));
				return;
			}
			if (view.ownerId !== userId && !actor.canManage) throw new CbpError('permission');
			if (view.dashboard) {
				try {
					await refreshDiscordDashboard(key);
					await interaction.editReply(
						`https://discord.com/channels/${guildId}/${view.dashboard.channelId}/${view.dashboard.messageId}`
					);
					return;
				} catch (error) {
					if (!(error instanceof DiscordAPIError) || ![10003, 10008].includes(Number(error.code)))
						throw error;
				}
			}
			const channel = interaction.channel;
			if (!channel?.isSendable()) throw new CbpError('invalid');
			const message = await channel.send(publicDashboard(guildId, view, language));
			await applyMutation(actor, sessionId, interaction.id, {
				operation: 'dashboard',
				channelId: message.channelId,
				messageId: message.id,
				locale: language
			});
			await interaction.editReply(message.url);
			return;
		}
		if (group === 'queue' && command === 'list') {
			await interaction.editReply(renderQueue(view, language));
			return;
		}
		const input = await readMutation(interaction, actor, sessionId, view, command, group);
		await applyMutation(actor, sessionId, interaction.id, input);
		await interaction.editReply(
			personalPanel(await sessionView(key, userId), language, actor.canManage)
		);
	} catch (error) {
		const message = errorMessage(error, language);
		if (!message) throw error;
		await interaction.editReply(message);
	}
}

async function readMutation(
	interaction: ChatInputCommandInteraction,
	actor: Awaited<ReturnType<typeof verifiedActor>>,
	sessionId: string,
	view: SessionView,
	command: string,
	group: string | null
): Promise<Mutation> {
	const options = interaction.options;
	const version = view.version;
	if (group === 'queue') {
		switch (command) {
			case 'add':
			case 'edit':
				return {
					operation: command === 'add' ? 'queue-add' : 'queue-edit',
					version,
					entryId: options.getString('entry') ?? undefined,
					base: options.getString('base', true),
					multiplier: options.getString('multiplier') ?? '',
					maxCounter: options.getInteger('max-counter', true)
				};
			case 'delete':
				return { operation: 'queue-delete', version, entryId: options.getString('entry', true) };
			case 'move':
				return {
					operation: 'queue-move',
					version,
					entryId: options.getString('entry', true),
					position: options.getInteger('position', true)
				};
		}
	}
	switch (command) {
		case 'join':
		case 'leave':
			return { operation: command, sequence: view.sequence };
		case 'start':
			return startInput(actor, sessionId, version);
		case 'result':
			return {
				operation: command,
				turn: options.getString('turn') ?? view.round?.token ?? '',
				winners: options
					.getString('winners', true)
					.trim()
					.split(/[\s,]+/)
					.map((value) => value.replace(/^<@!?(\d+)>$/, '$1'))
			};
		case 'settle':
		case 'cancel':
			return { operation: command, turn: options.getString('turn') ?? view.round?.token ?? '' };
		default:
			throw new CbpError('invalid');
	}
}

function conditionModal(sessionId: string, version: string, language: Language) {
	const t = (en: string, ko: string, ja: string) => localized(language, en, ko, ja);
	return new ModalBuilder()
		.setCustomId(`cbp:condition:${sessionId}:${version}`)
		.setTitle(t('Add round condition', '판 조건 추가', 'ラウンド条件を追加'))
		.addComponents(
			new ActionRowBuilder<TextInputBuilder>().addComponents(
				new TextInputBuilder()
					.setCustomId('base')
					.setStyle(TextInputStyle.Short)
					.setLabel(t('Base stake (Fluer)', '기본금 (Fluer)', '基本額 (Fluer)'))
					.setMaxLength(20)
			),
			new ActionRowBuilder<TextInputBuilder>().addComponents(
				new TextInputBuilder()
					.setCustomId('multiplier')
					.setStyle(TextInputStyle.Short)
					.setLabel(t('Jump multiplier', 'Jump 배수', 'Jump倍率'))
					.setMaxLength(12)
					.setValue('2')
			),
			new ActionRowBuilder<TextInputBuilder>().addComponents(
				new TextInputBuilder()
					.setCustomId('max-counter')
					.setStyle(TextInputStyle.Short)
					.setLabel(t('Maximum counter', '최대 카운터', '最大カウンター'))
					.setMaxLength(2)
					.setValue('6')
			)
		);
}

function reservationPicker(
	sessionId: string,
	sequence: string,
	stage: string,
	ceiling: string,
	language: Language
) {
	const t = (en: string, ko: string, ja: string) => localized(language, en, ko, ja);
	const turn = `${sessionId}:${sequence}:${stage}`;
	return {
		content: t(
			'Choose an action. For Call, choose what to do above the limit, then enter your maximum counter.',
			'예약할 행동을 고르세요. 콜은 한도 초과 시 처리를 선택한 뒤 최대 카운터를 입력합니다.',
			'予約するアクションを選んでください。コールは超過時の処理を選んでから最大カウンターを入力します。'
		),
		components: [
			new ActionRowBuilder<ButtonBuilder>().addComponents(
				new ButtonBuilder()
					.setStyle(ButtonStyle.Primary)
					.setCustomId(`cbp:call-limit:${turn}:${ceiling}:manual`)
					.setLabel(
						t('Call · choose above limit', '콜 · 초과 시 직접 선택', 'コール・超過時は手動')
					),
				new ButtonBuilder()
					.setStyle(ButtonStyle.Secondary)
					.setCustomId(`cbp:call-limit:${turn}:${ceiling}:fold`)
					.setLabel(t('Call · fold above limit', '콜 · 초과 시 폴드', 'コール・超過時はフォールド'))
			),
			new ActionRowBuilder<ButtonBuilder>().addComponents(
				...(['FOLD', 'UP', 'JUMP'] as const).map((action) =>
					new ButtonBuilder()
						.setStyle(ButtonStyle.Secondary)
						.setCustomId(`cbp:reserve:${turn}:${action}`)
						.setLabel(action)
				),
				new ButtonBuilder()
					.setStyle(ButtonStyle.Secondary)
					.setCustomId(`cbp:refresh:${sessionId}`)
					.setLabel(t('Back', '뒤로', '戻る'))
			)
		],
		allowedMentions: { parse: [] as [] }
	};
}

function reservationModal(
	sessionId: string,
	sequence: string,
	stage: string,
	ceiling: string,
	overflow: 'manual' | 'fold',
	language: Language
) {
	const t = (en: string, ko: string, ja: string) => localized(language, en, ko, ja);
	return new ModalBuilder()
		.setCustomId(`cbp:call-limit:${sessionId}:${sequence}:${stage}:${overflow}`)
		.setTitle(
			overflow === 'fold'
				? t('Call · fold above limit', '콜 · 초과 시 폴드', 'コール・超過時はフォールド')
				: t('Call · choose above limit', '콜 · 초과 시 직접 선택', 'コール・超過時は手動')
		)
		.addComponents(
			new ActionRowBuilder<TextInputBuilder>().addComponents(
				new TextInputBuilder()
					.setCustomId('ceiling')
					.setLabel(t('Maximum counter for Call', '콜할 최대 카운터', 'コールする最大カウンター'))
					.setStyle(TextInputStyle.Short)
					.setValue(ceiling)
					.setMaxLength(2)
					.setRequired(true)
			)
		);
}

export async function handleCbpModal(interaction: ModalSubmitInteraction) {
	const [prefix, operation, sessionId, version, stage, overflow] = interaction.customId.split(':');
	if (prefix !== 'cbp' || !['condition', 'call-limit'].includes(operation)) return false;
	const language = getLanguage(interaction.locale);
	if (!interaction.isFromMessage()) return false;
	await interaction.deferUpdate();
	try {
		if (!interaction.guildId) throw new CbpError('membership');
		const actor = await verifiedActor(interaction.guildId, interaction.user.id);
		if (operation === 'call-limit') {
			const reservation = parseReservation(
				'CALL',
				interaction.fields.getTextInputValue('ceiling').trim(),
				overflow
			);
			if (!reservation) throw new CbpError('invalid');
			await applyMutation(actor, sessionId, interaction.id, {
				operation: 'reserve',
				sequence: Number(version),
				stage: Number(stage),
				...reservation
			});
		} else {
			const maxCounter = interaction.fields.getTextInputValue('max-counter').trim();
			if (!/^\d{1,2}$/.test(maxCounter)) throw new CbpError('invalid');
			await applyMutation(actor, sessionId, interaction.id, {
				operation: 'queue-add',
				version: Number(version),
				base: interaction.fields.getTextInputValue('base').trim(),
				multiplier: interaction.fields.getTextInputValue('multiplier').trim(),
				maxCounter: Number(maxCounter)
			});
		}
		const view = await sessionView({ guildId: actor.guildId, sessionId }, actor.userId);
		await interaction.editReply(personalPanel(view, language, actor.canManage));
	} catch (error) {
		const message = errorMessage(error, language);
		if (!message) throw error;
		await interaction.followUp({ content: message, flags: MessageFlags.Ephemeral });
	}
	return true;
}

export async function handleCbpSelect(interaction: StringSelectMenuInteraction) {
	const [prefix, operation, sessionId, sequence, revision] = interaction.customId.split(':');
	if (prefix !== 'cbp' || !['select', 'winners'].includes(operation)) return false;
	const language = getLanguage(interaction.locale);
	await interaction.deferUpdate();
	try {
		if (!interaction.guildId) throw new CbpError('membership');
		const actor = await verifiedActor(interaction.guildId, interaction.user.id);
		const { guildId, userId } = actor;
		const id = operation === 'select' ? interaction.values[0] : sessionId;
		if (operation === 'select') await selectDiscordContext(guildId, userId, id);
		else
			await applyMutation(actor, id, interaction.id, {
				operation: 'result',
				winners: interaction.values,
				turn: `${sequence}:${revision}`
			});
		await interaction.editReply(
			personalPanel(
				await sessionView({ guildId, sessionId: id }, userId),
				language,
				actor.canManage
			)
		);
	} catch (error) {
		const message = errorMessage(error, language);
		if (!message) throw error;
		await interaction.followUp({ content: message, flags: MessageFlags.Ephemeral });
	}
	return true;
}

export async function handleCbpButton(interaction: ButtonInteraction) {
	const [prefix, operation, sessionId, sequence, revision, rawAction, overflow] =
		interaction.customId.split(':');
	if (
		prefix === 'cbp' &&
		operation === 'call-limit' &&
		(overflow === 'manual' || overflow === 'fold')
	) {
		const ceiling = /^\d{1,2}$/.test(rawAction) ? rawAction : '0';
		await interaction.showModal(
			reservationModal(
				sessionId,
				sequence,
				revision,
				ceiling,
				overflow,
				getLanguage(interaction.locale)
			)
		);
		return true;
	}
	if (prefix === 'cbp' && operation === 'condition') {
		await interaction.showModal(
			conditionModal(sessionId, sequence, getLanguage(interaction.locale))
		);
		return true;
	}
	const publicButton = operation === 'panel' || operation === 'queue';
	if (
		prefix !== 'cbp' ||
		![
			'panel',
			'queue',
			'games',
			'refresh',
			'act',
			'reserve',
			'reservation',
			'advance',
			'finish',
			'finish-reservation',
			'reopen',
			'end',
			'join',
			'leave',
			'start',
			'cancel'
		].includes(operation)
	)
		return false;
	const language = getLanguage(interaction.locale);
	if (publicButton) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	else await interaction.deferUpdate();
	try {
		if (!interaction.guildId) throw new CbpError('membership');
		const actor = await verifiedActor(interaction.guildId, interaction.user.id);
		const key = { guildId: actor.guildId, sessionId };
		if (operation === 'games') {
			await interaction.editReply(
				await gamePicker(actor.guildId, actor.userId, language, Number(sessionId))
			);
			return true;
		}
		if (operation === 'reservation') {
			const view = await sessionView(key, actor.userId);
			if (view.sequence !== Number(sequence) || view.round?.stage !== Number(revision))
				throw new CbpError('stale');
			if (!view.personal?.canReserve) throw new CbpError('state');
			await interaction.editReply(
				reservationPicker(
					sessionId,
					sequence,
					revision,
					String(view.personal.reservationCeiling ?? view.round.counter),
					language
				)
			);
			return true;
		}
		const turn = `${sequence}:${revision}`;
		let mutation: Mutation | undefined;
		if (operation === 'act') {
			const action = rawAction as BettingAction;
			if (!ACTIONS.includes(action)) throw new CbpError('invalid');
			mutation = { operation, action, turn };
		} else if (operation === 'reserve') {
			const reservation =
				rawAction === 'clear' ? { action: null } : parseReservation(rawAction, '', 'manual');
			if (!reservation) throw new CbpError('stale');
			mutation = { operation, sequence: Number(sequence), stage: Number(revision), ...reservation };
		} else if (operation === 'finish-reservation') {
			if (rawAction !== 'on' && rawAction !== 'off') throw new CbpError('invalid');
			mutation = { operation, turn, enabled: rawAction === 'on' };
		} else if (operation === 'end') mutation = { operation, version: Number(sequence) };
		else if (operation === 'join' || operation === 'leave')
			mutation = { operation, sequence: Number(sequence) };
		else if (operation === 'start') mutation = await startInput(actor, sessionId, Number(sequence));
		else if (
			operation === 'advance' ||
			operation === 'finish' ||
			operation === 'reopen' ||
			operation === 'cancel'
		)
			mutation = { operation, turn };
		if (mutation) {
			// A participant can join straight from a published dashboard without using a slash command.
			if (operation === 'join')
				await ensureUser(
					actor.userId,
					interaction.user.globalName || interaction.user.username,
					interaction.user.displayAvatarURL()
				);
			await applyMutation(actor, sessionId, interaction.id, mutation);
		}
		const view = await sessionView(key, actor.userId);
		if (operation === 'panel' && !view.ended)
			await selectDiscordContext(actor.guildId, actor.userId, sessionId);
		await interaction.editReply(
			operation === 'queue'
				? renderQueue(view, language)
				: personalPanel(view, language, actor.canManage)
		);
	} catch (error) {
		const message = errorMessage(error, language);
		if (!message) throw error;
		if (publicButton) await interaction.editReply(message);
		else await interaction.followUp({ content: message, flags: MessageFlags.Ephemeral });
	}
	return true;
}

export default { data, execute, autocomplete };

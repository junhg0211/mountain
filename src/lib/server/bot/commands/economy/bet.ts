import {
	DiscordAPIError,
	MessageFlags,
	SlashCommandBuilder,
	type ButtonInteraction,
	type ChatInputCommandInteraction
} from 'discord.js';
import { getLanguage } from '../../i18n';
import { ensureUser } from '../../../db/users';
import {
	automaticNextRoundText,
	dashboardLink,
	personalButtons,
	publicDashboard,
	queueAttachment,
	queueText,
	refreshDiscordDashboard
} from '../../../betting/discord-dashboard';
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
			.addStringOption(sessionOption)
			.addStringOption(turnOption)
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
					).addStringOption(sessionOption)
				)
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
					)
						.addStringOption(sessionOption)
						.addStringOption(entryOption)
				)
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
					.addStringOption(sessionOption)
					.addStringOption(entryOption)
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
					.addStringOption(sessionOption)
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

function personalPanel(view: SessionView, language: Language, canManage: boolean) {
	const p = view.personal!;
	const t = (en: string, ko: string, ja: string) => localized(language, en, ko, ja);
	const lines = [
		`**${t('Fluer balance', 'Fluer 잔액', 'Fluer残高')}** ${p.balance} ƒ`,
		`${t('Wagered today / remaining', '오늘 베팅액 / 남은 한도', '今日のベット額 / 残り上限')} ${p.wagered} / ${p.allowance} ƒ`,
		`${t('Committed / maximum additional', '현재 지불액 / 최대 추가 부담액', '支払済み / 最大追加負担')} ${p.committed} / ${p.maximumAdditional} ƒ`,
		`${t('Purchase rate', '구매율', '購入率')} ${p.purchaseRate} ƒ/TOKUN`,
		view.round
			? `${t('Stage', '베팅 단계', 'ベット段階')} ${view.round.stage} · N = ${view.round.counter} · ${view.round.target} ƒ · \`${view.round.token}\``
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
	return {
		content: lines.filter(Boolean).join('\n'),
		components: personalButtons(view, language, canManage || view.ownerId === view.userId),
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
			await interaction.editReply(
				`${t('Game created', '게임 개설 완료', 'ゲームを作成しました')} · \`${id}\`${dashboardLink(guildId, id) ? ` · ${dashboardLink(guildId, id)}` : ''}`
			);
			return;
		}
		const sessionId = interaction.options.getString('game');
		if (command === 'dashboard' && !sessionId && !interaction.options.getBoolean('publish')) {
			const sessions = await listSessions(guildId);
			const content = sessions
				.slice(0, 12)
				.map(
					(s) =>
						`${s.title.slice(0, 32)} · \`${s.id}\` · #${s.sequence} · ${statusLabel(s.status, language)} · ${s.participantCount} · ${s.pot} ƒ`
				)
				.join('\n');
			await interaction.editReply({
				content:
					content || t('No games yet.', '아직 개설된 게임이 없습니다.', 'ゲームはまだありません。'),
				allowedMentions: { parse: [] }
			});
			return;
		}
		if (!sessionId) throw new CbpError('invalid');
		const key = { guildId, sessionId };
		const action = command.toUpperCase().replace('-', '_') as BettingAction;
		if (!group && ACTIONS.includes(action)) {
			await applyMutation(actor, sessionId, interaction.id, {
				operation: 'act',
				turn: interaction.options.getString('turn', true),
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
				await interaction.editReply(publicDashboard(guildId, view, language));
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
		const updated = await sessionView(key);
		await interaction.editReply({
			content: `${t('Game updated.', '게임이 갱신되었습니다.', 'ゲームを更新しました。')}${updated.round ? ` · \`${updated.round.token}\`` : ''}`,
			allowedMentions: { parse: [] }
		});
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
				turn: options.getString('turn', true),
				winners: options
					.getString('winners', true)
					.trim()
					.split(/[\s,]+/)
					.map((value) => value.replace(/^<@!?(\d+)>$/, '$1'))
			};
		case 'settle':
		case 'cancel':
			return { operation: command, turn: options.getString('turn', true) };
		default:
			throw new CbpError('invalid');
	}
}

export async function handleCbpButton(interaction: ButtonInteraction) {
	const [prefix, operation, sessionId, sequence, revision, rawAction] =
		interaction.customId.split(':');
	if (
		prefix !== 'cbp' ||
		!['panel', 'queue', 'act', 'advance', 'finish', 'end'].includes(operation)
	)
		return false;
	const language = getLanguage(interaction.locale);
	const editPanel = ['act', 'advance', 'finish', 'end'].includes(operation);
	if (editPanel) await interaction.deferUpdate();
	else await interaction.deferReply({ flags: MessageFlags.Ephemeral });
	try {
		if (!interaction.guildId) throw new CbpError('membership');
		const actor = await verifiedActor(interaction.guildId, interaction.user.id);
		const key = { guildId: actor.guildId, sessionId };
		if (operation === 'act') {
			const action = rawAction as BettingAction;
			if (!ACTIONS.includes(action)) throw new CbpError('invalid');
			await applyMutation(actor, sessionId, interaction.id, {
				operation: 'act',
				action,
				turn: `${sequence}:${revision}`
			});
		} else if (operation === 'end') {
			await applyMutation(actor, sessionId, interaction.id, {
				operation,
				version: Number(sequence)
			});
		} else if (operation === 'advance' || operation === 'finish') {
			await applyMutation(actor, sessionId, interaction.id, {
				operation,
				turn: `${sequence}:${revision}`
			});
		}
		const view = await sessionView(key, actor.userId);
		await interaction.editReply(
			operation === 'queue'
				? renderQueue(view, language)
				: personalPanel(view, language, actor.canManage)
		);
	} catch (error) {
		const message = errorMessage(error, language);
		if (!message) throw error;
		if (editPanel) await interaction.followUp({ content: message, flags: MessageFlags.Ephemeral });
		else await interaction.editReply(message);
	}
	return true;
}

export default { data, execute };

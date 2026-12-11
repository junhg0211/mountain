import {
	AttachmentBuilder,
	Locale,
	MessageFlags,
	PermissionsBitField,
	SlashCommandBuilder,
	type AutocompleteInteraction,
	type ChatInputCommandInteraction
} from 'discord.js';
import {
	deleteGuildMemo,
	getGuildMemo,
	listGuildMemos,
	searchGuildMemoKeys,
	saveGuildMemo
} from '$lib/server/db/guild-memos';
import { getLanguage } from '$lib/server/bot/i18n';

const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

async function readAttachment(url: string) {
	const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
	if (!response.ok || !response.body)
		throw new Error(`Could not fetch memo attachment (${response.status}).`);
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let totalBytes = 0;
	while (true) {
		const { done, value } = await reader.read();
		if (done) break;
		totalBytes += value.byteLength;
		if (totalBytes > MAX_ATTACHMENT_BYTES) {
			await reader.cancel();
			return null;
		}
		chunks.push(value);
	}
	const bytes = new Uint8Array(totalBytes);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}
const data = new SlashCommandBuilder()
	.setName('memo')
	.setNameLocalizations({ [Locale.Korean]: '메모', [Locale.Japanese]: 'メモ' })
	.setDescription('Save and retrieve shared text and files for this server.')
	.setDescriptionLocalizations({
		[Locale.Korean]: '이 서버에서 문자열과 파일을 별칭으로 저장하고 불러옵니다.',
		[Locale.Japanese]: 'このサーバーでテキストやファイルをキーに保存・呼び出します。'
	})
	.addSubcommand((subcommand) =>
		subcommand
			.setName('save')
			.setNameLocalizations({ [Locale.Korean]: '저장', [Locale.Japanese]: '保存' })
			.setDescription('Save or replace a memo.')
			.setDescriptionLocalizations({
				[Locale.Korean]: '별칭에 문자열이나 파일을 저장합니다.',
				[Locale.Japanese]: 'キーにテキストやファイルを保存します。'
			})
			.addStringOption((option) =>
				option
					.setName('key')
					.setNameLocalizations({ [Locale.Korean]: '별칭', [Locale.Japanese]: 'キー' })
					.setDescription('Name used to retrieve this memo.')
					.setDescriptionLocalizations({
						[Locale.Korean]: '메모를 불러올 때 사용할 이름입니다.',
						[Locale.Japanese]: 'メモを呼び出すときに使う名前です。'
					})
					.setMinLength(1)
					.setMaxLength(100)
					.setRequired(true)
			)
			.addStringOption((option) =>
				option
					.setName('text')
					.setNameLocalizations({ [Locale.Korean]: '문자열', [Locale.Japanese]: 'テキスト' })
					.setDescription('Text to save (up to 4,000 characters).')
					.setDescriptionLocalizations({
						[Locale.Korean]: '저장할 문자열입니다 (최대 4,000자).',
						[Locale.Japanese]: '保存するテキストです（最大4,000文字）。'
					})
					.setMaxLength(4000)
			)
			.addAttachmentOption((option) =>
				option
					.setName('file')
					.setNameLocalizations({ [Locale.Korean]: '파일', [Locale.Japanese]: 'ファイル' })
					.setDescription('Optional file to save (up to 8 MiB).')
					.setDescriptionLocalizations({
						[Locale.Korean]: '함께 저장할 파일입니다 (최대 8 MiB).',
						[Locale.Japanese]: '一緒に保存するファイルです（最大8 MiB）。'
					})
			)
	)
	.addSubcommand((subcommand) =>
		subcommand
			.setName('get')
			.setNameLocalizations({ [Locale.Korean]: '불러오기', [Locale.Japanese]: '呼び出す' })
			.setDescription('Retrieve a memo by its key.')
			.setDescriptionLocalizations({
				[Locale.Korean]: '별칭으로 저장한 내용을 공개 채널에 불러옵니다.',
				[Locale.Japanese]: 'キーで保存した内容をチャンネルに呼び出します。'
			})
			.addStringOption((option) =>
				option
					.setName('key')
					.setNameLocalizations({ [Locale.Korean]: '별칭', [Locale.Japanese]: 'キー' })
					.setDescription('Name of the memo to retrieve.')
					.setDescriptionLocalizations({
						[Locale.Korean]: '불러올 메모의 이름입니다.',
						[Locale.Japanese]: '呼び出すメモの名前です。'
					})
					.setMinLength(1)
					.setMaxLength(100)
					.setRequired(true)
					.setAutocomplete(true)
			)
			.addBooleanOption((option) =>
				option
					.setName('private')
					.setNameLocalizations({ [Locale.Korean]: '비공개', [Locale.Japanese]: '非公開' })
					.setDescription('Show the memo only to you. Defaults to public.')
					.setDescriptionLocalizations({
						[Locale.Korean]: '나에게만 메모를 보여줍니다. 기본값은 공개입니다.',
						[Locale.Japanese]: '自分にだけメモを表示します。既定では公開です。'
					})
			)
	)
	.addSubcommand((subcommand) =>
		subcommand
			.setName('list')
			.setNameLocalizations({ [Locale.Korean]: '목록', [Locale.Japanese]: '一覧' })
			.setDescription('List saved memo keys in this server.')
			.setDescriptionLocalizations({
				[Locale.Korean]: '이 서버에 저장된 메모 별칭을 확인합니다.',
				[Locale.Japanese]: 'このサーバーに保存されたメモのキーを表示します。'
			})
	)
	.addSubcommand((subcommand) =>
		subcommand
			.setName('delete')
			.setNameLocalizations({ [Locale.Korean]: '삭제', [Locale.Japanese]: '削除' })
			.setDescription('Delete a saved memo.')
			.setDescriptionLocalizations({
				[Locale.Korean]: '저장한 메모를 삭제합니다.',
				[Locale.Japanese]: '保存したメモを削除します。'
			})
			.addStringOption((option) =>
				option
					.setName('key')
					.setNameLocalizations({ [Locale.Korean]: '별칭', [Locale.Japanese]: 'キー' })
					.setDescription('Name of the memo to delete.')
					.setDescriptionLocalizations({
						[Locale.Korean]: '삭제할 메모의 이름입니다.',
						[Locale.Japanese]: '削除するメモの名前です。'
					})
					.setMinLength(1)
					.setMaxLength(100)
					.setRequired(true)
			)
	)
	.setDMPermission(false);

function getKey(interaction: ChatInputCommandInteraction) {
	return interaction.options.getString('key', true).trim().toLowerCase();
}

function canManage(interaction: ChatInputCommandInteraction) {
	return interaction.memberPermissions?.has(PermissionsBitField.Flags.ManageGuild) ?? false;
}

async function execute(interaction: ChatInputCommandInteraction) {
	if (!interaction.guildId) return;
	const lang = getLanguage(interaction.locale);
	const subcommand = interaction.options.getSubcommand();
	const key = subcommand === 'list' ? '' : getKey(interaction);

	if (subcommand === 'save') {
		const rawText = interaction.options.getString('text');
		const text = rawText && rawText.trim() ? rawText : null;
		const upload = interaction.options.getAttachment('file');
		if ((!text && !upload) || !key) {
			await interaction.reply({
				content: !key
					? {
							en: 'Enter a memo key containing a visible character.',
							ko: '별칭에는 보이는 문자를 하나 이상 입력해 주세요.',
							ja: 'キーには表示可能な文字を1文字以上入力してください。'
						}[lang]
					: {
							en: 'Add text or attach a file to save.',
							ko: '저장할 문자열을 입력하거나 파일을 첨부해 주세요.',
							ja: '保存するテキストを入力するか、ファイルを添付してください。'
						}[lang],
				flags: MessageFlags.Ephemeral
			});
			return;
		}
		if (upload && upload.size > MAX_ATTACHMENT_BYTES) {
			await interaction.reply({
				content: {
					en: 'Files must be 8 MiB or smaller.',
					ko: '파일 크기는 8 MiB 이하여야 합니다.',
					ja: 'ファイルは8 MiB以下にしてください。'
				}[lang],
				flags: MessageFlags.Ephemeral
			});
			return;
		}
		await interaction.deferReply({ flags: MessageFlags.Ephemeral });

		let attachment = null;
		if (upload) {
			const bytes = await readAttachment(upload.url);
			if (!bytes) {
				await interaction.editReply({
					content: {
						en: 'Files must be 8 MiB or smaller.',
						ko: '파일 크기는 8 MiB 이하여야 합니다.',
						ja: 'ファイルは8 MiB以下にしてください。'
					}[lang]
				});
				return;
			}
			const name = upload.name.split(/[\\/]/).pop()?.slice(0, 255) || 'attachment';
			attachment = { name, type: upload.contentType, data: bytes };
		}
		const result = await saveGuildMemo({
			guildId: interaction.guildId,
			key,
			content: text,
			ownerId: interaction.user.id,
			canManage: canManage(interaction),
			attachment
		});
		if (result === 'forbidden') {
			await interaction.editReply({
				content: {
					en: 'Only the author or a server manager can replace this memo.',
					ko: '이 메모는 작성자나 서버 관리자만 바꿀 수 있어요.',
					ja: 'このメモを変更できるのは作成者またはサーバー管理者のみです。'
				}[lang]
			});
			return;
		}
		await interaction.editReply({
			content: {
				en: `Saved memo **${key}**.`,
				ko: `메모 **${key}**을(를) ${result === 'created' ? '저장했어요' : '수정했어요'}.`,
				ja: `メモ **${key}**を${result === 'created' ? '保存しました' : '更新しました'}。`
			}[lang]
		});
		return;
	}

	if (subcommand === 'get') {
		await interaction.deferReply({
			flags: interaction.options.getBoolean('private') ? MessageFlags.Ephemeral : undefined
		});
		const memo = await getGuildMemo(interaction.guildId, key);
		if (!memo) {
			await interaction.editReply({
				content: {
					en: `No memo named **${key}** exists.`,
					ko: `**${key}** 메모가 없어요.`,
					ja: `**${key}**というメモはありません。`
				}[lang]
			});
			return;
		}
		const files: AttachmentBuilder[] = [];
		let content = `**${memo.key}**`;
		if (memo.content) {
			if (memo.content.length <= 1800) content += `\n${memo.content}`;
			else
				files.push(
					new AttachmentBuilder(Buffer.from(memo.content, 'utf8'), { name: `${memo.key}.txt` })
				);
		}
		if (memo.attachmentData && memo.attachmentName)
			files.push(
				new AttachmentBuilder(Buffer.from(memo.attachmentData), { name: memo.attachmentName })
			);
		await interaction.editReply({ content, files, allowedMentions: { parse: [] } });
		return;
	}

	if (subcommand === 'list') {
		const { keys, hasMore } = await listGuildMemos(interaction.guildId);
		await interaction.reply({
			content: keys.length
				? `${lang === 'ko' ? '저장된 메모' : lang === 'ja' ? '保存済みメモ' : 'Saved memos'}:\n${keys.map((memoKey: string) => `• ${memoKey}`).join('\n')}${hasMore ? '\n…' : ''}`
				: {
						en: 'There are no saved memos.',
						ko: '저장된 메모가 없어요.',
						ja: '保存されたメモはありません。'
					}[lang],
			flags: MessageFlags.Ephemeral
		});
		return;
	}

	const result = await deleteGuildMemo({
		guildId: interaction.guildId,
		key,
		userId: interaction.user.id,
		canManage: canManage(interaction)
	});
	const messages = {
		missing: {
			en: `No memo named **${key}** exists.`,
			ko: `**${key}** 메모가 없어요.`,
			ja: `**${key}**というメモはありません。`
		},
		forbidden: {
			en: 'Only the author or a server manager can delete this memo.',
			ko: '이 메모는 작성자나 서버 관리자만 삭제할 수 있어요.',
			ja: 'このメモを削除できるのは作成者またはサーバー管理者のみです。'
		},
		deleted: {
			en: `Deleted memo **${key}**.`,
			ko: `메모 **${key}**을(를) 삭제했어요.`,
			ja: `メモ **${key}**を削除しました。`
		}
	} as const;
	await interaction.reply({ content: messages[result][lang], flags: MessageFlags.Ephemeral });
}

async function autocomplete(interaction: AutocompleteInteraction) {
	if (!interaction.guildId) {
		await interaction.respond([]);
		return;
	}
	const query = interaction.options.getFocused().trim().toLowerCase();
	const keys = await searchGuildMemoKeys(interaction.guildId, query);
	await interaction.respond(keys.map((key) => ({ name: key, value: key })));
}

export default { data, execute, autocomplete };

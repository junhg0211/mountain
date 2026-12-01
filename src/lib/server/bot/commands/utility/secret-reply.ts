import {
	AttachmentBuilder,
	MessageFlags,
	type InteractionEditReplyOptions,
	type InteractionReplyOptions
} from 'discord.js';

type SecretReplyInteraction = {
	editReply(options: InteractionEditReplyOptions): Promise<unknown>;
	followUp(options: InteractionReplyOptions): Promise<unknown>;
};

function codeBlock(value: string) {
	const longestBacktickRun = Math.max(
		0,
		...[...value.matchAll(/`+/g)].map((match) => match[0].length)
	);
	const fence = '`'.repeat(Math.max(3, longestBacktickRun + 1));
	return `${fence}\n${value}\n${fence}`;
}

export async function sendSecretReply(
	interaction: SecretReplyInteraction,
	status: string,
	label: string,
	value: string,
	attachmentName?: string
) {
	await interaction.editReply({ content: status, allowedMentions: { parse: [] } });
	const content = `${label}:\n${codeBlock(value)}`;
	if (content.length <= 2000) {
		await interaction.followUp({
			content,
			flags: MessageFlags.Ephemeral,
			allowedMentions: { parse: [] }
		});
		return;
	}
	await interaction.followUp({
		content: `${label}이(가) Discord 메시지 길이 제한을 초과해 파일로 첨부되었습니다.`,
		flags: MessageFlags.Ephemeral,
		allowedMentions: { parse: [] },
		files: [
			new AttachmentBuilder(Buffer.from(value, 'utf8'), { name: attachmentName ?? 'secret.txt' })
		]
	});
}

export { codeBlock };

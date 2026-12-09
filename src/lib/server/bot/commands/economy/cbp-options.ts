import {
	Locale,
	type SlashCommandStringOption,
	type SlashCommandSubcommandBuilder
} from 'discord.js';

type Translation = readonly [en: string, ko: string, ja: string];

export function describe<
	T extends {
		setName(name: string): T;
		setDescription(description: string): T;
		setNameLocalizations(localizations: { ko: string; ja: string }): T;
		setDescriptionLocalizations(localizations: { ko: string; ja: string }): T;
	}
>(builder: T, names: Translation, descriptions: Translation): T {
	return builder
		.setName(names[0])
		.setDescription(descriptions[0])
		.setNameLocalizations({ [Locale.Korean]: names[1], [Locale.Japanese]: names[2] })
		.setDescriptionLocalizations({
			[Locale.Korean]: descriptions[1],
			[Locale.Japanese]: descriptions[2]
		});
}

export const sessionOption = (option: SlashCommandStringOption, required = true) =>
	describe(
		option,
		['game', '게임', 'ゲーム'],
		[
			'Game ID from the dashboard.',
			'대시보드에 표시된 게임 ID.',
			'ダッシュボードに表示されたゲームID。'
		]
	)
		.setMinLength(36)
		.setMaxLength(36)
		.setRequired(required);

export const turnOption = (option: SlashCommandStringOption) =>
	describe(
		option,
		['turn', '턴', '手番'],
		[
			'Round:revision shown on the dashboard.',
			'대시보드에 표시된 판:버전.',
			'ダッシュボードに表示されたラウンド:版。'
		]
	).setRequired(true);

export const entryOption = (option: SlashCommandStringOption) =>
	describe(
		option,
		['entry', '조건', '条件'],
		['Queue entry ID.', '대기 조건 ID.', 'キューの条件ID。']
	)
		.setMinLength(36)
		.setMaxLength(36)
		.setRequired(true);

export function conditionOptions(command: SlashCommandSubcommandBuilder) {
	return command
		.addStringOption((o) =>
			describe(
				o,
				['base', '기본금', '基本額'],
				[
					'Positive whole Fluer base stake.',
					'Fluer 단위의 양의 정수 기본금.',
					'Fluer単位の正の整数の基本額。'
				]
			).setRequired(true)
		)
		.addIntegerOption((o) =>
			describe(
				o,
				['max-counter', '최대-카운터', '最大カウンター'],
				['Maximum allowed counter.', '허용할 최대 카운터.', 'カウンターの上限。']
			)
				.setMinValue(0)
				.setMaxValue(64)
				.setRequired(true)
		)
		.addStringOption((o) =>
			describe(
				o,
				['multiplier', '배수', '倍率'],
				[
					'Jump multiplier, with up to three decimal places.',
					'Jump 배수. 소수 세 자리까지 입력할 수 있습니다.',
					'Jump倍率。小数第3位まで指定できます。'
				]
			)
		);
}

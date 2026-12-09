import type { SupportedLanguage } from '../bot/i18n';
import { isDiscordGuildUnavailable } from '../discord/guild-lookups';
import { InsufficientBalanceError } from '../db/accounts';
import { FluerTransferError } from '../economy/fluer/transfer';
import { FluerError } from '../economy/fluer/wallet';
import { CbpError } from './storage';

export type Language = SupportedLanguage;
export function localized(language: Language, en: string, ko: string, ja: string) {
	return { en, ko, ja }[language];
}

export function errorMessage(error: unknown, language: Language): string | null {
	const t = (en: string, ko: string, ja: string) => localized(language, en, ko, ja);
	if (isDiscordGuildUnavailable(error))
		return t(
			'Discord membership verification is temporarily unavailable. Try again shortly.',
			'Discord 서버 멤버십을 확인하는 중입니다. 잠시 후 다시 시도해 주세요.',
			'Discordのサーバーメンバー確認が一時的にできません。しばらくしてから再試行してください。'
		);
	if (error instanceof InsufficientBalanceError)
		return t('Insufficient TOKUN.', 'TOKUN 잔액이 부족합니다.', 'TOKUNの残高が不足しています。');
	if (error instanceof FluerTransferError)
		return t(
			'Check the Fluer transfer details.',
			'Fluer 송금 정보를 확인해 주세요.',
			'Fluerの送金内容を確認してください。'
		);
	if (error instanceof FluerError) {
		return {
			balance: t(
				'Insufficient Fluer.',
				'Fluer 잔액이 부족합니다.',
				'Fluerの残高が不足しています。'
			),
			range: t(
				'Amount exceeds the supported range.',
				'지원하는 금액 범위를 초과했습니다.',
				'対応金額の上限を超えました。'
			),
			'purchase-disabled': t(
				'Fluer purchases are disabled.',
				'Fluer 구매가 비활성화되어 있습니다.',
				'Fluerの購入は無効です。'
			),
			quote: t(
				'This quote expired or changed. Request a new quote.',
				'견적이 만료되었거나 변경되었습니다. 새 견적을 받아 주세요.',
				'見積もりの期限切れまたは条件変更です。新しい見積もりを取得してください。'
			),
			'purchase-limit': t(
				'Daily Fluer purchase limit exceeded.',
				'Fluer 일일 구매 한도를 초과했습니다.',
				'Fluerの一日購入上限を超えました。'
			)
		}[error.code];
	}
	if (!(error instanceof CbpError)) return null;
	return {
		maintenance: t(
			'Legacy escrow is awaiting migration.',
			'기존 판돈을 이전하는 중입니다.',
			'旧システムの掛け金は移行待ちです。'
		),
		'not-found': t('Game not found.', '게임을 찾을 수 없습니다.', 'ゲームが見つかりません。'),
		permission: t(
			'You lack permission for this operation.',
			'이 작업을 수행할 권한이 없습니다.',
			'この操作を行う権限がありません。'
		),
		invalid: t(
			'Check your input and try again.',
			'입력값을 확인해 주세요.',
			'入力内容を確認してください。'
		),
		stale: t(
			'Game state changed. Use the latest dashboard or version.',
			'게임 상태가 변경되었습니다. 최신 화면 또는 버전을 사용해 주세요.',
			'ゲームの状態が変わりました。最新の画面またはバージョンを使用してください。'
		),
		state: t(
			'This operation is unavailable in the current state.',
			'현재 상태에서는 이 작업을 할 수 없습니다.',
			'現在の状態ではこの操作を実行できません。'
		),
		turn: t(
			'Only the current player can act.',
			'현재 차례의 플레이어만 행동할 수 있습니다.',
			'手番のプレイヤーのみ操作できます。'
		),
		timeout: t(
			'Your turn expired. The server will fold automatically.',
			'턴 제한시간이 지나 자동으로 기권 처리됩니다.',
			'制限時間を過ぎたため、自動でフォールドします。'
		),
		counter: t(
			'Maximum counter exceeded.',
			'최대 카운터를 초과합니다.',
			'最大カウンターを超えます。'
		),
		'wager-limit': t(
			'Daily wager limit exceeded.',
			'일일 베팅 한도를 초과합니다.',
			'一日のベット上限を超えます。'
		),
		lobby: t(
			'Check the participant count and the condition queue.',
			'참가자 수와 조건 대기열을 확인해 주세요.',
			'参加者数と条件キューを確認してください。'
		),
		membership: t(
			'Current guild membership is required.',
			'현재 서버 멤버만 이용할 수 있습니다.',
			'現在のサーバーメンバーのみ利用できます。'
		)
	}[error.code];
}

export function statusLabel(status: string, language: Language) {
	const t = (en: string, ko: string, ja: string) => localized(language, en, ko, ja);
	return (
		{
			WAITING: t('Waiting', '참가 대기', '参加待ち'),
			BETTING: t('Betting', '베팅 중', 'ベット中'),
			BETTING_CLOSED: t('Betting stage complete', '베팅 단계 마감', 'ベット段階終了'),
			SETTLEMENT_PENDING: t('Settlement pending', '정산 대기', '精算待ち'),
			SETTLED: t('Settled', '정산 완료', '精算完了'),
			CANCELLED: t('Cancelled', '무효 · 환불 완료', '無効・返金完了')
		}[status] ?? status
	);
}

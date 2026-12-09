export function formatFluerNumber(value: string) {
	return BigInt(value).toLocaleString('ko-KR');
}

export function statusLabel(status: string) {
	return (
		{
			WAITING: '참가 대기',
			BETTING: '베팅 중',
			BETTING_CLOSED: '베팅 단계 마감',
			SETTLEMENT_PENDING: '정산 대기',
			SETTLED: '정산 완료',
			CANCELLED: '무효 · 환불 완료'
		}[status] ?? status
	);
}

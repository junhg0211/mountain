const koreanDate = new Intl.DateTimeFormat('en-US', {
	timeZone: 'Asia/Seoul',
	year: 'numeric',
	month: '2-digit',
	day: '2-digit'
});

export function getKoreanAttendanceDate(now = new Date()): string {
	const parts = koreanDate.formatToParts(now);
	const part = (type: Intl.DateTimeFormatPartTypes) =>
		parts.find((entry) => entry.type === type)?.value || '';
	return `${part('year')}-${part('month')}-${part('day')}`;
}

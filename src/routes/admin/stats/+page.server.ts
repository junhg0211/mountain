import { getSessionUser } from '$lib/server/auth';
import { getDB } from '$lib/server/db';
import { getMemberActivityRanking, recentActivityDateRange } from '$lib/server/db/member-activity';
import { canManageGuild } from '$lib/server/db/user-guilds';
import { discordMemberProfile, getGuildMembers, getGuildProfiles } from '$lib/server/discord/users';
import { selectGuildContext } from '$lib/server/guild-context';
import { getGuildActivityAccess, readGuildActivityScores } from '$lib/server/guild-activity-scores';
import { error, redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

const DATE_PATTERN = /^[1-9]\d{3}-\d{2}-\d{2}$/;

function readDate(value: string | null, fallback: string) {
	if (!value || !DATE_PATTERN.test(value)) return fallback;
	const date = new Date(`${value}T00:00:00Z`);
	return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
		? value
		: fallback;
}

export const load: PageServerLoad = async ({ cookies, url }) => {
	const user = await getSessionUser(cookies);
	if (!user) redirect(303, '/login');
	const db = await getDB();
	const rows = await db`
		SELECT guild_id, guild_name, permissions
		FROM user_guilds
		WHERE user_id=${user.id}
		ORDER BY guild_name
	`;
	const guilds = rows
		.filter((row: { permissions: unknown }) => canManageGuild(String(row.permissions)))
		.map((row: { guild_id: unknown; guild_name: unknown }) => ({
			id: String(row.guild_id),
			name: String(row.guild_name)
		}));
	const selectedGuildId = selectGuildContext(cookies, url.searchParams.get('guild'), guilds, {
		preserveInvalidStoredSelection: true
	});
	const defaults = recentActivityDateRange();
	let startDate = readDate(url.searchParams.get('start'), defaults.startDate);
	let endDate = readDate(url.searchParams.get('end'), defaults.endDate);
	if (startDate > endDate) [startDate, endDate] = [endDate, startDate];
	if (selectedGuildId) {
		const access = await getGuildActivityAccess(selectedGuildId, user.id);
		if (access === 'forbidden') error(403, 'Discord 서버 관리 권한이 필요합니다.');
		if (access === 'unavailable') error(503, 'Discord 서버 관리 권한을 확인할 수 없습니다.');
	}
	const [ranking, activityScores] = selectedGuildId
		? await Promise.all([
				getMemberActivityRanking(selectedGuildId, startDate, endDate),
				readGuildActivityScores(selectedGuildId, { startDate, endDate })
			])
		: ([[], null] as const);
	const guildId = selectedGuildId;
	let members: Awaited<ReturnType<typeof getGuildMembers>> = [];
	let memberListAvailable = true;
	if (selectedGuildId) {
		try {
			members = await getGuildMembers(selectedGuildId);
		} catch (error) {
			memberListAvailable = false;
			console.error(`Discord member list lookup failed for ${selectedGuildId}:`, error);
		}
	}
	const profiles = guildId
		? await getGuildProfiles(guildId, ranking.map((member) => member.userId))
		: null;
	const participantIds = new Set(ranking.map((member: { userId: string }) => member.userId));
	const nonParticipants = members
		.filter((member) => !member.user.bot && !participantIds.has(member.user.id))
		.map((member) => ({
			userId: member.user.id,
			...discordMemberProfile(guildId ?? '', member)
		}))
		.sort((a, b) => a.username.localeCompare(b.username, 'ko'));

	return {
		user,
		guilds,
		selectedGuildId,
		startDate,
		endDate,
		ranking: ranking.map((member) => ({ ...member, handle: null, ...profiles?.get(member.userId) })),
		activityScores,
		nonParticipants,
		memberListAvailable
	};
};

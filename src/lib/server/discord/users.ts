import type { RESTGetAPIGuildResult } from 'discord.js';
import {
	isDiscordGuildUnavailable,
	lookupGuildResource
} from './guild-lookups';

const API_BASE_URL = 'https://discord.com/api/v10';
const PROFILE_CACHE_MS = 3 * 60 * 60_000;

export interface DiscordUser {
	id: string;
	username: string;
	global_name: string | null;
	avatar: string | null;
	discriminator?: string;
}

export interface DiscordGuild {
	id: string;
	name: string;
	icon: string | null;
	permissions: string;
}

export interface DiscordGuildMember {
	nick: string | null;
	avatar?: string | null;
	roles?: string[];
	user: DiscordUser & { bot?: boolean };
}

export async function getGuildMembers(guildId: string): Promise<DiscordGuildMember[]> {
	const members: DiscordGuildMember[] = [];
	let after: string | undefined;
	do {
		const params = new URLSearchParams({ limit: '1000' });
		if (after) params.set('after', after);
		const page = await lookupGuildResource<DiscordGuildMember[]>(
			`${API_BASE_URL}/guilds/${guildId}/members?${params}`,
			botAuthorization(), `member-list:${guildId}`, true, PROFILE_CACHE_MS
		);
		if (!page) throw new Error('Discord member list not found.');
		members.push(...page);
		after = page.length === 1000 ? page.at(-1)?.user.id : undefined;
	} while (after);
	return members;
}

export interface DiscordChannel {
	id: string;
	name: string;
	type: number;
	position: number;
	parent_id: string | null;
	categoryName?: string;
}

export interface DiscordRole {
	id: string;
	name: string;
	color: number;
	position: number;
	managed: boolean;
}

export async function getMe(token: string): Promise<DiscordUser> {
	if (!token) throw new Error('Discord access token is missing.');

	const response = await fetch(`${API_BASE_URL}/users/@me`, {
		headers: {
			Authorization: `Bearer ${token}`
		}
	});

	if (!response.ok) {
		throw new Error(`Discord user request failed (${response.status}).`);
	}

	return (await response.json()) as DiscordUser;
}

async function fetchGuilds(authorization: string): Promise<DiscordGuild[]> {
	const guilds: DiscordGuild[] = [];
	let after: string | undefined;

	do {
		const query = new URLSearchParams({ limit: '200' });
		if (after) query.set('after', after);
		const response = await fetch(`${API_BASE_URL}/users/@me/guilds?${query}`, {
			headers: { Authorization: authorization }
		});
		if (!response.ok) throw new Error(`Discord guild request failed (${response.status}).`);
		const page = (await response.json()) as DiscordGuild[];
		guilds.push(...page);
		after = page.length === 200 ? page.at(-1)?.id : undefined;
	} while (after);

	return guilds;
}

export function getGuilds(token: string): Promise<DiscordGuild[]> {
	return fetchGuilds(`Bearer ${token}`);
}

export async function getBotGuildIds(): Promise<Set<string>> {
	const token = process.env.BOT_TOKEN;
	if (!token) throw new Error('BOT_TOKEN is not configured.');
	const guilds = await fetchGuilds(`Bot ${token}`);
	return new Set(guilds.map((guild) => guild.id));
}

function botAuthorization(): string {
	if (!process.env.BOT_TOKEN) throw new Error('BOT_TOKEN is not configured.');
	return `Bot ${process.env.BOT_TOKEN}`;
}

export async function searchGuildMembers(guildId: string, query: string, excludeUserId?: string) {
	const term = query.replace(/^@/, '').toLowerCase();
	if (!term) return [];
	const canShow = (member: DiscordGuildMember) =>
		!member.user.bot && member.user.id !== excludeUserId;
	try {
		const members = await getGuildMembers(guildId);
		return members.filter((member) => canShow(member) &&
			[member.nick, member.user.global_name, member.user.username]
				.some((name) => name?.toLowerCase().includes(term))
		).slice(0, 20);
	} catch {
		// The list endpoint can require permissions that the search endpoint does not.
		const params = new URLSearchParams({ query: term, limit: '20' });
		const members = await lookupGuildResource<DiscordGuildMember[]>(
			`${API_BASE_URL}/guilds/${guildId}/members/search?${params}`,
			botAuthorization(), `member-search:${guildId}`, true, PROFILE_CACHE_MS
		);
		return (members ?? []).filter(canShow);
	}
}

function guildMemberUrl(guildId: string, userId: string) {
	return `${API_BASE_URL}/guilds/${guildId}/members/${userId}`;
}

export async function getGuildMember(guildId: string, userId: string, allowCached = false) {
	return lookupGuildResource<DiscordGuildMember>(
		guildMemberUrl(guildId, userId), botAuthorization(), `members:${guildId}`, allowCached
	);
}

export async function getGuildMemberPermissions(
	guildId: string, userId: string, member: DiscordGuildMember, allowCached = false
) {
	const guild = await lookupGuildResource<Pick<RESTGetAPIGuildResult, 'owner_id' | 'roles'>>(
		`${API_BASE_URL}/guilds/${guildId}`, botAuthorization(), `guild:${guildId}`, allowCached
	);
	if (!guild) return null;
	const roleIds = new Set(member.roles);
	roleIds.add(guildId); // The @everyone role uses the guild ID.
	let permissions = 0n;
	for (const role of guild.roles) {
		if (roleIds.has(role.id)) permissions |= BigInt(role.permissions);
	}
	return { isOwner: guild.owner_id === userId, isBot: Boolean(member.user.bot), permissions: permissions.toString() };
}

export async function getLiveGuildMembership(guildId: string, userId: string) {
	const member = await getGuildMember(guildId, userId);
	return member ? getGuildMemberPermissions(guildId, userId, member) : null;
}

export async function getGuildRoles(guildId: string): Promise<DiscordRole[]> {
	const response = await fetch(`${API_BASE_URL}/guilds/${guildId}/roles`, {
		headers: { Authorization: botAuthorization() }
	});
	if (!response.ok) throw new Error(`Discord roles request failed (${response.status}).`);
	return ((await response.json()) as DiscordRole[]).sort((a, b) => b.position - a.position);
}

export class DiscordRoleUpdateError extends Error {
	constructor(operation: 'assignment' | 'removal', readonly status: number) {
		super(`Discord role ${operation} failed (${status}).`);
	}
}

export async function addGuildMemberRole(guildId: string, userId: string, roleId: string) {
	const response = await fetch(`${API_BASE_URL}/guilds/${guildId}/members/${userId}/roles/${roleId}`, {
		method: 'PUT', headers: { Authorization: botAuthorization() },
		signal: AbortSignal.timeout(5_000)
	});
	if (!response.ok) throw new DiscordRoleUpdateError('assignment', response.status);
}

export async function removeGuildMemberRole(guildId: string, userId: string, roleId: string) {
	const response = await fetch(`${API_BASE_URL}/guilds/${guildId}/members/${userId}/roles/${roleId}`, {
		method: 'DELETE', headers: { Authorization: botAuthorization() },
		signal: AbortSignal.timeout(5_000)
	});
	if (!response.ok && response.status !== 404)
		throw new DiscordRoleUpdateError('removal', response.status);
}

export function discordMemberProfile(guildId: string, member: DiscordGuildMember) {
	const { user, avatar } = member;
	const extension = (hash: string) => hash.startsWith('a_') ? 'gif' : 'webp';
	const base = 'https://cdn.discordapp.com';
	const defaultIndex = user.discriminator && user.discriminator !== '0'
		? Number(user.discriminator) % 5
		: Number((BigInt(user.id) >> 22n) % 6n);
	const avatarUrl = avatar
		? `${base}/guilds/${guildId}/users/${user.id}/avatars/${avatar}.${extension(avatar)}?size=64`
		: user.avatar
			? `${base}/avatars/${user.id}/${user.avatar}.${extension(user.avatar)}?size=64`
			: `${base}/embed/avatars/${defaultIndex}.png`;
	return {
		username: member.nick || user.global_name || user.username,
		handle: user.username,
		avatarUrl
	};
}

export async function getGuildProfiles(guildId: string, userIds: Iterable<string>) {
	const ids = new Set(userIds);
	const profiles = new Map<string, ReturnType<typeof discordMemberProfile>>();
	if (!ids.size || !process.env.BOT_TOKEN) return profiles;
	try {
		for (const member of await getGuildMembers(guildId)) {
			if (ids.has(member.user.id))
				profiles.set(member.user.id, discordMemberProfile(guildId, member));
		}
	} catch {
		// Some bots can read an individual member but cannot list the entire guild.
		for (const userId of ids) {
			try {
				const member = await lookupGuildResource<DiscordGuildMember>(
					guildMemberUrl(guildId, userId), botAuthorization(),
					`members:${guildId}`, true, PROFILE_CACHE_MS
				);
				if (member) profiles.set(userId, discordMemberProfile(guildId, member));
			} catch (error) {
				if (!isDiscordGuildUnavailable(error))
					console.error('Discord profile lookup failed:', error);
				break;
			}
		}
	}
	return profiles;
}

export async function getGuildTextChannels(guildId: string): Promise<DiscordChannel[]> {
	const response = await fetch(`${API_BASE_URL}/guilds/${guildId}/channels`, {
		headers: { Authorization: botAuthorization() }
	});
	if (!response.ok) throw new Error(`Discord channel request failed (${response.status}).`);
	const channels = (await response.json()) as DiscordChannel[];
	const categoryNames = new Map(
		channels.filter((channel) => channel.type === 4).map((channel) => [channel.id, channel.name])
	);
	return channels
		.filter((channel) => channel.type === 0 || channel.type === 5)
		.map((channel) => ({
			...channel,
			categoryName: channel.parent_id ? categoryNames.get(channel.parent_id) : undefined
		}))
		.sort((a, b) => a.position - b.position);
}

export async function getGuildCategories(guildId: string): Promise<DiscordChannel[]> {
	const response = await fetch(`${API_BASE_URL}/guilds/${guildId}/channels`, {
		headers: { Authorization: botAuthorization() }
	});
	if (!response.ok) throw new Error(`Discord channel request failed (${response.status}).`);
	return ((await response.json()) as DiscordChannel[])
		.filter((channel) => channel.type === 4)
		.sort((a, b) => a.position - b.position);
}

export async function createGuildVoiceChannel(input: {
	guildId: string;
	categoryId: string;
	accessRoleId: string;
	botUserId: string;
	name: string;
	access: 'lobby' | 'room';
}): Promise<DiscordChannel> {
	const response = await fetch(`${API_BASE_URL}/guilds/${input.guildId}/channels`, {
		method: 'POST',
		headers: {
			Authorization: botAuthorization(),
			'Content-Type': 'application/json'
		},
		body: JSON.stringify({
			name: input.name,
			type: 2,
			parent_id: input.categoryId,
			permission_overwrites: voiceChannelPermissionOverwrites(input)
		})
	});
	if (!response.ok) {
		const detail = await response.text();
		throw new Error(`Discord voice channel creation failed (${response.status}): ${detail}`);
	}
	return (await response.json()) as DiscordChannel;
}

export async function updateGuildVoiceChannel(input: {
	guildId: string;
	channelId: string;
	categoryId: string;
	accessRoleId: string;
	botUserId: string;
	name: string;
	access: 'lobby' | 'room';
}): Promise<DiscordChannel | null> {
	const channelResponse = await fetch(`${API_BASE_URL}/channels/${input.channelId}`, {
		headers: { Authorization: botAuthorization() }
	});
	if (channelResponse.status === 404) return null;
	if (!channelResponse.ok)
		throw new Error(`Discord channel request failed (${channelResponse.status}).`);
	const existing = (await channelResponse.json()) as DiscordChannel;
	if (existing.type !== 2) return null;
	const response = await fetch(`${API_BASE_URL}/channels/${input.channelId}`, {
		method: 'PATCH',
		headers: {
			Authorization: botAuthorization(),
			'Content-Type': 'application/json'
		},
		body: JSON.stringify({
			name: input.name,
			parent_id: input.categoryId,
			permission_overwrites: voiceChannelPermissionOverwrites(input)
		})
	});
	if (!response.ok)
		throw new Error(`Discord voice channel update failed (${response.status}).`);
	return (await response.json()) as DiscordChannel;
}

function voiceChannelPermissionOverwrites(input: {
	guildId: string;
	accessRoleId: string;
	botUserId: string;
	access: 'lobby' | 'room';
}) {
	const connect = 1_048_576n;
	const speak = 2_097_152n;
	return input.access === 'lobby'
		? [
				{ id: input.guildId, type: 0, deny: speak.toString() },
				{ id: input.accessRoleId, type: 0, allow: connect.toString(), deny: speak.toString() },
				{ id: input.botUserId, type: 1, allow: connect.toString() }
			]
		: [
				{ id: input.guildId, type: 0, deny: (connect | speak).toString() },
				{ id: input.accessRoleId, type: 0, allow: speak.toString(), deny: connect.toString() },
				{ id: input.botUserId, type: 1, allow: connect.toString() }
			];
}

export async function deleteGuildChannel(channelId: string): Promise<void> {
	const response = await fetch(`${API_BASE_URL}/channels/${channelId}`, {
		method: 'DELETE',
		headers: { Authorization: botAuthorization() }
	});
	if (!response.ok && response.status !== 404)
		throw new Error(`Discord channel deletion failed (${response.status}).`);
}

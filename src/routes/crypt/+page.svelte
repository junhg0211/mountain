<script lang="ts">
	import { enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';

	const { data, form } = $props();
	type CryptoForm = {
		success?: boolean;
		operation?: 'encrypt' | 'decrypt' | 'keypair' | 'shared';
		message?: string;
		value?: string;
		privateKey?: string;
		publicKey?: string;
		sharedKey?: string;
	};
	const result = $derived(form as CryptoForm | null | undefined);
	let copied = $state<string | null>(null);
	const enhanceCryptoForm: SubmitFunction = ({ formElement }) => {
		return async ({ update }) => {
			await update({ reset: false });
			for (const field of formElement.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
				'input:not([type="hidden"]), textarea'
			))
				field.value = '';
		};
	};

	async function copy(value: string, label: string) {
		try {
			await navigator.clipboard.writeText(value);
			copied = label;
			setTimeout(() => {
				if (copied === label) copied = null;
			}, 1800);
		} catch {
			copied = '복사에 실패했습니다.';
		}
	}
</script>

<svelte:head><title>암호 도구 · Mountain</title></svelte:head>

<main>
	<header>
		<a class="back" href={data.selectedGuildId ? `/?guild=${data.selectedGuildId}` : '/'}
			>대시보드로 돌아가기</a
		>
		<div>
			<p>PRIVATE CRYPTOGRAPHY</p>
			<h1>암호 도구</h1>
			<span>선택한 Discord 서버 컨텍스트에 바인딩된 TOKUCRYPT와 X25519 키 교환</span>
		</div>
	</header>

	{#if data.guilds.length === 0}
		<section class="empty">
			<h2>사용할 서버가 없습니다.</h2>
			<p>Mountain 봇이 있는 Discord 서버에 참여한 뒤 다시 로그인해 주세요.</p>
		</section>
	{:else}
		<section class="toolbar">
			<form method="GET">
				<label for="guild">서버 컨텍스트</label>
				<select id="guild" name="guild">
					{#each data.guilds as guild}
						<option value={guild.id} selected={guild.id === data.selectedGuildId}
							>{guild.name}</option
						>
					{/each}
				</select>
				<button type="submit">전환</button>
			</form>
			<p>입력값과 생성된 키는 저장하지 않습니다.</p>
		</section>

		{#if result?.message}
			<p class:success={result.success} class="notice">{result.message}</p>
		{/if}

		{#if data.selectedGuildId}
			<section class="grid">
				<article class="card transform-card">
					<div class="card-heading">
						<div>
							<p>TOKUCRYPT</p>
							<h2>암호화 · 복호화</h2>
						</div>
					</div>
					<form method="POST" action="?/transform" use:enhance={enhanceCryptoForm}>
						<input type="hidden" name="guildId" value={data.selectedGuildId} />
						<label
							>내용 또는 암호문<textarea
								name="text"
								maxlength="4000"
								required
								placeholder="암호화할 원문 또는 TK1. 암호문을 입력하세요."
								autocomplete="off"
							></textarea></label
						>
						<label
							>비밀번호<input
								name="password"
								type="password"
								maxlength="256"
								required
								autocomplete="new-password"
								placeholder="별도로 안전하게 보관하세요."
							/></label
						>
						<div class="transform-actions">
							<button type="submit" name="mode" value="encrypt">암호화</button>
							<button type="submit" name="mode" value="decrypt" class="secondary">복호화</button>
						</div>
						<p class="input-note">원문은 UTF-8 기준 최대 2,800바이트까지 암호화할 수 있습니다.</p>
					</form>
				</article>

				<article class="card key-card">
					<div class="card-heading">
						<div>
							<p>X25519</p>
							<h2>키쌍 생성</h2>
						</div>
					</div>
					<p class="description">비밀키는 절대 공유하지 마세요. 공개키만 상대방에게 전달합니다.</p>
					<form method="POST" action="?/keypair" use:enhance={enhanceCryptoForm}>
						<input type="hidden" name="guildId" value={data.selectedGuildId} /><button type="submit"
							>새 키쌍 생성</button
						>
					</form>
				</article>

				<article class="card shared-card">
					<div class="card-heading">
						<div>
							<p>X25519</p>
							<h2>공유키 생성</h2>
						</div>
					</div>
					<form method="POST" action="?/shared" use:enhance={enhanceCryptoForm}>
						<input type="hidden" name="guildId" value={data.selectedGuildId} />
						<label
							>나의 비밀키<input
								name="privateKey"
								minlength="43"
								maxlength="43"
								required
								autocomplete="off"
								spellcheck="false"
							/></label
						>
						<label
							>상대방 공개키<input
								name="publicKey"
								minlength="43"
								maxlength="43"
								required
								autocomplete="off"
								spellcheck="false"
							/></label
						>
						<button type="submit">공유 암호키 생성</button>
					</form>
				</article>
			</section>

			{#if result?.success && (result.operation === 'encrypt' || result.operation === 'decrypt') && result.value}
				<section class="results">
					<h2>{result.operation === 'encrypt' ? '암호문' : '원문'}</h2>
					<div class="secret">
						<button
							onclick={() =>
								copy(result.value!, result.operation === 'encrypt' ? '암호문' : '원문')}
							>{copied === (result.operation === 'encrypt' ? '암호문' : '원문')
								? '복사됨'
								: '복사'}</button
						>
						<pre><code>{result.value}</code></pre>
					</div>
				</section>
			{/if}
			{#if result?.success && result.operation === 'keypair' && result.privateKey && result.publicKey}
				<section class="results">
					<h2>생성된 키쌍</h2>
					<div class="key-results">
						<div>
							<h3>비밀키 <small>절대 공유하지 마세요</small></h3>
							<div class="secret">
								<button onclick={() => copy(result.privateKey!, '비밀키')}
									>{copied === '비밀키' ? '복사됨' : '복사'}</button
								>
								<pre><code>{result.privateKey}</code></pre>
							</div>
						</div>
						<div>
							<h3>공개키 <small>상대방에게 전달</small></h3>
							<div class="secret">
								<button onclick={() => copy(result.publicKey!, '공개키')}
									>{copied === '공개키' ? '복사됨' : '복사'}</button
								>
								<pre><code>{result.publicKey}</code></pre>
							</div>
						</div>
					</div>
				</section>
			{/if}
			{#if result?.success && result.operation === 'shared' && result.sharedKey}
				<section class="results">
					<h2>공유 암호키</h2>
					<div class="secret">
						<button onclick={() => copy(result.sharedKey!, '공유 암호키')}
							>{copied === '공유 암호키' ? '복사됨' : '복사'}</button
						>
						<pre><code>{result.sharedKey}</code></pre>
					</div>
					<p class="result-note">이 값을 암호화와 복호화의 비밀번호로 사용하세요.</p>
				</section>
			{/if}
		{/if}
	{/if}
</main>

<style>
	:global(*) {
		box-sizing: border-box;
	}
	:global(body) {
		margin: 0;
		background: #090b10;
		color: #f4f5f8;
		font-family: Inter, ui-sans-serif, system-ui, sans-serif;
	}
	main {
		width: min(1060px, calc(100% - 40px));
		margin: 0 auto;
		padding: 48px 0 80px;
	}
	header {
		display: grid;
		gap: 18px;
		margin-bottom: 32px;
	}
	.back {
		width: fit-content;
		color: #abb2c2;
		font-size: 13px;
		text-decoration: none;
	}
	.back:hover {
		color: #d4cbff;
	}
	header p,
	.card-heading p {
		margin: 0;
		color: #9c8cff;
		font-size: 11px;
		font-weight: 900;
		letter-spacing: 0.15em;
	}
	h1 {
		margin: 7px 0;
		font-size: clamp(34px, 5vw, 48px);
		letter-spacing: -0.05em;
	}
	header span {
		color: #9aa2b2;
		font-size: 14px;
	}
	.toolbar {
		display: flex;
		justify-content: space-between;
		align-items: center;
		gap: 18px;
		margin-bottom: 24px;
		padding: 14px 16px;
		border: 1px solid #262b37;
		border-radius: 12px;
		background: #10131a;
	}
	.toolbar form {
		display: flex;
		align-items: center;
		gap: 9px;
	}
	.toolbar label {
		color: #929aaa;
		font-size: 14px;
	}
	.toolbar p {
		margin: 0;
		color: #768093;
		font-size: 12px;
	}
	select,
	input,
	textarea {
		width: 100%;
		border: 1px solid #303746;
		border-radius: 8px;
		background: #0b0e14;
		color: #f4f5f8;
		font: inherit;
	}
	select {
		width: auto;
		padding: 8px 10px;
	}
	button {
		border: 0;
		border-radius: 8px;
		padding: 10px 14px;
		background: #7764e6;
		color: white;
		font: inherit;
		font-size: 14px;
		font-weight: 800;
		cursor: pointer;
	}
	button:hover {
		background: #8a77f5;
	}
	.notice {
		margin: 0 0 22px;
		padding: 12px 14px;
		border-radius: 9px;
		background: #3a2027;
		color: #ffc5cb;
		font-size: 13px;
	}
	.notice.success {
		background: #15392e;
		color: #b9f4d6;
	}
	.grid {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 16px;
	}
	.card,
	.results,
	.empty {
		border: 1px solid #292f3b;
		border-radius: 14px;
		background: #10131a;
		padding: 22px;
	}
	.card {
		min-height: 310px;
	}
	.transform-card {
		grid-column: 1 / -1;
		min-height: 0;
	}
	.card-heading {
		display: flex;
		margin-bottom: 18px;
	}
	h2 {
		margin: 4px 0 0;
		font-size: 21px;
		letter-spacing: -0.03em;
	}
	.card form {
		display: grid;
		gap: 14px;
	}
	.card label {
		display: grid;
		gap: 7px;
		color: #b6bdca;
		font-size: 14px;
		font-weight: 700;
	}
	input,
	textarea {
		padding: 10px 11px;
		outline: none;
		font-size: 14px;
	}
	input:focus,
	textarea:focus,
	select:focus {
		border-color: #8a77f5;
		box-shadow: 0 0 0 3px #7764e633;
	}
	textarea {
		min-height: 105px;
		resize: vertical;
	}
	.card form button {
		margin-top: 2px;
	}
	.transform-actions {
		display: flex;
		gap: 10px;
	}
	.transform-actions button {
		flex: 1;
	}
	button.secondary {
		background: #292f3c;
	}
	button.secondary:hover {
		background: #3b4252;
	}
	.input-note {
		margin: 0;
		color: #8f98a9;
		font-size: 13px;
	}
	.description {
		color: #a6afbf;
		line-height: 1.6;
		font-size: 14px;
	}
	.key-card {
		min-height: 210px;
	}
	.results {
		margin-top: 18px;
	}
	.results > h2 {
		margin: 0 0 15px;
	}
	.secret {
		position: relative;
		overflow: hidden;
		border: 1px solid #343b4b;
		border-radius: 10px;
		background: #080a0f;
	}
	.secret button {
		position: absolute;
		right: 8px;
		top: 8px;
		padding: 6px 9px;
		background: #292f3c;
		font-size: 11px;
	}
	.secret button:hover {
		background: #3b4252;
	}
	pre {
		overflow-x: auto;
		margin: 0;
		padding: 20px 78px 20px 18px;
		color: #d8d2ff;
		font:
			13px/1.6 ui-monospace,
			SFMono-Regular,
			Menlo,
			monospace;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.key-results {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: 14px;
	}
	h3 {
		margin: 0 0 8px;
		font-size: 13px;
	}
	h3 small {
		color: #8f98a9;
		font-weight: 500;
	}
	.result-note {
		margin: 12px 0 0;
		color: #aeb6c4;
		font-size: 14px;
	}
	.empty {
		color: #abb3c2;
	}
	.empty h2 {
		color: #fff;
	}
	@media (max-width: 680px) {
		main {
			width: min(100% - 28px, 1060px);
			padding-top: 30px;
		}
		.toolbar,
		.toolbar form {
			align-items: stretch;
			flex-direction: column;
		}
		.grid,
		.key-results {
			grid-template-columns: 1fr;
		}
		.card {
			min-height: auto;
		}
	}
</style>

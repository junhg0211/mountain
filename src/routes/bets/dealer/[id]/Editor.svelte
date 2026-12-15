<script lang="ts">
	import Verdict from './Verdict.svelte';
	import sampleLayout from '../../../../../docs/dealer/layout.svg?raw';
	import sampleBackground from '../../../../../docs/dealer/background.svg?raw';
	const svgFile = (svg: string) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import { areaSlot, MAX_DEALER_SLOTS, valid, type Design } from '$lib/economy/dealer';
	import { background, layout, download } from './board';
	import Board from './Board.svelte';
	function editableDesign(design: Design): Design {
		return {
			...design,
			areas: design.areas.map(({ color, ...area }) => ({
				...area,
				slot: area.slot === undefined ? areaSlot(design.slots, { ...area, color }) : area.slot
			}))
		};
	}

	let { source }: { source?: Design } = $props();
	let d = $state<Design>(
		untrack(() =>
			source
				? editableDesign(structuredClone(source))
				: {
						title: '',
						manual: false,
						outcomes: ['앞면', '뒷면'],
						slots: [
							{ name: '앞면', odds: '2', rules: 'WL', color: '' },
							{ name: '뒷면', odds: '2', rules: 'LW', color: '' }
						],
						image: '',
						width: 0,
						height: 0,
						areas: []
					}
		)
	);
	let msg = $state(''),
		busy = $state(false);
	let selected = $state(0);
	let remaining = $derived(d.areas.filter((a) => a.slot === null).length);
	let linked = $derived(d.areas[selected]?.slot ?? -1);
	function removeSlot(index: number) {
		for (const area of d.areas) {
			if (area.slot === index) area.slot = null;
			else if (typeof area.slot === 'number' && area.slot > index) area.slot--;
		}
		d.slots.splice(index, 1);
	}
	function linkArea(value: string) {
		if (!d.areas[selected]) return;
		d.areas[selected].slot = value === '' ? null : Number(value);
		const next = d.areas.findIndex((area, index) => index > selected && area.slot === null);
		if (value !== '' && next >= 0) selected = next;
	}
	let raw = $derived(JSON.stringify(d));
	let ok = $derived(valid(d) && new TextEncoder().encode(raw).length <= 460000);
	async function upload(file: File | undefined, kind: string) {
		if (!file) return;
		msg = '';
		try {
			if (kind === 'design') {
				if (file.size > 460000) throw Error();
				const parsed = JSON.parse(await file.text());
				if (!valid(parsed)) throw Error();
				d = editableDesign(parsed);
			} else
				Object.assign(d, kind === 'background' ? await background(file) : await layout(file, d));
			selected = 0;
		} catch (error) {
			const input = kind === 'background' ? '배경' : kind === 'layout' ? '클릭 영역' : '설계';
			const reason =
				error instanceof Error && error.message ? error.message : '파일을 읽을 수 없습니다.';
			msg = `${input} ‘${file.name}’ — ${reason}`;
		}
	}
</script>

<section class="panel body-flow editor">
	<h2>게임 설정</h2>
	<div class="form-inline">
		<label
			>설계 불러오기<input
				type="file"
				accept=".mountain"
				onchange={(e) => upload(e.currentTarget.files?.[0], 'design')}
			/></label
		>
		<button disabled={!ok} onclick={() => download(d)}>설계 다운로드</button>
	</div>
	<div class="form-inline">
		<label>게임 이름<input maxlength="80" bind:value={d.title} /></label>
		<label
			>정산 정책<select bind:value={d.manual}
				><option value={false}>사전 정의 결과</option><option value={true}>칸별 수동 판정</option
				></select
			></label
		>
	</div>
	{#if !d.manual}
		<label
			>가능한 결과 · 쉼표로 구분
			<input
				style="width:100%"
				value={d.outcomes.join(',')}
				onchange={(e) => {
					d.outcomes = e.currentTarget.value.split(',').map((v) => v.trim());
					for (const s of d.slots)
						s.rules = s.rules.slice(0, d.outcomes.length).padEnd(d.outcomes.length, 'L');
				}}
			/></label
		>
	{/if}
</section>
<details class="panel editor" open={!!d.image}>
	<summary>그래픽 보드 설정 · 선택</summary>
	<div class="body-flow">
		<div class="compact-flow">
			<p>
				배경과 같은 비율의 캔버스에 클릭할 도형을 그리세요. 업로드하면 각 도형에 번호가 붙습니다.
			</p>
			<p class="muted">배경은 JPEG 1 MiB 또는 SVG 256 KiB · 가로 2048px 이하 · 1:1 ~ 2:1</p>
			<p class="muted">같은 비율의 SVG 도면 · 원점 0,0</p>
		</div>
		<div class="form-inline">
			<a class="quiet-link" download="background.svg" href={svgFile(sampleBackground)}
				>배경 예제 다운로드</a
			>
			<a class="quiet-link" download="layout.svg" href={svgFile(sampleLayout)}
				>클릭 영역 예제 다운로드</a
			>
		</div>
		<div class="form-inline">
			<label
				>배경<input
					type="file"
					accept="image/jpeg,image/svg+xml"
					onchange={(e) => upload(e.currentTarget.files?.[0], 'background')}
				/></label
			>
			<label
				>클릭 영역<input
					disabled={!d.image}
					type="file"
					accept=".svg"
					onchange={(e) => upload(e.currentTarget.files?.[0], 'layout')}
				/></label
			>
			<button
				onclick={() => {
					d.image = '';
					d.areas = [];
				}}>보드 제거</button
			>
		</div>
		{#if d.image}<Board {d} preview click={(index) => (selected = index)} {selected} />{/if}
		{#if d.areas.length}
			<p class="muted">
				미리보기에서 도형을 선택하고 베팅 칸을 연결하세요. 미연결 영역 {remaining}개
			</p>
			<div class="form-inline">
				<label
					>영역
					<select bind:value={selected}>
						{#each d.areas as area, index}
							<option value={index}
								>{index + 1}번 · {d.slots[area.slot ?? -1]?.name || '미연결'}</option
							>
						{/each}
					</select>
				</label>
				<label
					>{selected + 1}번 영역의 베팅 칸
					<select
						value={linked < 0 ? '' : String(linked)}
						onchange={(event) => linkArea(event.currentTarget.value)}
					>
						<option value="">연결할 칸 선택</option>
						{#each d.slots as slot, index}
							<option value={String(index)}>{slot.name || `베팅 칸 ${index + 1}`}</option>
						{/each}
					</select>
				</label>
			</div>
		{/if}
	</div>
</details>
{#if msg}<p role="alert">{msg}</p>{/if}
<section class="panel body-flow editor">
	<h2>베팅 칸</h2>
	{#each d.slots as s, i}
		<div class="slot-editor body-flow">
			<div class="form-inline">
				<label>칸 이름<input bind:value={s.name} maxlength="80" /></label>
				<label>원금 포함 배수<input bind:value={s.odds} size="6" inputmode="decimal" /></label>
				<button onclick={() => removeSlot(i)}>삭제</button>
			</div>
			{#if !d.manual}<details>
					<summary
						>결과별 판정 · 승리 {d.outcomes.filter((_, j) => s.rules[j] === 'W').join(', ') ||
							'없음'}</summary
					>
					{#each d.outcomes as name, j}
						<Verdict
							{name}
							value={s.rules[j]}
							choose={(key) => (s.rules = s.rules.slice(0, j) + key + s.rules.slice(j + 1))}
						/>
					{/each}
				</details>{/if}
		</div>
	{/each}
	<button
		disabled={d.slots.length >= MAX_DEALER_SLOTS}
		onclick={() =>
			d.slots.push({ name: '', odds: '2', rules: 'L'.repeat(d.outcomes.length), color: '' })}
		>칸 추가</button
	>
	{#if !ok}<p class="muted">
			게임 이름, 고유한 칸 이름, 배수, 승리 결과와 보드 영역 연결을 확인하세요.
		</p>{/if}
</section>
<form
	method="POST"
	enctype="multipart/form-data"
	class="panel editor form-inline"
	use:enhance={({ formData }) => {
		busy = true;
		formData.set('request', crypto.randomUUID());
		return async ({ update }) => {
			busy = false;
			await update();
		};
	}}
>
	<input type="hidden" name="design" value={raw} /><input type="hidden" name="op" value="create" />
	<label
		>초기 준비금 ƒ<input name="amount" required pattern="[1-9][0-9]*" inputmode="numeric" /></label
	>
	<button class="button-primary" disabled={!ok || busy}>예치하고 개설</button>
</form>

<style>
	.editor.panel {
		padding: var(--padding);
	}
	.editor .slot-editor {
		border: 1px solid var(--line);
		border-radius: 12px;
		padding: clamp(12px, 2vw, 20px);
		background: var(--raised);
	}
	.editor label {
		display: grid;
		gap: 7px;
		font-size: 0.86rem;
		color: var(--muted);
		min-width: 0;
	}
	.editor input,
	.editor select {
		width: 100%;
	}
	.editor input[type='file'] {
		font-size: 0.8rem;
	}
	.editor[open] > summary {
		margin-bottom: 18px;
	}
	.editor summary {
		overflow-wrap: anywhere;
	}
	.editor .quiet-link {
		color: var(--accent);
		margin-right: 12px;
	}
	.editor .form-inline {
		gap: 14px;
	}
	.editor > button {
		justify-self: start;
	}
	@media (max-width: 600px) {
		.editor .form-inline label {
			flex-basis: 100%;
		}
	}
</style>

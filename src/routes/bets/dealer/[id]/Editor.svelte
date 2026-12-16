<script lang="ts">
	import Verdict from './Verdict.svelte';
	import sampleLayout from '../../../../../docs/dealer/layout.svg?raw';
	import sampleBackground from '../../../../../docs/dealer/background.svg?raw';
	const svgFile = (svg: string) => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
	import { untrack } from 'svelte';
	import { enhance } from '$app/forms';
	import {
		areaSlot,
		DEALER_ODDS_PATTERN,
		MAX_DEALER_SLOTS,
		valid,
		type Design,
		type Slot
	} from '$lib/economy/dealer';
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

	const exampleSlots: Slot[] = [
		{ name: '앞면', odds: '2', rules: 'WL', color: '' },
		{ name: '뒷면', odds: '2', rules: 'LW', color: '' }
	];
	let { source }: { source?: Design } = $props();
	let d = $state<Design>(
		untrack(() =>
			source
				? editableDesign(structuredClone(source))
				: {
						title: '',
						manual: false,
						outcomes: ['앞면', '뒷면'],
						slots: structuredClone(exampleSlots),
						image: '',
						width: 0,
						height: 0,
						areas: []
					}
		)
	);
	let msg = $state(''),
		busy = $state(false);
	let uploadNote = $state('');
	let bulkOdds = $state('');
	let bulkSlots = $state<number[]>([]);
	let bulkNote = $state('');
	let keepExampleSlots = $state(Boolean(untrack(() => source)));
	let selected = $state(0);
	let mode = $state<'slot' | 'result' | 'bulk'>('slot');
	let editingBulk = $derived(mode === 'bulk' && d.areas.length > 0);
	let outcome = $state(0);
	let toggleMark = $state<'W' | 'R'>('W');
	let editingResult = $derived(mode === 'result' && !d.manual && d.outcomes.length > 0);
	let activeOutcome = $derived(Math.min(outcome, d.outcomes.length - 1));
	let marks = $derived(
		editingResult ? d.slots.map((slot) => slot.rules[activeOutcome] ?? 'L').join('') : ''
	);
	let remaining = $derived(d.areas.filter((a) => a.slot === null).length);
	let linked = $derived(d.areas[selected]?.slot ?? -1);
	function chooseArea(index: number) {
		if (editingBulk) {
			const slot = areaSlot(d.slots, d.areas[index]);
			if (slot < 0) return;
			bulkSlots = bulkSlots.includes(slot)
				? bulkSlots.filter((i) => i !== slot)
				: [...bulkSlots, slot];
			bulkNote = '';
			return;
		}
		if (!editingResult) {
			selected = index;
			return;
		}
		const slot = d.slots[d.areas[index].slot ?? -1];
		if (!slot) return;
		const mark = slot.rules[activeOutcome] === toggleMark ? 'L' : toggleMark;
		slot.rules = slot.rules.slice(0, activeOutcome) + mark + slot.rules.slice(activeOutcome + 1);
	}
	function addSlotForArea() {
		if (!d.areas[selected] || d.slots.length >= MAX_DEALER_SLOTS) return;
		d.areas[selected].slot = d.slots.length;
		d.slots.push({ name: '', odds: '2', rules: 'L'.repeat(d.outcomes.length), color: '' });
	}
	function removeSlot(index: number) {
		for (const area of d.areas) {
			if (area.slot === index) area.slot = null;
			else if (typeof area.slot === 'number' && area.slot > index) area.slot--;
		}
		d.slots.splice(index, 1);
		bulkSlots = bulkSlots
			.filter((slot) => slot !== index)
			.map((slot) => (slot > index ? slot - 1 : slot));
		bulkNote = '';
	}
	function applyBulkOdds() {
		const odds = bulkOdds.trim();
		if (!DEALER_ODDS_PATTERN.test(odds) || !bulkSlots.length) return;
		for (const index of bulkSlots) d.slots[index].odds = odds;
		bulkNote = `${bulkSlots.length}개 칸에 ×${odds} 적용 완료`;
	}
	function linkArea(value: string) {
		if (!d.areas[selected]) return;
		d.areas[selected].slot = value === '' ? null : Number(value);
		const next = d.areas.findIndex((area, index) => index > selected && area.slot === null);
		if (value !== '' && next >= 0) selected = next;
	}
	let raw = $derived(JSON.stringify(d));
	let ok = $derived(valid(d) && new TextEncoder().encode(raw).length <= 460000);
	async function importAreas(file: File) {
		const board = await layout(file, d);
		if (board.areas.length > MAX_DEALER_SLOTS)
			throw Error(`영역마다 칸을 만들려면 SVG의 영역이 ${MAX_DEALER_SLOTS}개 이하여야 합니다.`);

		const untouchedExample =
			!keepExampleSlots && JSON.stringify(d.slots) === JSON.stringify(exampleSlots);
		const slots = untouchedExample ? [] : [...d.slots];
		const existing = slots.length;
		const names = new Set(slots.map((slot) => slot.name.trim()));
		for (const [index, area] of board.areas.entries()) {
			if (!slots[index]) {
				const base = `영역 ${index + 1}`;
				let name = base;
				let suffix = 2;
				while (names.has(name)) name = `${base} (${suffix++})`;
				names.add(name);
				slots.push({ name, odds: '2', rules: 'L'.repeat(d.outcomes.length), color: '' });
			}
			area.slot = index;
		}
		Object.assign(d, board, { slots });
		keepExampleSlots = true;
		const extra = Math.max(0, existing - board.areas.length);
		uploadNote = `영역 ${board.areas.length}개를 베팅 칸에 순서대로 연결했습니다.`;
		if (extra)
			uploadNote += ` 기존 칸 ${extra}개는 남겨 두었습니다. 연결하거나 목록에서 삭제하세요.`;
	}
	async function upload(file: File | undefined, kind: string) {
		if (!file) return;
		msg = '';
		uploadNote = '';
		try {
			if (kind === 'design') {
				if (file.size > 460000) throw Error();
				const parsed = JSON.parse(await file.text());
				if (!valid(parsed)) throw Error();
				d = editableDesign(parsed);
				keepExampleSlots = true;
			} else if (kind === 'background') {
				Object.assign(d, await background(file));
			} else {
				await importAreas(file);
			}
			selected = 0;
			outcome = 0;
			mode = 'slot';
			bulkSlots = [];
			bulkNote = '';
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
				배경과 같은 비율의 캔버스에 클릭할 도형을 그리세요. 업로드하면 영역마다 베팅 칸을 자동
				연결합니다.
			</p>
			<p class="muted">배경은 JPEG 1 MiB 또는 SVG 256 KiB · 가로 2048px 이하 · 1:1 ~ 2:1</p>
			<p class="muted">같은 비율의 SVG 도면 · 원점 0,0</p>
		</div>
		{#if uploadNote}<p role="status">{uploadNote}</p>{/if}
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
		{#if d.areas.length}
			<div class="form-inline" role="group" aria-label="보드 편집 모드">
				<button
					aria-pressed={mode === 'slot'}
					class:button-primary={mode === 'slot'}
					onclick={() => (mode = 'slot')}>베팅 칸 편집</button
				>
				{#if !d.manual}
					<button
						aria-pressed={editingResult}
						class:button-primary={editingResult}
						onclick={() => (mode = 'result')}>결과별 판정 편집</button
					>
				{/if}
				<button
					aria-pressed={editingBulk}
					class:button-primary={editingBulk}
					onclick={() => (mode = 'bulk')}>배수 일괄 적용</button
				>
			</div>
		{/if}
		{#if editingResult && d.areas.length}
			<div class="compact-flow" role="group" aria-label="편집할 결과">
				<h3>편집할 결과</h3>
				<div class="outcome-buttons">
					{#each d.outcomes as name, index}
						<button
							type="button"
							aria-pressed={activeOutcome === index}
							class:button-primary={activeOutcome === index}
							onclick={() => (outcome = index)}>{name || `결과 ${index + 1}`}</button
						>
					{/each}
				</div>
			</div>
			<div class="form-inline">
				<button
					aria-pressed={toggleMark === 'W'}
					class:button-primary={toggleMark === 'W'}
					onclick={() => (toggleMark = 'W')}>승리 토글</button
				>
				<button
					aria-pressed={toggleMark === 'R'}
					class:button-primary={toggleMark === 'R'}
					onclick={() => (toggleMark = 'R')}>반환 토글</button
				>
			</div>
			<p class="muted">
				초록은 승리, 파랑은 반환입니다. 칸을 누르면 선택한 판정이 적용되고, 같은 판정을 한 번 더
				누르면 패배로 돌아갑니다. 같은 칸에 연결된 도형은 함께 바뀝니다.
			</p>
		{/if}
		{#if d.image}
			<Board
				{d}
				preview
				click={chooseArea}
				selected={editingResult || editingBulk ? -1 : selected}
				selectedSlots={editingBulk ? bulkSlots : undefined}
				{marks}
				toggleMark={editingResult ? toggleMark : ''}
			/>
		{/if}
		{#if editingBulk}
			{@render bulkControls(true)}
		{/if}
		{#if d.areas.length && !editingResult && !editingBulk}
			<p class="muted">
				미리보기에서 도형을 선택하고 베팅 칸을 연결하세요. 미연결 영역 {remaining}개
			</p>
			<div class="form-inline">
				<label
					>영역
					<select bind:value={selected}>
						{#each d.areas as area, index}
							<option value={index}
								>{index + 1}번 영역 · {area.slot == null
									? '미연결'
									: `${area.slot + 1}번 칸`}</option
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
							<option value={String(index)}>{index + 1}번 칸 · {slot.name || '이름 없음'}</option>
						{/each}
					</select>
				</label>
				{#if linked < 0}
					<button disabled={d.slots.length >= MAX_DEALER_SLOTS} onclick={addSlotForArea}
						>이 영역에 새 칸 만들기</button
					>
				{/if}
			</div>
			{#if linked >= 0 && d.slots[linked]}
				<div class="form-inline">
					<label
						>{linked + 1}번 칸 이름<input bind:value={d.slots[linked].name} maxlength="80" /></label
					>
					<label
						>원금 포함 배수<input bind:value={d.slots[linked].odds} inputmode="decimal" /></label
					>
				</div>
			{/if}
		{/if}
	</div>
</details>
{#if msg}<p role="alert">{msg}</p>{/if}
<section class="panel body-flow editor">
	<h2>베팅 칸</h2>
	{#if !d.areas.length}
		<details><summary>배수 일괄 적용</summary>{@render bulkControls(false)}</details>
	{/if}
	{#each d.slots as s, i}
		<div class="slot-editor body-flow">
			<div class="form-inline">
				<label>{i + 1}번 칸 이름<input bind:value={s.name} maxlength="80" /></label>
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
	<div class="form-inline" role="group" aria-label="베팅 공개 범위">
		<button
			type="button"
			aria-pressed={!d.privateWagers}
			class:button-primary={!d.privateWagers}
			onclick={() => (d.privateWagers = false)}>공개</button
		>
		<button
			type="button"
			aria-pressed={!!d.privateWagers}
			class:button-primary={d.privateWagers}
			onclick={() => (d.privateWagers = true)}>비공개</button
		>
	</div>
	<p class="muted">
		비공개 판에서는 딜러와 베팅한 플레이어만 해당 베팅의 칸과 금액을 볼 수 있습니다.
	</p>
	<div class="form-inline" role="group" aria-label="개별 결과 적용">
		<span>개별 결과 적용</span>
		<button
			type="button"
			aria-pressed={!d.individualResults}
			class:button-primary={!d.individualResults}
			onclick={() => (d.individualResults = false)}>끔</button
		>
		<button
			type="button"
			aria-pressed={!!d.individualResults}
			class:button-primary={d.individualResults}
			onclick={() => (d.individualResults = true)}>켬</button
		>
	</div>
	<input type="hidden" name="design" value={raw} /><input type="hidden" name="op" value="create" />
	<label
		>초기 준비금 ƒ<input name="amount" required pattern="[1-9][0-9]*" inputmode="numeric" /></label
	>
	<button class="button-primary" disabled={!ok || busy}>예치하고 개설</button>
</form>

{#snippet bulkControls(onBoard: boolean)}
	<div class="body-flow bulk-editor">
		<div class="form-inline">
			<button
				type="button"
				onclick={() =>
					(bulkSlots = onBoard
						? [
								...new Set(
									d.areas.map((area) => areaSlot(d.slots, area)).filter((slot) => slot >= 0)
								)
							]
						: d.slots.map((_, i) => i))}>전체 선택</button
			>
			<button type="button" onclick={() => (bulkSlots = [])}>선택 해제</button>
			<span class="muted">{bulkSlots.length}개 선택</span>
		</div>
		{#if onBoard}<p class="muted">
				보드에서 칸을 눌러 선택하세요. 보라색은 선택된 칸입니다.
			</p>{:else}
			<div class="bulk-grid" role="group" aria-label="배수를 변경할 베팅 칸">
				{#each d.slots as slot, index}
					<label class="bulk-option">
						<input type="checkbox" bind:group={bulkSlots} value={index} />
						<span>{index + 1}번 · {slot.name || '이름 없음'}<small>×{slot.odds}</small></span>
					</label>
				{/each}
			</div>{/if}
		<div class="form-inline">
			<label
				>원금 포함 배수<input
					bind:value={bulkOdds}
					inputmode="decimal"
					placeholder="예: 2.50"
				/></label
			>
			<button
				type="button"
				class="button-primary"
				disabled={!bulkSlots.length || !DEALER_ODDS_PATTERN.test(bulkOdds.trim())}
				onclick={applyBulkOdds}>선택한 칸에 적용</button
			>
		</div>
		{#if bulkNote}<p role="status">{bulkNote}</p>{/if}
	</div>
{/snippet}

<style>
	.outcome-buttons {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}
	.outcome-buttons button {
		min-width: 42px;
		white-space: normal;
		overflow-wrap: anywhere;
	}
	.bulk-editor {
		margin-top: 12px;
	}
	.bulk-grid {
		display: grid;
		grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr));
		gap: 8px;
		max-height: 240px;
		overflow: auto;
	}
	.editor .bulk-option {
		display: flex;
		align-items: center;
		padding: 8px;
		border: 1px solid var(--line);
		border-radius: 8px;
		overflow-wrap: anywhere;
	}
	.editor .bulk-option input {
		width: auto;
	}
	.bulk-option small {
		display: block;
	}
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

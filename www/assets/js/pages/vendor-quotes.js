// 협력사 견적 (12-29 사용자): 협력사에서 받은 견적을 등록·관리하고 협력사끼리 단가를 비교. 우리 원가라 quote.cost 권한만 봄
import { readCapture } from '../drop-file.js';
import { api, can, esc, fail, icon, options, toast, today } from '../core.js';
import { compareTable, expired, groupLines, matches, monthlyTable, STATUS } from '../vendor-compare.js';
import { editCurrent } from '../vendor-current.js';
import { download } from '../xlsx.js';
import { dropKind, parsePrice, readTable, split, toGrid, toItems } from '../price-table.js';
import { editPartner } from './partners.js';
import { comma, liveComma } from './quotes.js';

let filter = { q: '', status: '', category: '' }, tab = 'list';
const COLS = [['category', '분류', 120], ['item', '품목', 150], ['spec', '규격', 120], ['unit', '단위', 84], ['price', '단가', 104], ['note', '조건 (최소 수량, 약정 등)', 200]];
const dl = (id, list) => `<datalist id="${id}">${list.map(x => `<option value="${esc(x)}">`).join('')}</datalist>`;
const canEdit = () => can('quote.edit');

export async function render(page, actions, rest) {
  if (rest[0]) return editor(page, actions, rest[0], rest[1]);
  const meta = await api('/vendor-quotes/meta');
  if (canEdit()) actions.innerHTML = `<button type="button" class="btn" data-now>현재 단가 적기</button><a class="btn primary" href="#/vendor-quotes/new" style="text-decoration:none;color:#fff">${icon.plus}협력사 견적 등록</a>`;
  page.innerHTML = `<section class="card"><div class="vq-bar" style="padding:14px 16px;border-bottom:1px solid var(--line)">
      <div class="seg" aria-label="보기"><button type="button" data-tab="list" aria-pressed="${tab === 'list'}">받은 견적</button><button type="button" data-tab="cmp" aria-pressed="${tab === 'cmp'}">단가 비교</button></div>
      <select class="inp" data-f="category" aria-label="분류" style="width:auto"><option value="">모든 분류</option>${options(meta.categories.map(x => ({ id: x, name: x })), filter.category)}</select>
      <select class="inp" data-f="status" aria-label="상태" style="width:auto"><option value="">모든 상태</option>${options(Object.entries(meta.statuses).map(([id, name]) => ({ id, name })), filter.status)}</select>
      <input class="inp" data-f="q" placeholder="협력사, 품목, 제목, 고객사 검색" aria-label="협력사 견적 검색" value="${esc(filter.q)}" style="flex:1 1 220px;max-width:380px">
      <span class="sub" data-count style="margin-left:auto"></span></div><div class="scroll-x" data-month></div><div class="scroll-x" data-list></div></section>${['category', 'item', 'spec', 'kind', 'unit'].map(k => dl('vq-' + k, meta[k === 'category' ? 'categories' : k + 's'])).join('')}${dl('vq-vendor', meta.vendors)}`;
  let seq = 0, lines = null, groups = [];
  const month = page.querySelector('[data-month]');
  const box = page.querySelector('[data-list]'), count = page.querySelector('[data-count]');
  async function load() {
    const my = ++seq;
    if (tab !== 'cmp') month.innerHTML = '';
    if (tab === 'cmp') {
      const got = lines || await api('/vendor-quotes/lines');
      lines = got;
      if (my !== seq) return;
      const list = got.items.filter(x => (!filter.category || x.category === filter.category) && (!filter.status || x.status === filter.status) && matches(x, filter.q));
      count.textContent = '현재 운영 단가와 협력사별 최근 견적 비교';
      groups = groupLines(list, got.currents, c => !filter.status && (!filter.category || c.category === filter.category) && matches(c, filter.q));
      const sum = monthlyTable(groups);
      month.innerHTML = sum ? `<div class="vq-month"><h2>지금 운영과 월 비용 비교</h2><span class="sub">월 사용량을 적은 품목만 셉니다. 기한이 지난 단가와 미채택 견적은 뺍니다.</span></div>${sum}` : '';
      box.innerHTML = groups.length ? compareTable(groups, { edit: canEdit() }) : '<div class="empty">비교할 단가가 없습니다.</div>';
      return;
    }
    const { items } = await api('/vendor-quotes', { query: filter });
    if (my !== seq) return;
    count.textContent = `${items.length}건`;
    box.innerHTML = items.length ? `<table class="t"><thead><tr><th>견적일</th><th>협력사</th><th>제목</th><th>분류</th><th class="r">단가</th><th>관련 고객사</th><th>유효기한</th><th>원본</th><th>상태</th><th>등록자</th></tr></thead><tbody>
      ${items.map(x => `<tr class="click" data-id="${x.id}" tabindex="0"><td>${esc(x.quote_date)}</td><td><b>${esc(x.vendor)}</b></td><td class="wrap" style="min-width:180px">${esc(x.title)}</td><td class="wrap" style="min-width:140px">${x.categories.map(c => `<span class="tag" style="margin:1px 0">${esc(c)}</span>`).join(' ')}</td><td class="r">${x.item_count}개</td><td>${esc(x.customer_name || '—')}</td>
        <td>${x.valid_until ? `<span class="${expired(x) ? 'sub o' : ''}">${esc(x.valid_until)}${expired(x) ? '<br>기한 지남' : ''}</span>` : '—'}</td><td>${x.file_count ? `${x.file_count}개` : '—'}</td>
        <td>${canEdit() ? `<select class="inp sm q-st ${STATUS[x.status][1]}" data-st="${x.id}" aria-label="${esc(x.vendor)} 견적 상태" style="width:auto">${options(Object.entries(meta.statuses).map(([id, name]) => ({ id, name })), x.status)}</select>` : `<span class="pill ${STATUS[x.status][1]}">${STATUS[x.status][0]}</span>`}</td><td>${esc(x.created_name || '—')}</td></tr>`).join('')}</tbody></table>`
      : `<div class="empty">${filter.q || filter.status || filter.category ? '조건에 맞는 견적이 없습니다.' : '등록된 협력사 견적이 없습니다. [협력사 견적 등록]을 눌러 시작하세요.'}</div>`;
    box.querySelectorAll('[data-st]').forEach(sel => {
      const was = sel.value;
      ['click', 'keydown'].forEach(ev => sel.addEventListener(ev, e => e.stopPropagation()));
      sel.onchange = async () => {
        sel.disabled = true;
        try { await api(`/vendor-quotes/${sel.dataset.st}/status`, { method: 'POST', body: { status: sel.value } }); lines = null; toast('상태를 바꿨습니다.'); await load(); } catch (e) { fail(e); sel.value = was; sel.disabled = false; }
      };
    });
    box.querySelectorAll('[data-id]').forEach(tr => {
      tr.onclick = () => { location.hash = `#/vendor-quotes/${tr.dataset.id}`; };
      tr.onkeydown = e => { if (e.key === 'Enter') tr.onclick(); };
    });
  }
  const saved = () => { lines = null; tab = 'cmp'; page.querySelectorAll('[data-tab]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.tab === tab))); return load(); };
  actions.querySelector('[data-now]')?.addEventListener('click', () => editCurrent({}, saved));
  box.addEventListener('click', e => {
    const cur = e.target.closest('[data-cur]'), add = e.target.closest('[data-new]');
    if (cur) { const c = lines.currents.find(x => x.id === Number(cur.dataset.cur)); editCurrent({ ...c, vendor_name: c.vendor }, saved); }
    if (add) { const { category, item, spec, price_kind, unit } = groups[add.dataset.new]; editCurrent({ category, item, spec, price_kind, unit }, saved); }
  });
  page.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => { tab = b.dataset.tab; page.querySelectorAll('[data-tab]').forEach(x => x.setAttribute('aria-pressed', String(x === b))); load().catch(fail); }; });
  let t;
  page.querySelectorAll('[data-f]').forEach(el => { el[el.tagName === 'SELECT' ? 'onchange' : 'oninput'] = () => { filter[el.dataset.f] = el.value.trim(); clearTimeout(t); t = setTimeout(() => load().catch(fail), el.tagName === 'SELECT' ? 0 : 200); }; });
  await load();
}

async function editor(page, actions, idText, fromId) {
  const isNew = idText === 'new', from = isNew && Number(fromId);
  let [meta, v] = await Promise.all([api('/vendor-quotes/meta'), isNew ? (from ? api(`/vendor-quotes/${from}`) : null) : api(`/vendor-quotes/${Number(idText)}`)]);
  // 같은 협력사가 다시 준 견적: 앞 견적의 줄을 가져와 단가만 고침. 앞 견적은 그대로 남아 이전 단가로 비교됨
  if (from) v = { ...v, id: undefined, version: undefined, quote_date: today(), valid_until: '', status: 'review', files: [] };
  v ||= { vendor_name: '', title: '', quote_date: today(), valid_until: '', vat_included: 0, customer_name: '', contact: '', memo: '', status: 'review', items: [{}], files: [] };
  let { kinds, rows } = toGrid(v.items);
  if (!rows.length) rows = [{}];
  const edit = canEdit(), dis = edit ? '' : 'disabled';
  let dirty = !!from, busy = false, pending = [];
  const touch = () => { dirty = true; };
  const leaveOk = () => !dirty || confirm('저장하지 않은 내용이 있습니다. 나갈까요?');
  const off = () => { document.removeEventListener('click', onLink, true); window.removeEventListener('beforeunload', onUnload); };
  const onLink = e => {
    if (!page.isConnected) { off(); return; }
    const a = e.target.closest?.('a[href^="#/"]');
    if (a && !leaveOk()) { e.preventDefault(); e.stopPropagation(); }
  };
  const onUnload = e => { if (page.isConnected && dirty) e.preventDefault(); };
  document.addEventListener('click', onLink, true);
  window.addEventListener('beforeunload', onUnload);

  actions.innerHTML = `<a class="btn" href="#/vendor-quotes" style="text-decoration:none">목록</a>
    ${!isNew && edit ? `<a class="btn" href="#/vendor-quotes/new/${v.id}" style="text-decoration:none">다시 받은 견적 등록</a>` : ''}
    ${!isNew && can('quote.delete') ? '<button type="button" class="btn" data-del>삭제</button>' : ''}
    ${edit ? `<button type="button" class="btn primary" data-save>${isNew ? '등록' : '저장'}</button>` : ''}`;
  page.innerHTML = `
    ${from ? '<div class="notice navy">앞 견적의 내용을 가져왔습니다. 바뀐 단가를 고치고 견적일을 확인한 뒤 등록하세요. 앞 견적은 이전 단가로 남습니다.</div>' : ''}
    <section class="card"><div class="card-h"><h2>받은 견적</h2>
        ${isNew ? '' : `<select class="inp sm" data-status style="width:auto" aria-label="상태" ${dis}>${options(Object.entries(meta.statuses).map(([id, name]) => ({ id, name })), v.status)}</select>`}
        ${edit && can('master.edit') ? '<button type="button" class="btn sm" data-partner>+ 거래처 등록</button>' : ''}</div>
      <form class="card-b" data-head onsubmit="return false"><div class="grid g3">
        <label class="field">협력사<input class="inp" name="vendor_name" list="vq-vendor" data-known="carrier" data-was="${esc(v.id ? v.vendor_name : '')}" maxlength="100" value="${esc(v.vendor_name)}" ${dis} autocomplete="off" placeholder="이름을 적어 찾기"></label>
        <label class="field">제목<input class="inp" name="title" maxlength="200" value="${esc(v.title)}" ${dis} autocomplete="off" placeholder="예: 원삼센터 지게차 임대 견적"></label>
        <label class="field">관련 고객사 (선택)<input class="inp" name="customer_name" list="vq-cust" data-known="customer" data-was="${esc(v.id ? v.customer_name || '' : '')}" maxlength="100" value="${esc(v.customer_name)}" ${dis} autocomplete="off" placeholder="이름을 적어 찾기 (비워도 됨)"></label>
        <label class="field">견적일<input class="inp" type="date" name="quote_date" value="${esc(v.quote_date)}" ${dis}></label>
        <label class="field">유효기한 (선택)<input class="inp" type="date" name="valid_until" value="${esc(v.valid_until)}" ${dis}></label>
        <label class="field">부가세<select class="inp" name="vat_included" ${dis}><option value="0">별도 (단가에 부가세 없음)</option><option value="1"${v.vat_included ? ' selected' : ''}>포함 (비교할 때 1.1로 나눔)</option></select></label>
        <label class="field">담당자 (선택)<input class="inp" name="contact" maxlength="100" value="${esc(v.contact)}" ${dis} autocomplete="off" placeholder="이름, 연락처"></label>
        <label class="field" style="grid-column:span 2">메모 (선택)<input class="inp" name="memo" maxlength="1000" value="${esc(v.memo)}" ${dis} autocomplete="off"></label>
      </div></form></section>
    <section class="card"><div class="card-h"><h2 style="flex:none">받은 단가</h2><span class="sub" style="flex:1 1 200px">품목·규격·단위를 같은 이름으로 적어야 협력사끼리 비교됩니다. 적은 이름은 다음부터 목록에 나옵니다</span>${edit ? '<button type="button" class="btn sm" data-kind title="구내용·수송용·운반비처럼 한 품목에 단가가 여럿일 때">+ 단가 카테고리</button>' : ''}</div>
      <div class="scroll-x"><table class="t q-grid"><thead></thead><tbody></tbody></table></div>
      ${edit ? '<div class="card-b" style="flex-direction:row;align-items:center;flex-wrap:wrap;gap:12px"><button type="button" class="btn sm" data-row>+ 행 추가</button><span class="sub">엑셀에서 복사한 표를 칸에 붙여 넣으면 여러 행이 한 번에 들어갑니다. 머리글(품목, 규격, 구내용, 수송용 등)까지 함께 복사하면 단가 카테고리도 만들어집니다. 금액이 정해지지 않았으면 단가를 비우고 조건에 적으세요.</span></div>' : ''}</section>
    <section class="card"><div class="card-h"><h2>견적서 원본</h2><span class="sub">PDF, 엑셀, 워드, 한글, 사진 · 파일마다 15MB까지</span>${edit ? '<label class="btn sm">파일 붙이기<input type="file" multiple data-file hidden accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.xlsx,.xls,.xlsb,.xlsm,.docx,.doc,.pptx,.hwp,.hwpx"></label>' : ''}</div><div class="card-b">${edit ? '<div class="drop vq-drop"><b>파일을 끌어다 놓거나, 캡처한 뒤 Ctrl+V를 누르세요</b><span>이 화면 어디서나 됩니다. 탐색기에서 복사한 파일도 Ctrl+V로 들어갑니다.</span><button type="button" class="btn sm" data-paste>캡처 붙여 넣기</button></div>' : ''}<div data-files class="vq-files"></div></div></section>
    ${dl('vq-vendor', meta.vendors)}${dl('vq-cust', meta.customers)}${dl('vq-category', meta.categories)}${dl('vq-item', meta.items)}${dl('vq-spec', meta.specs)}${dl('vq-kind', meta.kinds)}${dl('vq-unit', meta.units)}`;

  const f = page.querySelector('[data-head]');
  f.oninput = f.onchange = e => { v[e.target.name] = e.target.value; touch(); };
  page.querySelector('[data-partner]')?.addEventListener('click', () => editPartner(undefined, { onSaved: async () => { meta = await api('/vendor-quotes/meta'); page.querySelector('#vq-vendor').outerHTML = dl('vq-vendor', meta.vendors); page.querySelector('#vq-cust').outerHTML = dl('vq-cust', meta.customers); } }));

  /* 단가 표 */
  const tbody = page.querySelector('.q-grid tbody'), thead = page.querySelector('.q-grid thead'), isPrice = k => k === 'price' || /^p\d+$/.test(k);
  /** 카테고리가 있으면 단위·단가 칸 대신 카테고리마다 단가 칸 하나 (단위는 머리글에) */
  const cols = () => kinds.length ? [COLS[0], ['item', '품목', 110], ['spec', '규격', 145], ...kinds.map((k, n) => [`p${n}`, k.name || `카테고리 ${n + 1}`, 136]), COLS[5]] : COLS;
  const okPrice = x => /^\d+(\.\d{1,2})?$/.test(x);
  const drawRows = () => {
    const COLS = cols(), kindOf = k => kinds[k.slice(1)];
    thead.innerHTML = `<tr><th></th>${COLS.map(([k, l, w]) => `<th style="min-width:${w}px">${/^p\d/.test(k) ? `<div class="vq-kind">${edit ? `<div><input class="inp sm" data-kn="${k.slice(1)}" value="${esc(kindOf(k).name)}" list="vq-kind" maxlength="50" placeholder="예: 구내용" aria-label="${k.slice(1) * 1 + 1}번째 단가 카테고리 이름" autocomplete="off"><button type="button" class="btn sm" data-kx="${k.slice(1)}" aria-label="${esc(l)} 카테고리 빼기" title="카테고리 빼기">×</button></div><input class="inp sm" data-ku="${k.slice(1)}" value="${esc(kindOf(k).unit)}" list="vq-unit" maxlength="30" placeholder="단위 (예: 매)" aria-label="${esc(l)} 단위" autocomplete="off">` : `${esc(l)}<span class="sub">${kindOf(k).unit ? `원/${esc(kindOf(k).unit)}` : ''}</span>`}</div>` : l}</th>`).join('')}<th></th></tr>`;
    tbody.innerHTML = rows.map((r, y) => `<tr data-y="${y}"><td class="sub r">${y + 1}</td>${COLS.map(([k, l], x) => `<td><input class="inp sm${isPrice(k) ? ' num' : ''}" data-x="${x}" value="${esc(isPrice(k) ? comma(r[k]) : r[k])}" ${dis} aria-label="${esc(l)}" autocomplete="off" ${isPrice(k) ? 'inputmode="decimal"' : k === 'note' ? 'maxlength="300"' : `list="vq-${k}"`}></td>`).join('')}
      <td class="act">${edit ? `<button type="button" class="btn sm" data-dup="${y}" aria-label="${y + 1}번째 행 복사" title="행 복사">⧉</button> <button type="button" class="btn sm" data-rm="${y}" aria-label="${y + 1}번째 행 삭제" title="행 삭제">×</button>` : ''}</td></tr>`).join('');
  };
  const put = (y, k, text) => { const s = String(text).trim(); rows[y][k] = isPrice(k) ? s.replace(/[,\s원₩]/g, '') : s; touch(); };
  /** 새 행은 바로 위 행의 분류를 이어 씀 */
  const next = () => ({ category: rows.at(-1)?.category || '' });
  const focus = (y, x) => tbody.querySelector(`tr[data-y="${y}"] [data-x="${x}"]`)?.focus();
  drawRows();
  if (edit) {
    const at = e => { const i = e.target.closest('[data-x]'); return i && { i, x: Number(i.dataset.x), y: Number(i.closest('tr').dataset.y), k: cols()[i.dataset.x][0] }; };
    tbody.oninput = e => { const p = at(e); if (!p) return; if (isPrice(p.k)) liveComma(p.i); put(p.y, p.k, p.i.value); };
    tbody.addEventListener('focusout', e => { const p = at(e); if (p && isPrice(p.k) && rows[p.y]) p.i.classList.toggle('bad', !!String(rows[p.y][p.k] ?? '') && !okPrice(rows[p.y][p.k])); });
    tbody.onkeydown = e => {
      const p = e.key === 'Enter' && !e.isComposing && at(e);
      if (!p) return;
      e.preventDefault();
      if (p.y === rows.length - 1) { rows.push(next()); touch(); drawRows(); }
      focus(p.y + 1, p.x);
    };
    tbody.onpaste = e => {
      const p = at(e), text = e.clipboardData.getData('text/plain').replace(/\r/g, '').replace(/\n+$/, '');
      if (!p || !/[\t\n]/.test(text)) return;
      e.preventDefault();
      const grid = text.split('\n').map(l => l.split('\t'));
      const table = readTable(grid);
      if (table) { addTable(table, p.y); return; }
      if (p.y + grid.length > 300) { toast('한 견적은 300행까지 적을 수 있습니다.', true); return; }
      grid.forEach((cells, dy) => {
        if (!rows[p.y + dy]) rows[p.y + dy] = next();
        cells.forEach((c, dx) => {
          const col = cols()[p.x + dx], got = col && isPrice(col[0]) && parsePrice(c), y = p.y + dy;
          if (!col) return;
          put(y, col[0], got ? got.price : c);
          if (got?.unit) { const to = col[0] === 'price' ? rows[y] : kinds[col[0].slice(1)]; to.unit ||= got.unit; }
        });
      });
      drawRows();
    };
    tbody.onclick = e => {
      const rm = e.target.closest('[data-rm]'), dup = e.target.closest('[data-dup]');
      if (rm) { rows.splice(Number(rm.dataset.rm), 1); if (!rows.length) rows.push({}); } else if (dup) rows.splice(Number(dup.dataset.dup) + 1, 0, { ...rows[dup.dataset.dup] }); else return;
      touch(); drawRows();
    };
    /* 분류는 한 번만 적으면 아래 빈 행에도 (붙여 넣은 표에는 분류가 없음) */
    tbody.addEventListener('change', e => {
      const p = at(e);
      if (p?.k !== 'category' || !rows[p.y].category) return;
      let n = 0;
      for (const r of rows.slice(p.y + 1)) { if (r.category) break; if (r.item) { r.category = rows[p.y].category; n++; } }
      if (n) tbody.querySelectorAll('[data-x="0"]').forEach((el, y) => { el.value = rows[y].category || ''; });
    });
    /** 머리글까지 복사한 표: 머리글대로 칸을 찾아 넣고, 단가 열이 여럿이면 카테고리로 */
    function addTable(t, y) {
      const blank = r => !Object.entries(r).some(([k, s]) => k !== 'category' && String(s ?? '').trim() !== ''), category = rows[y]?.category || rows.find(r => r.category)?.category || '';
      const keep = rows.filter(r => !blank(r));
      if (keep.length + t.rows.length > 300) { toast('한 견적은 300행까지 적을 수 있습니다.', true); return; }
      let map = [];
      if (t.kinds.length || kinds.length) {
        let base = kinds.length ? { kinds, rows: keep } : keep.length ? split(keep) : { kinds: [], rows: [] };
        const find = (name, unit) => { let n = base.kinds.findIndex(k => k.name === name && k.unit === unit); if (n < 0) n = base.kinds.push({ name, unit }) - 1; return n; };
        map = t.kinds.map(k => find(k.name, k.unit));
        rows = [...base.rows, ...t.rows.map(r => {
          const out = { category: r.category || category, item: r.item, spec: r.spec, note: r.note };
          r.prices.forEach((x, n) => { out[`p${map[n]}`] = x; });
          if (r.price !== '') out[`p${find('단가', r.unit)}`] = r.price;
          return out;
        })];
        kinds = base.kinds;
      } else rows = [...keep, ...t.rows.map(({ prices, ...r }) => ({ ...r, category: r.category || category }))];
      touch(); drawRows();
      toast(`${t.rows.length}행을 넣었습니다.${kinds.length ? ` 단가 카테고리: ${kinds.map(k => k.name).filter(Boolean).join(', ')}.` : ''}${category ? '' : ' 분류는 첫 행에 적으면 아래 행에도 들어갑니다.'}`);
    }
    thead.oninput = e => { const { kn, ku } = e.target.dataset, k = kinds[kn ?? ku]; if (!k) return; k[kn === undefined ? 'unit' : 'name'] = e.target.value.trim(); touch(); };
    thead.onclick = e => {
      const b = e.target.closest('[data-kx]');
      if (!b) return;
      const n = Number(b.dataset.kx);
      if (kinds.length > 1 && rows.some(r => String(r[`p${n}`] ?? '') !== '') && !confirm(`${kinds[n].name || `${n + 1}번째`} 카테고리에 적은 단가를 모두 뺄까요?`)) return;
      ({ kinds, rows } = dropKind(kinds, rows, n));
      touch(); drawRows();
    };
    page.querySelector('[data-kind]').onclick = () => {
      if (kinds.length >= 10) { toast('단가 카테고리는 10개까지 넣을 수 있습니다.', true); return; }
      if (!kinds.length) ({ kinds, rows } = split(rows));
      kinds.push({ name: '', unit: '' });
      touch(); drawRows();
      thead.querySelectorAll('[data-kn]')[Math.max(0, kinds.findIndex(k => !k.name))]?.focus();
    };
    page.querySelector('[data-row]').onclick = () => { rows.push(next()); touch(); drawRows(); focus(rows.length - 1, 1); };
  }

  /* 원본 파일: 새 견적은 등록할 때 함께, 등록한 견적은 고르는 즉시 올림 */
  const files = page.querySelector('[data-files]');
  const send = list => { const fd = new FormData(); list.forEach(x => fd.append('files[]', x)); return fd; };
  const srcs = new Map(), src = x => srcs.get(x) || srcs.set(x, URL.createObjectURL(x)).get(x); // 올리기 전 사진의 작은 그림
  const drawFiles = () => {
    files.innerHTML = [...v.files.map(x => `<div class="vq-file"><button type="button" class="btn sm" data-open="${x.id}">${x.inline ? '열기' : '내려받기'}</button><span>${esc(x.name)}</span><span class="sub">${size(x.size)}</span>${edit ? `<button type="button" class="btn sm" data-off="${x.id}" aria-label="${esc(x.name)} 삭제">삭제</button>` : ''}</div>`),
      ...pending.map((x, i) => `<div class="vq-file"><span class="pill orange">등록할 때 올라감</span>${x.type.startsWith('image/') ? `<img class="vq-thumb" src="${src(x)}" alt="">` : ''}<span>${esc(x.name)}</span><span class="sub">${size(x.size)}</span><button type="button" class="btn sm" data-cancel="${i}">빼기</button></div>`)].join('') || '<span class="sub">붙인 파일이 없습니다.</span>';
  };
  const size = b => b >= 1048576 ? `${(b / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(b / 1024))}KB`;
  drawFiles();
  /* 고르기·끌어 놓기(drop-file.js)·붙여 넣기가 모두 여기로 옴. 안 되는 파일은 등록하기 전에 알림 */
  const picker = page.querySelector('[data-file]'), MAX = 10, MB = 15; // 서버 VendorQuoteController 와 같게
  let sending = false;
  const add = async list => {
    if (!list.length) return;
    if (sending || busy) { toast('저장하는 중입니다. 끝난 뒤 다시 붙여 주세요.', true); return; }
    const exts = picker.accept.split(','), bad = list.find(f => !exts.some(x => f.name.toLowerCase().endsWith(x)));
    if (bad) { toast(`${bad.name}: PDF, 엑셀, 워드, 한글, 사진만 붙일 수 있습니다.`, true); return; }
    const big = list.find(f => !f.type.startsWith('image/') && f.size > MB * 1048576); // 사진은 줄여서 올라감
    if (big) { toast(`${big.name}: ${size(big.size)}입니다. 파일마다 ${MB}MB까지 붙일 수 있습니다.`, true); return; }
    if (v.files.length + pending.length + list.length > MAX) { toast(`한 견적에는 파일을 ${MAX}개까지 붙일 수 있습니다.`, true); return; }
    if (isNew) { pending.push(...list); touch(); drawFiles(); toast(`파일 ${list.length}개를 넣었습니다. 견적을 등록할 때 함께 올라갑니다.`); return; }
    sending = true;
    toast('파일을 올리는 중입니다.');
    try { v.files = (await api(`/vendor-quotes/${v.id}/files`, { method: 'POST', body: send(list) })).files; toast('파일을 붙였습니다.'); drawFiles(); } catch (err) { toast(Object.values(err.fields || {}).join(' ') || err.message, true); } finally { sending = false; }
  };
  if (picker) {
    picker.onchange = () => { const list = [...picker.files]; picker.value = ''; add(list); };
    /* 캡처는 이름이 모두 image.png 라서 붙인 때를 이름으로 */
    const named = list => list.map((f, i) => {
      if (!f.type.startsWith('image/') || !/^(image|캡처)\.\w+$/i.test(f.name)) return f;
      const d = new Date(), two = n => String(n).padStart(2, '0');
      return new File([f], `캡처_${two(d.getMonth() + 1)}${two(d.getDate())}_${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}${i ? `_${i + 1}` : ''}.${f.name.split('.').pop()}`, { type: f.type });
    });
    const paste = e => {
      if (!files.isConnected) { document.removeEventListener('paste', paste); return; }
      const got = [...(e.clipboardData?.files || [])];
      // 엑셀 칸을 복사하면 글자와 그림이 같이 옴: 글자가 있으면 단가 칸 붙여 넣기로 둠. 창이 떠 있으면 그 창의 일
      if (!got.length || e.clipboardData.getData('text/plain').trim() || document.querySelector('.modal-bg')) return;
      e.preventDefault();
      add(named(got));
    };
    document.addEventListener('paste', paste);
    page.querySelector('[data-paste]').onclick = async () => add(named(await readCapture()));
  }
  files.onclick = async e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.cancel) { const [x] = pending.splice(Number(b.dataset.cancel), 1); if (srcs.has(x)) { URL.revokeObjectURL(srcs.get(x)); srcs.delete(x); } drawFiles(); return; }
    const x = v.files.find(y => y.id === Number(b.dataset.open || b.dataset.off));
    if (b.dataset.off) {
      if (!confirm(`${x.name} 파일을 지울까요? 되돌릴 수 없습니다.`)) return;
      try { v.files = (await api(`/vendor-quote-files/${x.id}`, { method: 'DELETE' })).files; drawFiles(); } catch (err) { fail(err); }
      return;
    }
    const tabWin = x.inline ? window.open('', '_blank') : null; // 누른 순간에 열어야 팝업으로 막히지 않음
    try {
      const blob = await (await api(`/vendor-quote-files/${x.id}`, { raw: true })).blob();
      if (tabWin) tabWin.location = URL.createObjectURL(blob); else download(blob, x.name);
    } catch (err) { tabWin?.close(); fail(err); }
  };

  const reload = () => { dirty = false; off(); return editor(page, actions, String(v.id)); };
  page.querySelector('[data-status]')?.addEventListener('change', async e => {
    if (dirty) { toast('먼저 저장한 뒤 상태를 바꿔 주세요.', true); e.target.value = v.status; return; }
    try { await api(`/vendor-quotes/${v.id}/status`, { method: 'POST', body: { status: e.target.value } }); toast('상태를 바꿨습니다.'); await reload(); } catch (err) { fail(err); e.target.value = v.status; }
  });
  actions.querySelector('[data-del]')?.addEventListener('click', async () => {
    if (!confirm(`${v.vendor_name} "${v.title}" 견적과 붙인 파일을 지울까요? 되돌릴 수 없습니다.`)) return;
    try { await api(`/vendor-quotes/${v.id}`, { method: 'DELETE' }); dirty = false; toast('지웠습니다.'); location.hash = '#/vendor-quotes'; } catch (e) { fail(e); }
  });
  actions.querySelector('[data-save]')?.addEventListener('click', async e => {
    if (busy) return;
    const used = kinds.filter((k, n) => k.name || rows.some(r => String(r[`p${n}`] ?? '') !== '')), nameless = kinds.findIndex((k, n) => !k.name && used.includes(k));
    if (nameless >= 0) { toast(`${nameless + 1}번째 단가 카테고리의 이름을 적어 주세요. 예: 구내용, 수송용`, true); thead.querySelector(`[data-kn="${nameless}"]`)?.focus(); return; }
    if (new Set(used.map(k => `${k.name}|${k.unit}`)).size < used.length) { toast('이름과 단위가 같은 단가 카테고리가 둘 있습니다. 하나를 빼거나 이름을 바꿔 주세요.', true); return; }
    busy = true; e.target.disabled = true;
    try {
      const { files: _, ...head } = v, body = { ...head, items: toItems(kinds, rows) };
      const r = await api(isNew ? '/vendor-quotes' : `/vendor-quotes/${v.id}`, { method: isNew ? 'POST' : 'PUT', body });
      dirty = false;
      let bad = '';
      if (isNew && pending.length) await api(`/vendor-quotes/${r.id}/files`, { method: 'POST', body: send(pending) }).catch(err => { bad = Object.values(err.fields || {}).join(' ') || err.message; });
      toast(bad ? `견적은 등록했지만 파일을 올리지 못했습니다. ${bad}` : isNew ? '협력사 견적을 등록했습니다.' : '저장했습니다.', !!bad);
      if (isNew) location.hash = `#/vendor-quotes/${r.id}`; else await reload();
    } catch (err) { toast(Object.values(err.fields || {}).join(' ') || err.message, true); } finally { busy = false; e.target.disabled = false; }
  });
}

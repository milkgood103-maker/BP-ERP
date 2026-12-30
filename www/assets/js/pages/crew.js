// 설치팀 정산 (12-30 사용자): 거래처 관리의 직영설치팀을 불러와 달마다 정산하고, 연도별 누계를 봄. 칸 순서는 사용자 엑셀 양식 그대로
import { api, can, esc, fail, icon, modal, state, toast, today, won } from '../core.js';
import { COLS, INPUT, RESULT, TAX, calc, cells, match, money, parse, sum } from '../crew-calc.js';
import { comma, liveComma } from './quotes.js';
import { editPartner, newPartner } from './partners.js';
import { download, makeStyledXlsx, makeStyledBook, readSheet } from '../xlsx.js';

const TABS = [['month', '월 정산'], ['year', '연도별 누계']];
const ymText = s => `${s.slice(0, 4)}년 ${Number(s.slice(5))}월`;
const head = c => c.k === 'total' ? '합계(세금 포함)' : c.l;
const amount = v => v ? `<span${v < 0 ? ' style="color:var(--orange)"' : ''}>${won(v)}</span>` : '<span class="sub">0</span>';
const STRONG = ['gross', 'supply', 'total', 'pay'];
// 드물게 적는 칸은 좁게, 실지급은 화면이 좁아도 오른쪽에 늘 보이게
const FEW = ['missed', 'support', 'defect', 'extra', 'etc'], pin = k => k === 'pay' ? ' pin' : '';
const FORMULA = '합계 = 선불비 + 지급누락 + 비용지원 + 취급하자 + 추가공제 · 공급가액 = 합계 − 수수료 − 기타 · 실지급 = 공급가액 + 세금 − 착불비. 빼야 할 금액은 앞에 - 를 붙여 적으세요.';
// 저장하지 않은 달은 다른 메뉴에 다녀와도 남김 (로그인한 사람마다)
let drafts = {}, draftsOf = null, item = 'pay';

export async function render(page, actions, [tab = 'month', at] = []) {
  if (draftsOf !== state.user?.id) { drafts = {}; draftsOf = state.user?.id; }
  if (!TABS.some(([k]) => k === tab)) tab = 'month';
  const now = today(), ym = /^20\d\d-(0[1-9]|1[0-2])$/.test(at || '') ? at : /^20\d\d$/.test(at || '') && at !== now.slice(0, 4) ? `${at}-12` : now.slice(0, 7);
  const go = (t, v) => { const h = `#/crew/${t}/${v}`; if (location.hash === h) render(page, actions, [t, v]).catch(fail); else location.hash = h; };
  page.innerHTML = `<div class="filters"><div class="seg" role="group" aria-label="설치팀 정산 메뉴">${TABS.map(([k, l]) => `<button type="button" data-tab="${k}" aria-pressed="${tab === k}">${l}</button>`).join('')}</div>
    ${tab === 'month' ? `<input class="inp sm" type="month" data-ym value="${ym}" aria-label="정산월" style="width:160px">`
      : `<div style="display:flex;gap:6px;align-items:center"><button type="button" class="btn sm" data-y="-1" aria-label="앞 해">◀</button><b>${ym.slice(0, 4)}년</b><button type="button" class="btn sm" data-y="1" aria-label="다음 해">▶</button></div>`}</div>
    <div data-body style="display:flex;flex-direction:column;gap:16px;min-width:0"></div>`;
  page.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => go(b.dataset.tab, b.dataset.tab === 'year' ? ym.slice(0, 4) : ym); });
  page.querySelector('[data-ym]')?.addEventListener('change', e => e.target.value && go('month', e.target.value));
  page.querySelectorAll('[data-y]').forEach(b => { b.onclick = () => go('year', Number(ym.slice(0, 4)) + Number(b.dataset.y)); });
  actions.innerHTML = '';
  await (tab === 'year' ? yearly : monthly)(page.querySelector('[data-body]'), actions, ym, go);
}

/* ---------- 월 정산 ---------- */
async function monthly(box, actions, ym, go) {
  let r = await api('/crew/month', { query: { ym } });
  const draft = drafts[ym] ||= {}; // { 팀 id: { 칸: 값 } } 저장하지 않은 것만
  const locked = () => !!r.confirmed_at;
  const rowOf = t => { const v = { ...t, ...draft[t.id] }; return { ...v, ...(draft[t.id] ? calc(v) : {}) }; };
  const rows = () => r.items.map(rowOf);
  const reload = async msg => { r = await api('/crew/month', { query: { ym } }); draw(); if (msg) toast(msg); };
  const set = (id, k, v) => {
    const t = r.items.find(x => x.id === id), d = { ...draft[id], [k]: v };
    if ([...INPUT, 'tax', 'memo'].every(x => !(x in d) || (d[x] ?? '') === (t[x] ?? ''))) delete draft[id]; else draft[id] = d;
  };
  draw();

  function draw() {
    if (locked()) for (const k of Object.keys(draft)) delete draft[k];
    actions.innerHTML = `${r.items.length ? `<button type="button" class="btn" data-xlsx>${icon.down}엑셀</button>` : ''}${locked() ? '<button type="button" class="btn" data-release>확정 풀기</button>'
      : `<button type="button" class="btn" data-paste>엑셀 표 붙여넣기</button>${r.items.length ? '<button type="button" class="btn" data-confirm>확정</button><button type="button" class="btn primary" data-save>저장</button>' : ''}`}`;
    actions.querySelector('[data-paste]')?.addEventListener('click', () => paste());
    actions.querySelector('[data-save]')?.addEventListener('click', save);
    actions.querySelector('[data-xlsx]')?.addEventListener('click', excel);
    actions.querySelector('[data-confirm]')?.addEventListener('click', () => mark('confirm', `${ymText(ym)} 설치팀 정산을 확정할까요?\n확정하면 풀기 전에는 고칠 수 없습니다.`, '확정했습니다.'));
    actions.querySelector('[data-release]')?.addEventListener('click', () => mark('release', `${ymText(ym)} 확정을 풀까요?`, '확정을 풀었습니다.'));
    if (!r.items.length) {
      box.innerHTML = `<section class="card"><div class="empty">직영설치팀으로 등록한 거래처가 없습니다.<br>거래처 관리에서 협력사 종류를 "직영설치팀"으로 고르면 여기에 나옵니다.<br><br>${r.can_add ? '<button type="button" class="btn primary" data-new>설치팀 등록</button> ' : ''}<button type="button" class="btn" data-paste2>엑셀 표로 한 번에 등록</button></div></section>`;
      box.querySelector('[data-new]')?.addEventListener('click', addTeam);
      box.querySelector('[data-paste2]').onclick = () => paste();
      return;
    }
    const dis = locked() ? 'disabled' : '';
    box.innerHTML = `<div data-kpis></div>
      <section class="card"><div class="card-h"><h2>${ymText(ym)} 설치팀 정산</h2>${locked() ? `<span class="pill green">확정</span><span class="sub">${esc(r.confirmed_at.slice(0, 16))}${r.confirmed_by ? ` · ${esc(r.confirmed_by)}` : ''}</span>` : '<span class="sub" data-dirty></span>'}${r.can_add && !locked() ? '<button type="button" class="btn sm" data-new style="margin-left:auto">+ 설치팀 등록</button>' : ''}</div>
      <div class="scroll-x"><table class="t crew"><thead><tr><th>설치팀</th>${COLS.map(c => `<th class="r${pin(c.k)}">${head(c)}</th>${c.k === 'supply' ? '<th>세금 구분</th>' : ''}`).join('')}<th>메모</th></tr></thead>
      <tbody>${r.items.map((t, y) => { const v = rowOf(t); return `<tr data-id="${t.id}"><td><b>${esc(t.name)}</b>${t.off ? `<div class="sub" style="color:var(--orange)">${esc(t.off)}</div>` : ''}</td>${COLS.map(c => c.in
        ? `<td><input class="inp sm num${FEW.includes(c.k) ? ' few' : ''}" data-k="${c.k}" data-y="${y}" value="${v[c.k] ? comma(v[c.k]) : ''}" inputmode="text" ${dis} aria-label="${esc(t.name)} ${c.l}"></td>`
        : `<td class="r${pin(c.k)}" data-o="${c.k}"></td>${c.k === 'supply' ? `<td><select class="inp sm" data-k="tax" ${dis} aria-label="${esc(t.name)} 세금 구분" style="width:146px">${Object.entries(TAX).map(([k, l]) => `<option value="${k}"${v.tax === k ? ' selected' : ''}>${l}</option>`).join('')}</select></td>` : ''}`).join('')}
        <td><input class="inp sm" data-k="memo" data-y="${y}" value="${esc(v.memo || '')}" maxlength="300" ${dis} aria-label="${esc(t.name)} 메모" style="width:160px"></td></tr>`; }).join('')}</tbody>
      <tfoot><tr><td>합계 ${r.items.length}팀</td>${COLS.map(c => `<td class="r${pin(c.k)}" data-s="${c.k}"></td>${c.k === 'supply' ? '<td></td>' : ''}`).join('')}<td></td></tr></tfoot></table></div>
      <div class="card-b"><span class="sub">${FORMULA}</span></div></section>`;
    box.querySelector('[data-new]')?.addEventListener('click', addTeam);
    const tb = box.querySelector('tbody'), idOf = el => Number(el.closest('tr').dataset.id);
    tb.addEventListener('input', e => {
      const k = e.target.dataset.k;
      if (!k || k === 'tax') return;
      if (k === 'memo') set(idOf(e.target), k, e.target.value.trim() || null);
      else { liveComma(e.target); set(idOf(e.target), k, money(e.target.value) ?? NaN); }
      refresh(idOf(e.target));
    });
    tb.addEventListener('change', e => { if (e.target.dataset.k === 'tax') { set(idOf(e.target), 'tax', e.target.value); refresh(idOf(e.target)); } });
    tb.addEventListener('focusout', e => { const k = e.target.dataset.k; if (INPUT.includes(k)) e.target.classList.toggle('bad', money(e.target.value) === null); });
    // Enter 는 아래 팀의 같은 칸으로. 엑셀에서 여러 칸을 복사해 칸에 붙이면 표 붙여넣기 창으로
    tb.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.isComposing || !e.target.dataset.y) return;
      e.preventDefault();
      tb.querySelector(`[data-k="${e.target.dataset.k}"][data-y="${Number(e.target.dataset.y) + 1}"]`)?.focus();
    });
    tb.addEventListener('paste', e => { const t = e.clipboardData?.getData('text') || ''; if (/\t|\n\S/.test(t.trimEnd())) { e.preventDefault(); paste(t); } });
    r.items.forEach(t => refresh(t.id, false));
    totals();
  }

  function refresh(id, all = true) {
    const v = rowOf(r.items.find(t => t.id === id)), tr = box.querySelector(`tr[data-id="${id}"]`);
    tr.querySelectorAll('[data-o]').forEach(td => { const k = td.dataset.o, x = amount(v[k]); td.innerHTML = STRONG.includes(k) ? `<b>${x}</b>` : x; });
    if (all) totals();
  }
  function totals() {
    const list = rows(), n = Object.keys(draft).length, t = Object.fromEntries(COLS.map(c => [c.k, sum(list, c.k)]));
    box.querySelectorAll('[data-s]').forEach(td => { td.innerHTML = amount(t[td.dataset.s]); });
    box.querySelector('[data-kpis]').outerHTML = `<div class="kpis" data-kpis><div class="kpi dark"><span class="l">실지급</span><span class="v">${won(t.pay)}<small> 원</small></span><span class="sub">${list.filter(x => INPUT.some(k => x[k])).length}팀</span></div>
      <div class="kpi"><span class="l">공급가액</span><span class="v">${won(t.supply)}<small> 원</small></span><span class="sub">부가세 ${won(t.vat)}${t.income ? ` · 기타소득세 ${won(t.income)}` : ''}</span></div>
      <div class="kpi"><span class="l">수수료</span><span class="v">${won(t.fee)}<small> 원</small></span></div><div class="kpi"><span class="l">착불비(기지급금)</span><span class="v">${won(t.cod)}<small> 원</small></span></div></div>`;
    const d = box.querySelector('[data-dirty]');
    if (d) d.innerHTML = n ? `<b style="color:var(--orange)">저장하지 않은 팀 ${n}곳</b>` : '';
    const s = actions.querySelector('[data-save]'), c = actions.querySelector('[data-confirm]');
    if (s) s.disabled = !n;
    if (c) { c.disabled = !!n || !r.items.some(x => x.saved); c.title = n ? '저장한 뒤 확정할 수 있습니다' : ''; }
  }

  async function save(e) {
    const list = rows().filter(v => draft[v.id]), wrong = list.find(v => INPUT.some(k => Number.isNaN(v[k])));
    if (wrong) { toast(`${wrong.name}의 금액에 숫자가 아닌 글자가 있습니다.`, true); return; }
    e.target.disabled = true;
    try {
      await api('/crew/month', { method: 'PUT', body: { ym, rows: list.map(v => ({ partner_id: v.id, tax: v.tax, memo: v.memo, ...Object.fromEntries(INPUT.map(k => [k, v[k]])) })) } });
      for (const k of Object.keys(draft)) delete draft[k];
      await reload('저장했습니다.');
    } catch (err) { fail(err); totals(); }
  }
  async function mark(what, ask, done) {
    if (!confirm(ask)) return;
    try { await api(`/crew/${what}`, { method: 'POST', body: { ym } }); await reload(done); } catch (e) { fail(e); }
  }
  function addTeam() { editPartner({ ...newPartner(), is_carrier: 1, roles: ['crew'] }, { onSaved: () => reload() }); }

  function excel() {
    const list = rows();
    const cols = COLS.map(c => c.k);
    download(makeStyledXlsx([[{ v: `${ymText(ym)} 설치팀 정산${locked() ? '' : ' (확정 전)'}`, s: 'title' }], [], ['설치팀', ...COLS.map(head), '메모'].map(v => ({ v, s: 'head' })),
      ...list.map(v => [{ v: v.name, s: 'cell' }, ...cols.map(k => ({ v: v[k] || 0, s: 'num' })), { v: v.memo || '', s: 'cell' }]),
      [{ v: '합계', s: 'head' }, ...cols.map(k => ({ v: sum(list, k), s: 'num' })), { v: '', s: 'cell' }]],
    { sheet: `${Number(ym.slice(5))}월`, widths: [16, ...cols.map(() => 13), 24], merges: ['A1:P1'], heights: { 1: 34 }, landscape: true }), `설치팀정산_${ym}.xlsx`);
  }

  /** 엑셀 표 붙여넣기: 이름으로 팀을 찾고, 표에 있던 계산과 다른 줄을 보여 준 뒤 화면에만 채움 (저장은 따로) */
  function paste(first = '') {
    let source = first ? cells(first) : null;
    const m = modal(`${ymText(ym)} 엑셀 표 붙여넣기`, `<p class="sub" style="margin:0 0 10px">엑셀에서 팀 이름 칸부터 실지급까지 머리글과 함께 복사해 아래에 붙여 주세요. 같은 팀에 이미 적은 금액은 표의 값으로 바뀝니다.</p>
      <textarea class="inp" data-text rows="5" placeholder="여기에 붙여넣기 (Ctrl+V)" aria-label="엑셀 표">${esc(first)}</textarea>
      <label class="btn sm" style="margin:8px 0 12px;width:max-content">엑셀 파일 고르기<input type="file" data-file accept=".xlsx,.csv" hidden></label><div data-out></div>`,
    { wide: true, footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok disabled>화면에 채우기</button>' });
    const out = m.el.querySelector('[data-out]'), ok = m.el.querySelector('[data-ok]'), text = m.el.querySelector('[data-text]');
    let ready = [];
    text.oninput = () => { source = cells(text.value); show(); };
    m.el.querySelector('[data-file]').onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      try { source = await readSheet(f); text.value = ''; show(); } catch (err) { fail(err); }
    };
    if (source) show();
    function show() {
      const list = source?.length ? parse(source) : [];
      if (!list.length) { ready = []; ok.disabled = true; out.innerHTML = source?.length ? '<div class="notice">팀 이름과 금액이 든 줄을 찾지 못했습니다. 팀 이름 칸부터 복사했는지 확인해 주세요.</div>' : ''; return; }
      list.forEach(x => { x.team = match(x.name, r.items.filter(t => !t.off || t.saved)); });
      list.forEach(x => { x.twice = !!x.team && list.filter(z => z.team === x.team).length > 1; });
      ready = list.filter(x => x.team && !x.twice && !x.bad.length);
      const none = list.filter(x => !x.team), diff = list.filter(x => x.diff.length), mine = x => calc({ ...x, tax: x.tax || x.team?.tax || 'vat' });
      const why = x => !x.team ? '등록 안 된 팀' : x.twice ? '표에 같은 팀이 두 번' : x.bad.length ? `읽지 못한 칸: ${x.bad.join(', ')}` : '';
      out.innerHTML = `${none.length ? `<div class="notice" style="margin-bottom:10px"><div><b>직영설치팀에서 찾지 못한 이름 ${none.length}개</b><div>${none.map(x => esc(x.name)).join(', ')}</div>${r.can_add ? '<button type="button" class="btn sm" data-reg style="margin-top:8px">이 이름으로 직영설치팀 등록</button>' : '<div>거래처 관리에서 직영설치팀으로 등록한 뒤 다시 붙여 주세요.</div>'}</div></div>` : ''}
        ${diff.length ? `<div class="notice" style="margin-bottom:10px"><div><b>표의 계산과 다른 팀 ${diff.length}곳</b> (채우면 ERP 계산으로 들어갑니다)${diff.map(x => `<div>${esc(x.name)}: ${x.diff.map(d => `${d.k === 'total' ? '합계(세금 포함)' : d.l} 표 ${won(d.want)} / ERP ${won(d.mine)}`).join(', ')}</div>`).join('')}</div></div>` : ''}
        <div class="scroll-x" style="max-height:42vh;overflow:auto"><table class="t tight"><thead><tr><th>표의 이름</th><th>설치팀</th><th class="r">합계</th><th class="r">착불비</th><th class="r">수수료</th><th class="r">공급가액</th><th>세금</th><th class="r">실지급</th></tr></thead><tbody>
        ${list.map(x => { const c = mine(x); return `<tr><td>${esc(x.name)}</td><td>${why(x) ? `<span style="color:var(--orange)">${esc(why(x))}</span>` : esc(x.team.name)}</td><td class="r">${amount(c.gross)}</td><td class="r">${amount(x.cod)}</td><td class="r">${amount(x.fee)}</td><td class="r">${amount(c.supply)}</td><td>${TAX[x.tax || x.team?.tax || 'vat']}</td><td class="r"><b>${amount(c.pay)}</b></td></tr>`; }).join('')}</tbody>
        <tfoot><tr><td colspan="2">채울 팀 ${ready.length} / ${list.length}</td><td colspan="5"></td><td class="r">${won(ready.reduce((a, x) => a + mine(x).pay, 0))}</td></tr></tfoot></table></div>`;
      ok.disabled = !ready.length || locked();
      out.querySelector('[data-reg]')?.addEventListener('click', async e => {
        e.target.disabled = true;
        try {
          const a = await api('/crew/teams', { method: 'POST', body: { names: [...new Set(none.map(x => x.name))] } });
          state.lookups = null;
          r = await api('/crew/month', { query: { ym } }); draw(); show();
          if (a.skipped.length) out.insertAdjacentHTML('afterbegin', `<div class="notice" style="margin-bottom:10px"><div><b>거래처에 이미 있어 새로 만들지 않은 이름</b>${a.skipped.map(s => `<div>${esc(s.name)} → 거래처 "${esc(s.partner)}"</div>`).join('')}<div>같은 곳이면 거래처 관리에서 협력사 종류에 직영설치팀을 고른 뒤 다시 붙여 주세요.</div></div></div>`);
          toast(`직영설치팀 ${a.added}곳을 등록했습니다.`);
        } catch (err) { fail(err); show(); }
      });
    }
    ok.onclick = () => {
      for (const x of ready) {
        for (const k of INPUT) set(x.team.id, k, x[k]);
        if (x.tax) set(x.team.id, 'tax', x.tax);
      }
      m.close(); draw();
      toast(`${ready.length}팀을 채웠습니다. 확인하고 [저장]을 눌러 주세요.`);
    };
  }
}

/* ---------- 연도별 누계 ---------- */
async function yearly(box, actions, at, go) {
  const y = at.slice(0, 4), r = await api('/crew/year', { query: { year: y } });
  const teams = [...new Map(r.items.map(x => [x.id, x.name]))].map(([id, name]) => { const list = r.items.filter(x => x.id === id); return { id, name, list, ...Object.fromEntries(COLS.map(c => [c.k, sum(list, c.k)])) }; });
  const all = r.years, months = [...Array(12)].map((_, i) => i + 1), open = [...new Set(r.items.map(x => x.month))].filter(m => !r.confirmed.includes(m)).sort((a, b) => a - b);
  const label = k => head(COLS.find(c => c.k === k)), T = k => sum(r.items, k);
  const byMonth = (list, m, k) => sum(list.filter(x => x.month === m), k);
  if (r.items.length) {
    actions.innerHTML = `<button type="button" class="btn" data-xlsx>${icon.down}엑셀</button>`;
    actions.querySelector('[data-xlsx]').onclick = excel;
  }
  const yearsCard = all.length ? `<section class="card"><div class="card-h"><h2>연도별 합계</h2></div><div class="scroll-x"><table class="t crew"><thead><tr><th>연도</th><th class="r">팀</th><th class="r">정산한 달</th>${COLS.map(c => `<th class="r">${head(c)}</th>`).join('')}</tr></thead><tbody>${all.map(x => `<tr class="click" data-year="${x.year}" tabindex="0"><td><b>${x.year}년</b></td><td class="r">${x.teams}</td><td class="r">${x.months}</td>${COLS.map(c => `<td class="r">${amount(x[c.k])}</td>`).join('')}</tr>`).join('')}</tbody></table></div></section>` : '';
  box.innerHTML = r.items.length ? `<div class="kpis"><div class="kpi dark"><span class="l">${y}년 실지급 누계</span><span class="v">${won(T('pay'))}<small> 원</small></span><span class="sub">${teams.length}팀 · ${new Set(r.items.map(x => x.month)).size}개월${open.length ? ` · 확정 전 ${open.join('·')}월 포함` : ''}</span></div>
      <div class="kpi"><span class="l">공급가액 누계</span><span class="v">${won(T('supply'))}<small> 원</small></span><span class="sub">부가세 ${won(T('vat'))}${T('income') ? ` · 기타소득세 ${won(T('income'))}` : ''}</span></div>
      <div class="kpi"><span class="l">수수료 누계</span><span class="v">${won(T('fee'))}<small> 원</small></span></div><div class="kpi"><span class="l">착불비 누계</span><span class="v">${won(T('cod'))}<small> 원</small></span></div></div>
    <section class="card"><div class="card-h"><h2>${y}년 월별</h2><select class="inp sm" data-item aria-label="볼 항목" style="width:170px">${COLS.map(c => `<option value="${c.k}"${c.k === item ? ' selected' : ''}>${head(c)}</option>`).join('')}</select><span class="sub">팀을 누르면 그 팀의 달마다 모든 항목이 나옵니다</span></div><div class="scroll-x" data-months></div></section>
    <section class="card"><div class="card-h"><h2>${y}년 항목별 누계</h2></div><div class="scroll-x"><table class="t crew"><thead><tr><th>설치팀</th>${COLS.map(c => `<th class="r">${head(c)}</th>`).join('')}</tr></thead><tbody>${teams.map(t => `<tr class="click" data-team="${t.id}" tabindex="0"><td><b>${esc(t.name)}</b></td>${COLS.map(c => `<td class="r">${amount(t[c.k])}</td>`).join('')}</tr>`).join('')}</tbody>
      <tfoot><tr><td>합계 ${teams.length}팀</td>${COLS.map(c => `<td class="r">${amount(T(c.k))}</td>`).join('')}</tr></tfoot></table></div></section>${yearsCard}`
    : `<section class="card"><div class="empty">${y}년에 저장한 설치팀 정산이 없습니다.</div></section>${yearsCard}`;
  const press = (el, fn) => { el.onclick = fn; el.onkeydown = e => { if (e.key === 'Enter') fn(); }; };
  const bind = root => root.querySelectorAll('[data-team]').forEach(tr => press(tr, () => detail(teams.find(t => t.id === Number(tr.dataset.team)))));
  const drawMonths = () => {
    const b = box.querySelector('[data-months]');
    b.innerHTML = `<table class="t crew"><thead><tr><th>설치팀</th>${months.map(m => `<th class="r"><a href="#/crew/month/${y}-${String(m).padStart(2, '0')}">${m}월</a></th>`).join('')}<th class="r">${label(item)} 누계</th></tr></thead><tbody>${teams.map(t => `<tr class="click" data-team="${t.id}" tabindex="0"><td><b>${esc(t.name)}</b></td>${months.map(m => `<td class="r">${t.list.some(x => x.month === m) ? amount(byMonth(t.list, m, item)) : '<span class="sub">—</span>'}</td>`).join('')}<td class="r"><b>${amount(t[item])}</b></td></tr>`).join('')}</tbody>
      <tfoot><tr><td>합계</td>${months.map(m => `<td class="r">${amount(byMonth(r.items, m, item))}</td>`).join('')}<td class="r">${amount(T(item))}</td></tr></tfoot></table>`;
    bind(b);
  };
  bind(box);
  box.querySelectorAll('[data-year]').forEach(tr => press(tr, () => go('year', tr.dataset.year)));
  if (r.items.length) { drawMonths(); box.querySelector('[data-item]').onchange = e => { item = e.target.value; drawMonths(); }; }

  function detail(t) {
    modal(`${t.name} ${y}년`, `<div class="scroll-x"><table class="t crew"><thead><tr><th>달</th>${COLS.map(c => `<th class="r">${head(c)}</th>`).join('')}<th>메모</th></tr></thead><tbody>${t.list.map(x => `<tr><td><b>${x.month}월</b>${r.confirmed.includes(x.month) ? '' : ' <span class="sub">확정 전</span>'}</td>${COLS.map(c => `<td class="r">${amount(x[c.k])}</td>`).join('')}<td>${esc(x.memo || '')}</td></tr>`).join('')}</tbody>
      <tfoot><tr><td>누계</td>${COLS.map(c => `<td class="r">${amount(t[c.k])}</td>`).join('')}<td></td></tr></tfoot></table></div>`, { wide: true });
  }
  function excel() {
    const H = v => ({ v, s: 'head' }), C = v => ({ v, s: 'cell' }), N = v => ({ v: v || 0, s: 'num' }), title = v => [[{ v, s: 'title' }], []];
    const wide = n => [16, ...Array(n).fill(13)];
    download(makeStyledBook([
      { sheet: '항목별 누계', rows: [...title(`${y}년 설치팀 정산 누계`), ['설치팀', ...COLS.map(head)].map(H), ...teams.map(t => [C(t.name), ...COLS.map(c => N(t[c.k]))]), [H('합계'), ...COLS.map(c => N(T(c.k)))]], widths: wide(14), merges: ['A1:O1'], heights: { 1: 34 }, landscape: true },
      ...[...new Set(['pay', item])].map(k => ({ sheet: `월별 ${label(k).replace(/[\\/?*[\]:]/g, '')}`, rows: [...title(`${y}년 월별 ${label(k)}`), ['설치팀', ...months.map(m => `${m}월`), '누계'].map(H), ...teams.map(t => [C(t.name), ...months.map(m => N(byMonth(t.list, m, k))), N(t[k])]), [H('합계'), ...months.map(m => N(byMonth(r.items, m, k))), N(T(k))]], widths: wide(13), merges: ['A1:N1'], heights: { 1: 34 }, landscape: true })),
      { sheet: '연도별 합계', rows: [...title('설치팀 정산 연도별 합계'), ['연도', ...COLS.map(head)].map(H), ...all.map(x => [C(`${x.year}년`), ...COLS.map(c => N(x[c.k]))])], widths: wide(14), merges: ['A1:O1'], heights: { 1: 34 }, landscape: true },
    ]), `설치팀정산_${y}년_누계.xlsx`);
  }
}

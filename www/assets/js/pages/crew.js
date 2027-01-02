// 설치팀 정산 (12-30 사용자): 거래처 관리의 직영설치팀을 불러와 달마다 정산하고, 연도별 누계를 봄. 칸 순서는 사용자 엑셀 양식 그대로
import { api, bizNo, can, esc, fail, formData, icon, modal, nameOptions, options, phoneNo, showErrors, state, toast, today, won } from '../core.js';
import { COLS, INPUT, RESULT, TAX, calc, cells, feeOf, fromLines, match, money, parse, sum, whyNot } from '../crew-calc.js';
import { combo } from '../combo.js';
import { settleMonth } from '../settle-import.js';
import { STATE, contractBox, contractPill } from '../crew-contract.js';
import { comma, liveComma } from './quotes.js';
import { editPartner, newPartner } from './partners.js';
import { photoBox, photoCount } from '../photo-box.js';
import { tenure } from './staff.js';
import { download, makeStyledXlsx, makeStyledBook, readSheet } from '../xlsx.js';

const TABS = [['month', '월 정산'], ['year', '연도별 누계'], ['teams', '설치팀 정보']];
// 권한 (12-30 사용자: 현황과 등록을 나눔). 서버도 같은 권한으로 막음
const seesTeams = () => can('crew.view'), editsTeams = () => can('crew.view') && can('crew.edit'), usesAccounts = () => can('crew.account');
const tabsOf = () => TABS.filter(([k]) => k === 'teams' ? seesTeams() : can('crew.settle.view'));
const ymText = s => `${s.slice(0, 4)}년 ${Number(s.slice(5))}월`;
const head = c => c.k === 'total' ? '합계(세금 포함)' : c.l;
const accText = t => `${esc(t.bank)} ${esc(t.account)}${t.holder ? ` ${esc(t.holder)}` : ''}`;
const amount = v => v ? `<span${v < 0 ? ' style="color:var(--orange)"' : ''}>${won(v)}</span>` : '<span class="sub">0</span>';
const REGIONS = { metro: '수도권', local: '지방권', jeju: '제주권' };
const STRONG = ['gross', 'supply', 'total', 'pay'];
// 드물게 적는 칸은 좁게, 실지급은 화면이 좁아도 오른쪽에 늘 보이게
const FEW = ['missed', 'support', 'defect', 'extra', 'etc'], pin = k => k === 'pay' ? ' pin' : '';
const FORMULA = '합계 = 설치비 + 지급누락 + 비용지원 + 취급하자 + 추가비 · 공급가액 = 합계 − 수수료 − 기타 · 실지급 = 공급가액 + 세금 − 착불비. 빼야 할 금액은 앞에 - 를 붙여 적으세요.';
// 소속사·팀명 (12-30 사용자)
const NONE = '소속사 없음', coOf = t => t.company || NONE, belong = t => `<div class="sub">소속사 ${esc(t.company || '—')}</div><div class="sub">팀명 ${esc(t.team_name || '—')}</div>`;
const companies = list => [...new Set(list.map(coOf))].sort((a, b) => (a === NONE) - (b === NONE) || a.localeCompare(b, 'ko'));
const coSelect = (list, v) => list.some(c => c !== NONE) ? `<select class="inp sm" data-co aria-label="소속사로 보기" style="width:170px"><option value="">소속사 전체</option>${list.map(c => `<option${c === v ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select>` : '';
/** 소속사별 소계 표 (금액이 있는 팀만 셈) */
const coTable = list => `<table class="t crew"><thead><tr><th>소속사</th><th class="r">팀</th>${COLS.map(c => `<th class="r">${head(c)}</th>`).join('')}</tr></thead><tbody>${companies(list).map(c => { const l = list.filter(x => coOf(x) === c); return `<tr><td><b>${esc(c)}</b></td><td class="r">${teamsIn(l)}</td>${COLS.map(k => `<td class="r">${amount(sum(l, k.k))}</td>`).join('')}</tr>`; }).join('')}</tbody></table>`;
const teamsIn = l => new Set(l.filter(x => INPUT.some(k => x[k])).map(x => x.id)).size;
const coSheet = list => companies(list).map(c => { const l = list.filter(x => coOf(x) === c); return [{ v: c, s: 'cell' }, { v: teamsIn(l), s: 'num' }, ...COLS.map(k => ({ v: sum(l, k.k) || 0, s: 'num' }))]; });
// 상단 요약 여섯 칸과 순서 (12-30 사용자). 전체 매입 = 표의 합계(수수료 빼기 전). 다른 뜻이면 k 만 바꾸면 됨
const SUMMARY = [{ k: 'gross', l: '전체 매입' }, { k: 'cod', l: '착불비' }, { k: 'pay', l: '실지급액', main: 1 }, { k: 'fee', l: '수수료' }, { k: 'supply', l: '공급가액' }, { k: 'vat', l: '부가세' }];
/** v = 칸 → 금액, note = 칸 → 금액 아래 글. 식 설명은 넣지 않음 (12-31 사용자) */
const summary = (v, note) => `<div class="kpis crew-kpis" data-kpis>${SUMMARY.map(c => { const sub = note(c); return `<div class="kpi${c.main ? ' dark' : ''}"><span class="l">${c.l}</span><span class="v">${won(v(c.k))}<small> 원</small></span>${sub ? `<span class="sub">${sub}</span>` : ''}</div>`; }).join('')}</div>`;
// 계약 종료일이 지난 팀: 서버가 맨 아래로 내려 줌. 흐리게, 이름 아래 표시 (12-30 사용자)
const ENDED = '<div><span class="pill" data-ended>계약 종료</span></div>';
// 저장하지 않은 달은 다른 메뉴에 다녀와도 남김 (로그인한 사람마다)
let drafts = {}, draftsOf = null, item = 'pay', co = '';

export async function render(page, actions, [tab = 'month', at] = []) {
  if (draftsOf !== state.user?.id) { drafts = {}; draftsOf = state.user?.id; }
  const tabs = tabsOf();
  if (!tabs.some(([k]) => k === tab)) tab = tabs[0][0];
  const now = today(), base = settleMonth(), year = /^20\d\d$/.test(at || '') ? at : ''; // 1~10일은 전월 (2027-01-02 사용자)
  const ym = /^20\d\d-(0[1-9]|1[0-2])$/.test(at || '') ? at : !year || year === base.slice(0, 4) ? base : year === now.slice(0, 4) ? now.slice(0, 7) : `${year}-12`;
  const go = (t, v) => { const h = `#/crew/${t}/${v}`; if (location.hash === h) return render(page, actions, [t, v]).catch(fail); location.hash = h; };
  page.innerHTML = `<div class="filters"><div class="seg" role="group" aria-label="설치팀 정산 메뉴">${tabs.map(([k, l]) => `<button type="button" data-tab="${k}" aria-pressed="${tab === k}">${l}</button>`).join('')}</div>
    ${tab === 'month' ? `<input class="inp sm" type="month" data-ym value="${ym}" aria-label="정산월" style="width:160px">`
      : tab === 'teams' ? '' : `<div style="display:flex;gap:6px;align-items:center"><button type="button" class="btn sm" data-y="-1" aria-label="앞 해">◀</button><b>${ym.slice(0, 4)}년</b><button type="button" class="btn sm" data-y="1" aria-label="다음 해">▶</button></div>`}</div>
    <div data-body style="display:flex;flex-direction:column;gap:16px;min-width:0"></div>`;
  page.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => go(b.dataset.tab, b.dataset.tab === 'year' ? ym.slice(0, 4) : ym); });
  page.querySelector('[data-ym]')?.addEventListener('change', e => e.target.value && go('month', e.target.value));
  page.querySelectorAll('[data-y]').forEach(b => { b.onclick = () => go('year', Number(ym.slice(0, 4)) + Number(b.dataset.y)); });
  actions.innerHTML = '';
  await (tab === 'teams' ? teamList : tab === 'year' ? yearly : monthly)(page.querySelector('[data-body]'), actions, ym, go);
}

/** 지급 상태 (12-30 사용자). [상태, 지급일이 지났는지]. 실제 이체는 하지 않고 표시만 */
function payState(v, r) {
  const late = !!v.pay_on && v.pay_on < today();
  if (v.paid_on) return ['paid', false];
  if (!v.saved || v.pay <= 0) return ['none', false];
  if (!r.confirmed_at) return ['open', late];
  return [v.tax === 'income' && !v.payroll && r.by_payroll ? 'payroll' : 'ready', late];
}

/* ---------- 월 정산 ---------- */
async function monthly(box, actions, ym, go) {
  let r = await api('/crew/month', { query: { ym } });
  const draft = drafts[ym] ||= {}; // { 팀 id: { 칸: 값 } } 저장하지 않은 것만
  const byRate = can('contract.cost'); // 고객사 계약의 수수료율을 볼 수 있는 직원만
  const locked = () => !!r.confirmed_at, edits = can('crew.settle.edit'), confirms = can('crew.settle.confirm');
  const rowOf = t => { const v = { ...t, ...draft[t.id] }; return { ...v, ...(draft[t.id] ? calc(v) : {}) }; };
  let only = ''; // 지급일 하나만 보기 ('-' = 지급일 없음)
  const shown = t => (!only || (rowOf(t).pay_on || '-') === only) && (!co || coOf(t) === co);
  const rows = () => r.items.filter(shown).map(rowOf);
  /** 다시 읽음. 팀의 지급 방식·지급일 조건을 고쳤으면 이 달에도 채움 (저장은 따로) */
  const reload = async msg => {
    const old = r;
    r = await api('/crew/month', { query: { ym } });
    if (!locked()) r.items.forEach(t => {
      const o = old.items.find(x => x.id === t.id);
      if (!o) return;
      if (t.pay_type && t.pay_type !== o.pay_type) set(t.id, 'tax', t.pay_type);
      if (t.due && t.due !== o.due) set(t.id, 'pay_on', t.due);
    });
    draw(); if (msg) toast(msg);
  };
  const setup = t => editTeam(t, r, () => reload('저장했습니다.'));
  const set = (id, k, v) => {
    const t = r.items.find(x => x.id === id), d = { ...draft[id], [k]: v };
    if (k === 'prepaid' || k === 'fee') d.lines = ['prepaid', 'fee'].every(x => !(x in d) || d[x] === t[x]) ? t.lines : null; // 손으로 고치면 권역별 내역과 맞지 않으므로 직접 입력으로
    if ([...INPUT, 'tax', 'memo', 'pay_on'].every(x => !(x in d) || (d[x] ?? '') === (t[x] ?? '')) && (!('lines' in d) || JSON.stringify(d.lines ?? null) === JSON.stringify(t.lines ?? null))) delete draft[id]; else draft[id] = d;
  };
  const setLines = (id, lines) => { const f = fromLines(lines); set(id, 'prepaid', f.prepaid); set(id, 'fee', f.fee); set(id, 'lines', lines); };
  draw();

  function draw() {
    if (locked()) for (const k of Object.keys(draft)) delete draft[k];
    actions.innerHTML = `${r.items.length ? `<button type="button" class="btn" data-xlsx>${icon.down}엑셀</button>` : ''}${locked() ? confirms ? '<button type="button" class="btn" data-release>확정 풀기</button>' : ''
      : `${edits ? '<button type="button" class="btn" data-paste>엑셀 표 붙여넣기</button>' : ''}${r.items.length ? `${confirms ? '<button type="button" class="btn" data-confirm>확정</button>' : ''}${edits ? '<button type="button" class="btn primary" data-save>저장</button>' : ''}` : ''}`}`;
    actions.querySelector('[data-paste]')?.addEventListener('click', () => paste());
    actions.querySelector('[data-save]')?.addEventListener('click', save);
    actions.querySelector('[data-xlsx]')?.addEventListener('click', excel);
    actions.querySelector('[data-confirm]')?.addEventListener('click', () => mark('confirm', `${ymText(ym)} 설치팀 정산을 확정할까요?\n확정하면 풀기 전에는 고칠 수 없습니다.${r.items.some(t => t.saved && t.tax === 'income') ? '\n임시직 팀은 급여 관리의 지급일로 넘어갑니다.' : ''}`, '확정했습니다.'));
    actions.querySelector('[data-release]')?.addEventListener('click', () => mark('release', `${ymText(ym)} 확정을 풀까요?${r.items.some(t => t.got && !t.paid_on) ? '\n이체 엑셀을 이미 받은 팀이 있습니다. 은행에 올린 파일이 있으면 두 번 이체되지 않게 확인해 주세요.' : ''}`, '확정을 풀었습니다.'));
    if (!r.items.length) {
      box.innerHTML = `<section class="card"><div class="empty">직영설치팀으로 등록한 거래처가 없습니다.<br>거래처 관리에서 협력사 종류를 "직영설치팀"으로 고르면 여기에 나옵니다.<br><br>${r.can_add ? '<button type="button" class="btn primary" data-new>설치팀 등록</button> ' : ''}${edits ? '<button type="button" class="btn" data-paste2>엑셀 표로 한 번에 등록</button>' : ''}</div></section>`;
      box.querySelector('[data-new]')?.addEventListener('click', addTeam);
      box.querySelector('[data-paste2]')?.addEventListener('click', () => paste());
      return;
    }
    const dis = locked() || !edits ? 'disabled' : '', days = [...new Set(r.items.map(t => rowOf(t).pay_on || '-'))].sort();
    if (!days.includes(only)) only = '';
    if (!companies(r.items).includes(co)) co = '';
    const list = r.items.filter(shown);
    box.innerHTML = `<div data-kpis></div>
      <section class="card"><div class="card-h"><h2>${ymText(ym)} 설치팀 정산</h2>${coSelect(companies(r.items), co)}${days.some(d => d !== '-') ? `<select class="inp sm" data-only aria-label="지급일로 보기" style="width:190px"><option value="">지급일 전체</option>${days.map(d => `<option value="${d}"${d === only ? ' selected' : ''}>${d === '-' ? '지급일 없음' : d} (${r.items.filter(t => (rowOf(t).pay_on || '-') === d).length}팀)</option>`).join('')}</select>` : ''}${locked() ? `<span class="pill green">확정</span><span class="sub">${esc(r.confirmed_at.slice(0, 16))}${r.confirmed_by ? ` · ${esc(r.confirmed_by)}` : ''}</span>` : '<span class="sub" data-dirty></span>'}${r.can_add && !locked() ? `<button type="button" class="btn sm primary" data-new style="margin-left:auto">${icon.plus}설치팀 등록</button>` : ''}${byRate && edits && !locked() ? `<button type="button" class="btn sm" data-orders${r.can_add ? '' : ' style="margin-left:auto"'}>정산 검증에서 설치비 가져오기</button>` : ''}</div>
      <div class="card-b" data-paybar style="display:flex;flex-flow:row wrap;align-items:center;gap:8px 20px;padding:12px 24px"></div>
      <div class="scroll-x"><table class="t crew"><thead><tr><th>설치팀</th>${COLS.map(c => `<th class="r${pin(c.k)}">${head(c)}</th>`).join('')}<th>지급일</th><th>지급 방식</th><th>지급 상태</th><th>계좌</th><th>계약일</th><th>메모</th></tr></thead>
      <tbody>${list.map((t, y) => { const v = rowOf(t); return `<tr data-id="${t.id}"${t.ended ? ' class="ended"' : ''}><td><b>${esc(t.name)}</b>${t.ended ? ENDED : ''}${belong(t)}${!editsTeams() || (t.company && t.team_name) ? '' : '<button type="button" class="btn link sm" data-team style="height:22px;padding:0;font-size:12px">소속사·팀명 넣기</button>'}${t.off ? `<div class="sub" style="color:var(--orange)">${esc(t.off)}</div>` : ''}<div class="sub" data-hand></div><div class="sub" data-lines-at></div></td>${COLS.map(c => c.in
        ? `<td><input class="inp sm num${FEW.includes(c.k) ? ' few' : ''}" data-k="${c.k}" data-y="${y}" value="${v[c.k] ? comma(v[c.k]) : ''}" inputmode="text" ${dis} aria-label="${esc(t.name)} ${c.l}"></td>`
        : `<td class="r${pin(c.k)}" data-o="${c.k}"></td>`).join('')}
        <td><input class="inp sm" type="date" data-k="pay_on" value="${esc(v.pay_on || '')}" ${dis} aria-label="${esc(t.name)} 지급일" style="width:140px"></td><td><select class="inp sm" data-k="tax" ${dis} aria-label="${esc(t.name)} 지급 방식" style="width:172px">${Object.entries(TAX).map(([k, l]) => `<option value="${k}"${v.tax === k ? ' selected' : ''}>${l}</option>`).join('')}</select></td><td data-paid style="white-space:nowrap"></td><td>${editsTeams() ? `<button type="button" class="btn ${t.account ? 'link ' : ''}sm" data-team title="계좌·계약일 넣기와 고치기">${t.account ? accText(t) : usesAccounts() ? '계좌 넣기' : '계좌 없음'}</button>` : t.account ? accText(t) : '<span class="sub">—</span>'}</td><td>${esc(t.contract_on || '—')}</td>
        <td><input class="inp sm" data-k="memo" data-y="${y}" value="${esc(v.memo || '')}" maxlength="300" ${dis} aria-label="${esc(t.name)} 메모" style="width:160px"></td></tr>`; }).join('')}</tbody>
      <tfoot><tr><td>합계 ${list.length}팀</td>${COLS.map(c => `<td class="r${pin(c.k)}" data-s="${c.k}"></td>`).join('')}<td></td><td></td><td></td><td></td><td></td><td></td></tr></tfoot></table></div>
      <div class="card-b"><span class="sub">${FORMULA}</span></div></section>${r.items.some(t => t.company) ? '<section class="card"><div class="card-h"><h2>소속사별 소계</h2></div><div class="scroll-x" data-cos></div></section>' : ''}`;
    box.querySelector('[data-new]')?.addEventListener('click', addTeam);
    box.querySelector('[data-orders]')?.addEventListener('click', e => fromOrders(e.currentTarget));
    const tb = box.querySelector('tbody'), idOf = el => Number(el.closest('tr').dataset.id);
    tb.addEventListener('input', e => {
      const k = e.target.dataset.k;
      if (!k || k === 'tax' || k === 'pay_on') return;
      if (k === 'memo') set(idOf(e.target), k, e.target.value.trim() || null);
      else { liveComma(e.target); set(idOf(e.target), k, money(e.target.value) ?? NaN); }
      refresh(idOf(e.target));
    });
    box.querySelector('[data-co]')?.addEventListener('change', e => { co = e.target.value; draw(); });
    box.querySelector('[data-only]')?.addEventListener('change', e => { only = e.target.value; draw(); });
    tb.addEventListener('change', e => { const k = e.target.dataset.k; if (k === 'tax' || k === 'pay_on') { set(idOf(e.target), k, e.target.value || null); refresh(idOf(e.target)); } });
    tb.addEventListener('focusout', e => { const k = e.target.dataset.k; if (INPUT.includes(k)) e.target.classList.toggle('bad', money(e.target.value) === null); });
    tb.addEventListener('click', e => { if (e.target.closest('[data-lines]')) lineBox(r.items.find(t => t.id === idOf(e.target))); });
    tb.querySelectorAll('[data-team]').forEach(b => { b.onclick = () => setup(r.items.find(t => t.id === idOf(b))); });
    // Enter 는 아래 팀의 같은 칸으로. 엑셀에서 여러 칸을 복사해 칸에 붙이면 표 붙여넣기 창으로
    tb.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.isComposing || !e.target.dataset.y) return;
      e.preventDefault();
      tb.querySelector(`[data-k="${e.target.dataset.k}"][data-y="${Number(e.target.dataset.y) + 1}"]`)?.focus();
    });
    tb.addEventListener('paste', e => { const t = e.clipboardData?.getData('text') || ''; if (/\t|\n\S/.test(t.trimEnd())) { e.preventDefault(); paste(t); } });
    list.forEach(t => refresh(t.id, false));
    totals();
    box.querySelectorAll('[data-pay-one]').forEach(b => { b.onclick = () => payDone([rowOf(r.items.find(t => t.id === idOf(b)))]); });
    box.querySelectorAll('[data-pay-undo]').forEach(b => { b.onclick = () => payUndo(rowOf(r.items.find(t => t.id === idOf(b)))); });
    const picks = [...box.querySelectorAll('[data-pay-pick]')], all = box.querySelector('[data-pay-all]'), many = box.querySelector('[data-pay-many]'), send = box.querySelector('[data-send]');
    const picked = () => picks.filter(c => c.checked).map(c => rowOf(r.items.find(t => t.id === idOf(c))));
    const sync = () => { const n = picks.filter(c => c.checked).length; if (send) send.disabled = !n; many.disabled = !n; many.textContent = n ? `고른 ${n}팀 지급 완료` : '고른 팀 지급 완료'; all.checked = n === picks.length; all.indeterminate = n > 0 && n < picks.length; };
    if (many) {
      picks.forEach(c => { c.onchange = sync; });
      all.onchange = () => { picks.forEach(c => { c.checked = all.checked; }); sync(); };
      many.onclick = () => payDone(picked());
      if (send) send.onclick = () => transferFile(picked());
      sync();
    }
  }

  /** 기업은행 대량이체 엑셀 (12-30 사용자): 확정 → 엑셀 → 은행에서 이체 → 지급 완료. 넣을 팀과 합계를 보여 준 뒤 받음 */
  async function transferFile(list) {
    if (location.protocol === 'http:' && location.hostname !== 'localhost') { toast('계좌번호가 들어가므로 https 주소로 접속해야 받을 수 있습니다.', true); return; }
    let again = 0, bank = 'name', yours = 'BP프렌즈', x;
    const ask = (more = {}) => api('/crew/transfer', { method: 'POST', body: { ym, ids: list.map(v => v.id), again, ...more } });
    try { x = await ask(); } catch (e) { fail(e); return; }
    const m = modal(`${ymText(ym)} 기업은행 대량이체 엑셀`, '<div data-t style="display:grid;gap:14px"></div>', { wide: true, footer: '<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok></button>' });
    const el = m.el.querySelector('[data-t]'), ok = m.el.querySelector('[data-ok]');
    const show = () => {
      const old = x.items.filter(v => v.got).length;
      el.innerHTML = `${old ? `<div class="notice">${icon.shield}<div><b>이체 엑셀을 이미 받은 팀 ${old}곳</b>이 들어 있습니다. 두 번 이체되지 않는지 확인해 주세요.</div></div>` : ''}
        ${x.skip.length ? `<div class="notice">${icon.shield}<div><b>엑셀에서 빠지는 팀 ${x.skip.length}곳</b>${x.skip.map(v => `<div>${esc(v.name)}: ${esc(v.why)}</div>`).join('')}</div></div>` : ''}
        ${again || x.skip.some(v => v.again) ? `<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" data-again${again ? ' checked' : ''}> 이미 받은 팀도 다시 넣기</label>` : ''}
        ${x.items.length ? `<div class="scroll-x" style="max-height:38vh;overflow:auto"><table class="t tight crew-h"><thead><tr><th>설치팀</th><th>입금은행</th><th>계좌 (뒤 4자리)</th><th>예금주</th><th class="r">이체금액</th><th>내 통장</th></tr></thead><tbody>${x.items.map(v => `<tr><td><b>${esc(v.name)}</b>${v.got ? `<div class="sub" style="color:var(--orange)">${esc(v.got)} 받음</div>` : ''}</td><td>${esc(v.bank)}</td><td>${esc(v.account)}${v.same?.length ? `<div class="sub" style="color:var(--orange)">같은 계좌: ${esc(v.same.join(', '))}</div>` : ''}</td><td>${esc(v.holder || '—')}${v.differs ? '<div class="sub" style="color:var(--orange)">팀 이름과 다름</div>' : ''}</td><td class="r"><b>${won(v.amount)}</b></td><td>${esc(v.mine)}</td></tr>`).join('')}</tbody><tfoot><tr><td colspan="4">합계 ${x.items.length}팀</td><td class="r">${won(x.sum)}</td><td></td></tr></tfoot></table></div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px"><label class="field">받는 분 통장에 찍힐 이름 (${x.print_max}자까지)<input class="inp" name="yours" maxlength="${x.print_max}" value="${esc(yours)}"></label><label class="field">입금은행 칸<select class="inp" data-bank>${options([{ id: 'name', name: '은행 이름 (국민은행)' }, { id: 'code', name: '은행 코드 (004)' }], bank)}</select></label></div>
        <span class="sub">은행에서 이체한 뒤 [지급 완료]를 눌러 주세요. 양식에는 예금주 칸이 없으니 은행 화면에서 예금주를 확인해 주세요. 엑셀에는 계좌번호 전체가 들어 있으니 은행에 올린 뒤 지워 주세요.</span>` : '<div class="empty">엑셀에 넣을 팀이 없습니다.</div>'}`;
      ok.disabled = !x.items.length;
      ok.textContent = x.items.length ? `${x.items.length}팀 ${won(x.sum)}원 내려받기` : '내려받기';
      el.querySelector('[data-again]')?.addEventListener('change', async e => { again = e.target.checked ? 1 : 0; try { x = await ask(); show(); } catch (err) { fail(err); } });
      el.querySelector('[data-bank]')?.addEventListener('change', e => { bank = e.target.value; });
      el.querySelector('[name=yours]')?.addEventListener('input', e => { yours = e.target.value; });
    };
    ok.onclick = async () => {
      ok.disabled = true;
      try {
        const f = await ask({ make: 1, count: x.items.length, sum: x.sum, bank, yours });
        download(new Blob([Uint8Array.from(atob(f.file), c => c.charCodeAt(0))], { type: 'application/vnd.ms-excel' }), `설치팀_대량이체_${ym}_${today()}.xls`);
      } catch (e) { ok.disabled = false; showErrors(m.el, e); return; }
      m.close(); await reload(`${x.items.length}팀, ${won(x.sum)}원 엑셀을 받았습니다. 은행에서 이체한 뒤 지급 완료를 눌러 주세요.`).catch(fail);
    };
    show();
  }

  /** 지급 완료 창: 팀마다 실제 지급한 날(기본은 지급일, 아직 안 왔으면 오늘). 임시직은 급여 관리에 적은 날 그대로 */
  function payDone(list) {
    const now = today(), day = v => v.payroll_day || (v.pay_on && v.pay_on <= now ? v.pay_on : now);
    const m = modal(`${ymText(ym)} 지급 완료`, `<p class="sub" style="margin:0 0 10px">이미 지급한 팀을 지급 완료로 표시합니다. ERP가 이체하지는 않습니다.</p>
      ${list.length > 1 ? `<label class="field" style="max-width:220px;margin-bottom:12px">모두 같은 날로<input class="inp" type="date" data-same max="${now}"></label>` : ''}
      <div class="scroll-x" style="max-height:46vh;overflow:auto"><table class="t tight crew-h"><thead><tr><th>설치팀</th><th>지급일</th><th>실제 지급한 날</th><th class="r">실지급</th></tr></thead><tbody>${list.map(v => `<tr><td><b>${esc(v.name)}</b></td><td>${esc(v.pay_on || '—')}</td><td><input class="inp sm" type="date" data-day="${v.id}" max="${now}" value="${esc(day(v))}"${v.payroll_day ? ' disabled title="급여 관리에 적은 실제 지급일"' : ''} aria-label="${esc(v.name)} 실제 지급한 날" style="width:150px">${v.payroll_day ? '<div class="sub">급여 관리에 적은 날</div>' : ''}</td><td class="r"><b>${won(v.pay)}</b></td></tr>`).join('')}</tbody>
      <tfoot><tr><td colspan="3">합계 ${list.length}팀</td><td class="r">${won(sum(list, 'pay'))}</td></tr></tfoot></table></div>`,
    { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>지급 완료</button>' });
    const ok = m.el.querySelector('[data-ok]'), days = [...m.el.querySelectorAll('[data-day]')];
    m.el.querySelector('[data-same]')?.addEventListener('change', e => { if (e.target.value) days.forEach(d => { if (!d.disabled) d.value = e.target.value; }); });
    ok.onclick = async () => {
      if (days.some(d => !d.value || (!d.disabled && d.value > now))) { toast('실제 지급한 날을 오늘까지의 날짜로 넣어 주세요.', true); return; }
      ok.disabled = true;
      try { await api('/crew/paid', { method: 'POST', body: { ym, items: list.map(v => ({ id: v.id, pay: v.pay, paid_on: days.find(d => d.dataset.day === String(v.id)).value })) } }); } catch (e) { ok.disabled = false; fail(e); return; }
      m.close(); await reload(`${list.length}팀을 지급 완료로 처리했습니다.`).catch(fail);
    };
  }
  async function payUndo(v) {
    if (!confirm(`${v.name}의 지급 완료(${v.paid_on})를 취소할까요?`)) return;
    try { await api('/crew/unpaid', { method: 'POST', body: { ym, id: v.id } }); await reload('지급 완료를 취소했습니다.'); } catch (e) { fail(e); }
  }

  function refresh(id, all = true) {
    const v = rowOf(r.items.find(t => t.id === id)), tr = box.querySelector(`tr[data-id="${id}"]`);
    tr.querySelectorAll('[data-o]').forEach(td => { const k = td.dataset.o, x = amount(v[k]); td.innerHTML = STRONG.includes(k) ? `<b>${x}</b>` : x; });
    // 임시직은 급여 관리에서 지급 (12-30 사용자)
    tr.querySelector('[data-hand]').innerHTML = v.tax !== 'income' ? '' : v.payroll ? `<a href="#/payroll/run/${v.payroll}">급여 관리에서 확정함</a>` : locked() && v.saved && v.pay_on ? `<a href="#/payroll/run/${v.pay_on}">급여 관리로 넘김</a>` : '급여 관리에서 지급';
    tr.querySelector('[data-lines-at]').innerHTML = byRate && (v.lines || (edits && !locked())) ? `<button type="button" class="btn link sm" data-lines style="height:22px;padding:0;font-size:12px">${v.lines ? `고객사별 수수료 ${v.lines.length}줄` : '고객사별 수수료 계산'}</button>` : '';
    const [st, late] = payState(v, r), over = late ? '<span class="pill orange">지급일 지남</span> ' : '';
    tr.querySelector('[data-paid]').innerHTML = {
      none: '<span class="sub">—</span>', open: `${over}<span class="sub">확정 전</span>`,
      paid: `<span class="pill green" title="${esc(`${(v.paid_at || '').slice(0, 16)} ${v.paid_by || ''} 처리`)}">지급 완료 ${esc(v.paid_on)}</span>${confirms ? ' <button type="button" class="btn link sm" data-pay-undo>취소</button>' : ''}`,
      payroll: `${over}<a href="#/payroll/run/${esc(v.pay_on || '')}">급여 관리에서 먼저 확정</a>`,
      ready: !confirms ? `${over}<span class="sub">미지급</span>` : `<label style="display:inline-flex;gap:8px;align-items:center"><input type="checkbox" data-pay-pick aria-label="${esc(v.name)} 고르기" style="width:18px;height:18px;accent-color:var(--navy)">${over}</label><button type="button" class="btn sm" data-pay-one>지급 완료</button>${v.got ? `<div class="sub" title="${esc(v.got)}">이체 엑셀 받음 ${esc(v.got.slice(5, 16))}</div>` : ''}`,
    }[st];
    if (all) totals();
  }
  /** 표 위: 지급 완료와 남은 금액. 고른 소속사·지급일만 셈 */
  function payBar() {
    const el = box.querySelector('[data-paybar]'), list = rows().map(v => ({ v, st: payState(v, r) })), pick = f => list.filter(f).map(x => x.v);
    const done = pick(x => x.st[0] === 'paid'), left = pick(x => !['paid', 'none'].includes(x.st[0])), late = pick(x => x.st[1]), ready = pick(x => x.st[0] === 'ready');
    el.hidden = !done.length && !left.length;
    el.innerHTML = `<span>지급 완료 <b style="color:var(--green)">${won(sum(done, 'pay'))}원</b> <span class="sub">${done.length}팀</span></span><span>남은 금액 <b>${won(sum(left, 'pay'))}원</b> <span class="sub">${left.length}팀</span></span>${late.length ? `<span class="pill orange">지급일 지남 ${late.length}팀 ${won(sum(late, 'pay'))}원</span>` : ''}${ready.length && confirms ? `<span style="margin-left:auto;display:flex;gap:12px;align-items:center"><label style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-pay-all style="width:18px;height:18px;accent-color:var(--navy)">모두 고르기</label>${usesAccounts() ? `<button type="button" class="btn sm" data-send disabled title="이체할 팀을 골라 주세요">${icon.down}대량이체 엑셀 (기업은행)</button>` : ''}<button type="button" class="btn sm" data-pay-many disabled>고른 팀 지급 완료</button></span>` : locked() ? '' : '<span class="sub">확정하면 이체 엑셀을 받고 지급 완료를 처리할 수 있습니다</span>'}`;
  }
  function totals() {
    payBar();
    const list = rows(), n = Object.keys(draft).length, t = Object.fromEntries(COLS.map(c => [c.k, sum(list, c.k)]));
    box.querySelectorAll('[data-s]').forEach(td => { td.innerHTML = amount(t[td.dataset.s]); });
    box.querySelector('[data-kpis]').outerHTML = summary(k => t[k], c => !c.main ? '' : `${list.filter(x => INPUT.some(k => x[k])).length}팀${list.some(x => x.tax === 'income' && x.pay) ? ` · 급여 관리에서 지급 ${won(sum(list.filter(x => x.tax === 'income'), 'pay'))}원 포함` : ''}`);
    const cos = box.querySelector('[data-cos]');
    if (cos) cos.innerHTML = coTable(list);
    const d = box.querySelector('[data-dirty]');
    if (d) d.innerHTML = n ? `<b style="color:var(--orange)">저장하지 않은 팀 ${n}곳</b>` : '';
    const s = actions.querySelector('[data-save]'), c = actions.querySelector('[data-confirm]');
    if (s) s.disabled = !n;
    if (c) { c.disabled = !!n || !r.items.some(x => x.saved); c.title = n ? '저장한 뒤 확정할 수 있습니다' : ''; }
  }

  async function save(e) {
    const list = r.items.filter(t => draft[t.id]).map(rowOf), wrong = list.find(v => INPUT.some(k => Number.isNaN(v[k])));
    if (wrong) { toast(`${wrong.name}의 금액에 숫자가 아닌 글자가 있습니다.`, true); return; }
    e.target.disabled = true;
    try {
      await api('/crew/month', { method: 'PUT', body: { ym, rows: list.map(v => ({ partner_id: v.id, tax: v.tax, pay_on: v.pay_on, memo: v.memo, lines: v.lines ?? null, ...Object.fromEntries(INPUT.map(k => [k, v[k]])) })) } });
      for (const k of Object.keys(draft)) delete draft[k];
      await reload('저장했습니다.');
    } catch (err) { fail(err); totals(); }
  }
  /** 고객사·권역마다 설치금액을 적으면 그 고객사 계약의 수수료율로 계산 (12-31 사용자). 직접 입력도 그대로 쓸 수 있음 */
  async function lineBox(t) {
    let fees; try { fees = (await api('/crew/fees', { query: { ym } })).rates; } catch (e) { fail(e); return; }
    const v = rowOf(t), ro = locked() || !edits, saved = v.lines || [];
    const at = l => fees.find(f => f.id === l.contract_id), rateOf = l => ro ? l.rate : at(l)?.rates[l.region] ?? null;
    const changed = !ro && saved.some(l => rateOf(l) !== l.rate);
    let list = saved.map(l => ({ ...l }));
    if (!list.length) list = [{ contract_id: fees[0]?.id, region: 'metro', amount: 0 }];
    const m = modal(`${t.name} · ${ymText(ym)} 고객사별 수수료`, '<div data-out></div>', { wide: true, footer: ro ? '<button type="button" class="btn" data-close>닫기</button>' : `${v.lines ? '<button type="button" class="btn" data-free style="margin-right:auto">직접 입력으로 바꾸기</button>' : ''}<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>적용</button>` });
    const out = m.el.querySelector('[data-out]'), full = l => ({ contract_id: l.contract_id, customer: at(l)?.customer ?? l.customer, region: l.region, amount: l.amount, rate: rateOf(l), fee: rateOf(l) == null ? 0 : feeOf(l.amount || 0, rateOf(l)) });
    const nums = () => {
      const all = list.map(full), f = fromLines(all);
      all.forEach((x, i) => { const tr = out.querySelector(`[data-i="${i}"]`); tr.querySelector('[data-r]').innerHTML = x.rate == null ? `<a href="#/contracts/${x.contract_id}" style="color:var(--orange)">수수료율 없음</a>` : `${x.rate}%${changed && saved[i] && saved[i].contract_id === x.contract_id && saved[i].region === x.region && saved[i].rate !== x.rate ? `<div class="sub">저장할 때 ${saved[i].rate}%</div>` : ''}`; tr.querySelector('[data-f]').innerHTML = x.rate == null ? '—' : amount(x.fee); tr.querySelector('[data-p]').innerHTML = x.rate == null ? '—' : `<b>${amount(x.amount - x.fee)}</b>`; });
      out.querySelector('[data-sum]').innerHTML = `<td colspan="2">합계</td><td class="r">${amount(f.prepaid)}</td><td></td><td class="r">${amount(f.fee)}</td><td class="r"><b>${amount(f.prepaid - f.fee)}</b></td>${ro ? '' : '<td></td>'}`;
    };
    const show = () => {
      out.innerHTML = !fees.length && !saved.length ? '<div class="empty">이 달에 쓰는 계약 가운데 설치비의 계약 구조에 "설치팀"이 있는 고객사가 없습니다.</div>' : `${changed ? '<div class="notice" style="margin-bottom:10px">저장한 뒤 계약의 수수료율이 바뀌었습니다. [적용]을 누르면 지금 수수료율로 다시 계산하고, [취소]하면 저장한 금액 그대로 둡니다.</div>' : ''}
        <div class="scroll-x"><table class="t tight"><thead><tr><th>고객사</th><th>권역</th><th class="r">설치금액</th><th class="r">수수료율</th><th class="r">수수료</th><th class="r">지급액</th>${ro ? '' : '<th></th>'}</tr></thead><tbody>${list.map((l, i) => `<tr data-i="${i}"><td>${ro ? esc(l.customer) : `<select class="inp sm" data-c style="min-width:120px" aria-label="${i + 1}번째 줄 고객사">${at(l) ? '' : `<option value="">${esc(l.customer || '고르세요')}</option>`}${fees.map(f => `<option value="${f.id}"${f.id === l.contract_id ? ' selected' : ''}>${esc(f.customer)}${fees.filter(x => x.customer === f.customer).length > 1 ? ` (${f.start}부터)` : ''}</option>`).join('')}</select>`}</td>
        <td>${ro ? REGIONS[l.region] : `<select class="inp sm" data-g style="min-width:92px" aria-label="${i + 1}번째 줄 권역">${Object.entries(REGIONS).map(([k, x]) => `<option value="${k}"${k === l.region ? ' selected' : ''}>${x}</option>`).join('')}</select>`}</td><td class="r">${ro ? amount(l.amount) : `<input class="inp sm num" data-a value="${l.amount ? comma(l.amount) : ''}" aria-label="${i + 1}번째 줄 설치금액" style="width:130px">`}</td><td class="r" data-r></td><td class="r" data-f></td><td class="r" data-p></td>${ro ? '' : `<td><button type="button" class="btn sm" data-x aria-label="${i + 1}번째 줄 삭제">×</button></td>`}</tr>`).join('')}</tbody><tfoot><tr data-sum></tr></tfoot></table></div>
        ${ro ? '' : '<div style="margin-top:10px"><button type="button" class="btn sm" data-add>+ 줄 추가</button></div>'}<p class="sub">지급액 = 설치금액 − 설치금액 × 수수료율. 수수료율은 고객사 계약의 설치비 표에서 정합니다.</p>`;
      if (!out.querySelector('table')) { m.el.querySelector('[data-ok]')?.remove(); return; }
      out.querySelectorAll('[data-i]').forEach(tr => {
        const l = list[tr.dataset.i];
        tr.querySelector('[data-c]')?.addEventListener('change', e => { l.contract_id = Number(e.target.value) || 0; nums(); });
        tr.querySelector('[data-g]')?.addEventListener('change', e => { l.region = e.target.value; nums(); });
        tr.querySelector('[data-a]')?.addEventListener('input', e => { liveComma(e.target); const x = money(e.target.value); e.target.classList.toggle('bad', x === null); l.amount = x ?? NaN; nums(); });
        tr.querySelector('[data-x]')?.addEventListener('click', () => { list.splice(tr.dataset.i, 1); show(); });
      });
      out.querySelector('[data-add]')?.addEventListener('click', () => { list.push({ contract_id: list.at(-1)?.contract_id ?? fees[0]?.id, region: 'metro', amount: 0 }); show(); });
      nums();
    };
    show();
    m.el.querySelector('[data-free]')?.addEventListener('click', () => { set(t.id, 'lines', null); m.close(); refresh(t.id); toast('금액은 그대로 두고 직접 입력으로 바꿨습니다. [저장]을 눌러 주세요.'); });
    m.el.querySelector('[data-ok]')?.addEventListener('click', () => {
      const all = list.map(full).filter(l => l.amount !== 0);
      if (all.some(l => Number.isNaN(l.amount))) { toast('설치금액에 숫자가 아닌 글자가 있습니다.', true); return; }
      const none = all.find(l => l.rate == null);
      if (none) { toast(`${none.customer || '고객사'} ${REGIONS[none.region]} 수수료율이 없습니다. 계약에서 먼저 정해 주세요.`, true); return; }
      if (!all.length) { toast('설치금액을 적어 주세요.', true); return; }
      setLines(t.id, all); m.close(); draw(); toast('채웠습니다. 확인하고 [저장]을 눌러 주세요.');
    });
  }

  /** 정산 검증의 설치 주문에서 팀마다 고객사·권역별 설치금액을 가져와 화면에만 채움 (저장은 따로) */
  async function fromOrders(btn) {
    btn.disabled = true;
    let a; try { a = await api('/crew/fees', { query: { ym, orders: 1 } }); } catch (e) { fail(e); return; } finally { btn.disabled = false; }
    const rate = l => a.rates.find(f => f.id === l.contract_id)?.rates[l.region] ?? null;
    const list = a.teams.map(x => {
      const team = r.items.find(t => t.id === x.id), lines = x.lines.filter(l => l.amount).map(l => ({ ...l, rate: rate(l), fee: rate(l) == null ? 0 : feeOf(l.amount, rate(l)) })), none = lines.filter(l => l.rate == null);
      return { ...x, team, lines, none, ...fromLines(lines), ok: !!team && lines.length > 0 && !none.length };
    });
    list.forEach(x => { if (x.ok && list.filter(y => y.team === x.team).length > 1) { x.ok = false; x.twice = true; } });
    const tier = Object.entries(a.no_tier), notes = [a.open && `아직 확정하지 않은 설치비 정산이 ${a.open}건 있어 금액이 바뀔 수 있습니다.`, a.no_team && `설치팀(시공기사) 이름이 없는 주문 ${won(a.no_team)}건은 뺐습니다. 이름이 있는 원자료를 정산 검증에 다시 올리면 읽습니다.`, tier.length && `계약 구조에 설치팀이 없는 고객사: ${tier.map(([k, n]) => `${k} ${won(n)}건`).join(', ')}`].filter(Boolean);
    const m = modal(`${ymText(ym)} 정산 검증에서 설치비 가져오기`, `${notes.length ? `<div class="notice" style="margin-bottom:10px"><div>${notes.map(x => `<div>${esc(x)}</div>`).join('')}</div></div>` : ''}${!list.length ? `<div class="empty">${a.orders ? '설치팀 이름이 적힌 설치 주문이 없습니다.' : '이 달 정산 검증에 설치 주문이 없습니다.'}</div>` : `<div class="scroll-x" style="max-height:52vh;overflow:auto"><table class="t tight"><thead><tr><th></th><th>원자료 이름</th><th>설치팀</th><th class="r">주문</th><th class="r">설치금액</th><th class="r">수수료</th><th class="r">지급액</th><th class="r">지금 설치비</th><th>확인할 것</th></tr></thead><tbody>${list.map((x, i) => {
      const say = [!x.team && '등록한 설치팀에서 찾지 못함', x.twice && '같은 팀이 다른 이름으로 또 있음', x.none.length && `수수료율 없음: ${x.none.map(l => `${l.customer} ${REGIONS[l.region]}`).join(', ')}`, x.missing && `금액을 정하지 못한 주문 ${won(x.missing)}건 빠짐`, x.extra && `추가비 ${won(x.extra)}원은 따로 적어 주세요`].filter(Boolean);
      return `<tr><td><input type="checkbox" data-pick="${i}" aria-label="${esc(x.name)} 고르기"${x.ok ? x.missing ? '' : ' checked' : ' disabled'} style="width:18px;height:18px;accent-color:var(--navy)"></td><td>${esc(x.name)}</td><td>${x.team ? esc(x.team.name) : '—'}</td><td class="r">${won(x.orders)}</td><td class="r">${amount(x.prepaid)}</td><td class="r">${x.none.length ? '—' : amount(x.fee)}</td><td class="r">${x.none.length ? '—' : `<b>${amount(x.prepaid - x.fee)}</b>`}</td><td class="r">${x.team ? amount(rowOf(x.team).prepaid) : ''}</td><td class="wrap" style="min-width:200px;color:var(--orange)">${say.map(esc).join('<br>')}</td></tr>`;
    }).join('')}</tbody></table></div><p class="sub">고른 팀의 설치비와 수수료가 이 금액으로 바뀝니다. 다른 칸은 그대로입니다.</p>`}`, { wide: true, footer: `<button type="button" class="btn" data-close>취소</button>${list.some(x => x.ok) ? '<button type="button" class="btn primary" data-ok>화면에 채우기</button>' : ''}` });
    m.el.querySelector('[data-ok]')?.addEventListener('click', () => {
      const pick = [...m.el.querySelectorAll('[data-pick]:checked')].map(c => list[c.dataset.pick]);
      if (!pick.length) { toast('채울 팀을 골라 주세요.', true); return; }
      pick.forEach(x => setLines(x.team.id, x.lines));
      m.close(); only = ''; co = ''; draw(); toast(`${pick.length}팀을 채웠습니다. 확인하고 [저장]을 눌러 주세요.`);
    });
  }
  async function mark(what, ask, done) {
    if (!confirm(ask)) return;
    try { await api(`/crew/${what}`, { method: 'POST', body: { ym } }); await reload(done); } catch (e) { fail(e); }
  }
  function addTeam() { newTeam(r.items, async () => { await reload(); return r; }, () => reload('저장했습니다.')); }

  /** 이체에 쓰게 전체 계좌번호를 함께 넣음 (받은 사람은 이력에 남음). 임시직은 급여 관리에서 이체하므로 계좌를 넣지 않음 */
  async function excel() {
    const list = rows(), acc = await fullAccounts(list.filter(v => v.tax !== 'income')).catch(fail);
    if (!acc) return;
    const cols = COLS.map(c => c.k);
    download(makeStyledXlsx([[{ v: `${ymText(ym)} 설치팀 정산${co ? ` · ${co}` : ''}${only ? ` · 지급일 ${only === '-' ? '없음' : only}` : ''}${locked() ? '' : ' (확정 전)'}`, s: 'title' }], [], ['소속사', '팀명', '설치팀', ...COLS.map(head), '지급일', '지급 방식', '지급 상태', '은행', '계좌번호', '예금주', '계약일', '톤수', '차종', '차량번호', '메모'].map(v => ({ v, s: 'head' })),
      ...list.map(v => [...[v.company, v.team_name, v.name].map(x => ({ v: x || '', s: 'cell' })), ...cols.map(k => ({ v: v[k] || 0, s: 'num' })), ...[v.pay_on, TAX[v.tax], v.paid_on ? `지급 완료 ${v.paid_on}` : payState(v, r)[0] === 'none' ? '' : '미지급', v.tax === 'income' ? '급여 관리에서 지급' : acc[v.id]?.bank, acc[v.id]?.account, acc[v.id]?.holder, v.contract_on, ...['ton', 'type', 'no'].map(k => (v.cars || []).some(c => c[k]) ? v.cars.map(c => c[k] || '-').join(', ') : ''), v.memo].map(x => ({ v: x || '', s: 'cell' }))]),
      [...['합계', '', ''].map(v => ({ v, s: 'head' })), ...cols.map(k => ({ v: sum(list, k), s: 'num' })), ...Array(11).fill({ v: '', s: 'cell' })],
      ...(list.some(t => t.company) ? [[], ['소속사별 소계', '', '팀', ...COLS.map(head)].map(v => ({ v, s: 'head' })), ...coSheet(list).map(([c, n, ...rest]) => [c, { v: '', s: 'cell' }, n, ...rest])] : [])],
    { sheet: `${Number(ym.slice(5))}월`, widths: [16, 14, 16, ...cols.map(() => 13), 13, 20, 20, 13, 20, 13, 13, 10, 12, 16, 24], merges: ['A1:AB1'], heights: { 1: 34 }, landscape: true }), `설치팀정산_${ym}.xlsx`);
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
        <div class="scroll-x" style="max-height:42vh;overflow:auto"><table class="t tight crew-h"><thead><tr><th>표의 이름</th><th>설치팀</th><th class="r">합계</th><th class="r">착불비</th><th class="r">수수료</th><th class="r">공급가액</th><th>세금</th><th class="r">실지급</th></tr></thead><tbody>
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
      m.close(); only = ''; co = ''; draw();
      toast(`${ready.length}팀을 채웠습니다. 확인하고 [저장]을 눌러 주세요.`);
    };
  }
}

/** 근무 연수 (12-30 사용자): 계약일부터 오늘까지, 직원 등록의 근무연수와 같은 셈. 계약 종료일이 있으면 그날까지, 없이 거래종료한 팀은 세지 않음 */
const servedText = (on, end, status) => status === '거래종료' && !end ? '거래종료' : on > today() ? '계약 전' : `${tenure(on, end)}${end && end < today() ? ' (계약 종료)' : ''}`;
const served = (on, end, status) => !on ? '<span class="sub" style="color:var(--orange)">계약일을 넣어 주세요</span>' : esc(servedText(on, end, status));

/* ---------- 설치팀 정보: 계약일·지급 방식·지급일·계좌 ---------- */
const MONTHS = ['그달', '다음 달', '2달 뒤', '3달 뒤'];
const dayText = d => d === 31 ? '말일' : `${d}일`;
/** 계좌 권한이 없으면 화면처럼 뒤 4자리만 */
const fullAccounts = async list => { if (!usesAccounts()) return Object.fromEntries(list.filter(t => t.account).map(t => [t.id, t])); const ids = list.filter(t => t.account).map(t => t.id); return ids.length ? (await api('/crew/accounts', { method: 'POST', body: { ids } })).items : {}; };

async function teamList(box, actions, ym, go) {
  const r = await api('/crew/teams');
  let full = {}; // [계좌번호 전체 보기]를 누른 동안만
  const reload = async msg => { await go('teams', ym); if (msg) toast(msg); };
  if (co && !r.items.some(t => coOf(t) === co)) co = '';
  const shown = () => r.items.filter(t => !co || coOf(t) === co);
  actions.innerHTML = `${r.items.length ? `<button type="button" class="btn" data-info-xlsx>${icon.down}엑셀 다운로드</button><button type="button" class="btn" data-shots title="목록에 보이는 팀의 사진과 파일을 팀별 폴더로 묶어 받습니다"></button>` : ''}${usesAccounts() && r.items.some(t => t.account) ? '<button type="button" class="btn" data-full>계좌번호 전체 보기</button>' : ''}${r.can_add ? `<button type="button" class="btn primary" data-new>${icon.plus}설치팀 등록</button>` : ''}`;
  actions.querySelector('[data-new]')?.addEventListener('click', () => newTeam(r.items, async () => { await reload(); return api('/crew/teams'); }, () => reload('저장했습니다.')));
  actions.querySelector('[data-full]')?.addEventListener('click', async e => {
    try { full = Object.keys(full).length ? {} : await fullAccounts(r.items); e.target.textContent = Object.keys(full).length ? '계좌번호 가리기' : '계좌번호 전체 보기'; draw(); } catch (err) { fail(err); }
  });
  actions.querySelector('[data-info-xlsx]')?.addEventListener('click', excel);
  const shots = actions.querySelector('[data-shots]');
  const has = list => sum(list, 'photos') + (editsTeams() ? sum(list, 'files') : 0); // 파일은 등록·수정 권한이 있어야 받음
  const count = () => { if (shots) { const n = has(shown()); shots.innerHTML = `${icon.down}전체 사진·파일 다운로드${n ? ` (${n})` : ''}`; shots.disabled = !n; } };
  /** 목록에 보이는 팀의 사진과 파일을 팀별 폴더로 나눈 압축 파일 하나로 (12-30 사용자). 접속은 한 번 */
  shots?.addEventListener('click', async () => {
    const list = shown().filter(t => has([t])), n = has(list);
    shots.disabled = true; shots.textContent = '받는 중…';
    try {
      const res = await api('/crew/photos/zip', { raw: true, query: { ids: list.map(t => t.id).join(',') } });
      const file = await res.blob().catch(() => null);
      if (!file) throw new Error('받다가 끊겼습니다. 소속사를 골라 나누어 받아 주세요.');
      download(file, `설치팀사진파일${co ? `_${co.replace(/[\\/:*?"<>|]/g, ' ')}` : ''}_${today()}.zip`);
      toast(`${list.length}팀 사진·파일 ${n}개를 내려받았습니다.`);
    } catch (e) { fail(e); }
    count();
  });
  draw();
  /** 설치팀 정보 엑셀 (12-30 사용자). 계좌번호는 월 정산 엑셀처럼 전체(받은 사람은 이력에 남음), 주민등록번호는 넣지 않음 */
  async function excel() {
    const list = shown(), acc = await fullAccounts(list).catch(fail);
    if (!acc) return;
    const car = (t, k) => t.cars.some(c => c[k]) ? t.cars.map(c => c[k] || '-').join(', ') : '';
    const C = [['팀명', 14, t => t.team_name], ['설치팀', 18, t => t.name], ['상호명', 20, t => t.full_name], ['대표자', 12, t => t.rep_name || t.ceo_name], ['생년월일', 12, t => t.birth_on], ['사업자번호', 15, t => t.biz_no && bizNo(t.biz_no)], ['연락처', 16, t => t.phone && phoneNo(t.phone)],
      ['톤수', 12, t => car(t, 'ton')], ['차종', 14, t => car(t, 'type')], ['차량번호', 20, t => car(t, 'no')], ['계약 여부', 12, t => STATE[t.contract]], ['계약일', 12, t => t.contract_on], ['계약 종료일', 13, t => t.contract_end], ['근무 연수', 20, t => t.contract_on && servedText(t.contract_on, t.contract_end, t.status)], ['지급일', 14, t => t.pay_day && `${MONTHS[t.pay_month]} ${dayText(t.pay_day)}`], ['지급 방식', 20, t => TAX[t.pay_type]],
      ['은행', 12, t => acc[t.id]?.bank || t.bank], ['계좌번호', 22, t => acc[t.id]?.account], ['예금주', 14, t => acc[t.id]?.holder || t.holder], ['거래 상태', 12, t => t.status || '거래중'], ['소속사', 18, t => t.company], ['사진 수량', 11, t => t.photos, 'num'], ['파일 수량', 11, t => t.files, 'num']];
    download(makeStyledXlsx([[{ v: `설치팀 정보${co ? ` · ${co}` : ''} · ${today()} 기준`, s: 'title' }], [], C.map(([v]) => ({ v, s: 'head' })), ...list.map(t => C.map(([, , f, s]) => ({ v: f(t) || (s ? 0 : ''), s: s || 'cell' })))],
      { sheet: '설치팀 정보', widths: C.map(([, w]) => w), merges: ['A1:W1'], heights: { 1: 34 }, landscape: true }), `설치팀정보_${today()}.xlsx`);
  }
  function draw() {
    const items = shown();
    count();
    if (!r.items.length) { box.innerHTML = '<section class="card"><div class="empty">직영설치팀으로 등록한 거래처가 없습니다.</div></section>'; return; }
    const none = items.filter(t => !t.status && !t.account).length, again = items.filter(t => t.company_old).length, no = '<span class="sub">—</span>';
    box.innerHTML = `<section class="card"><div class="card-h"><h2>설치팀 ${items.length}팀</h2>${coSelect(companies(r.items), co)}${none ? `<span class="pill orange">계좌 없음 ${none}팀</span>` : ''}${again ? `<span class="pill orange">소속사 다시 고르기 ${again}팀</span>` : ''}<span class="pill">계약 완료 ${items.filter(t => t.contract === 'signed').length}/${items.length}팀</span><span class="sub">${editsTeams() ? `팀을 누르면 전자계약, 소속사, 차량, 계약 기간, 지급일, ${usesAccounts() ? '계좌, ' : ''}사진을 넣거나 고칩니다` : '팀을 누르면 사진과 자세한 정보가 나옵니다'}</span></div>
      <div class="scroll-x"><table class="t crew name2"><thead><tr><th>팀명</th><th>설치팀</th><th>상호명</th><th>대표자</th><th>생년월일</th><th>사업자번호</th>${r.can_rrn ? '<th>주민등록번호</th>' : ''}<th>연락처</th><th>톤수</th><th>차종</th><th>차량번호</th><th>계약 여부</th><th>계약일</th><th>계약 종료일</th><th>근무 연수</th><th>지급일</th><th>지급 방식</th><th>은행</th><th>계좌번호</th><th>예금주</th><th>소속사</th><th>사진 수량</th></tr></thead><tbody>${items.map(t => `<tr class="click${t.ended ? ' ended' : ''}" data-id="${t.id}" tabindex="0"><td>${t.team_name ? esc(t.team_name) : no}</td><td><b>${esc(t.name)}</b>${t.status ? ` <span class="pill">${esc(t.status)}</span>` : ''}${t.ended ? ENDED : ''}</td><td>${esc(t.full_name)}</td><td>${t.rep_name || t.ceo_name ? esc(t.rep_name || t.ceo_name) : no}</td><td>${t.birth_on ? esc(t.birth_on) : no}</td><td>${t.biz_no ? esc(bizNo(t.biz_no)) : no}</td>${r.can_rrn ? `<td>${t.rrn ? esc(t.rrn) : t.pay_type === 'income' ? '<span class="sub" style="color:var(--orange)">넣어 주세요</span>' : no}</td>` : ''}<td>${t.phone ? esc(phoneNo(t.phone)) : no}</td>${['ton', 'type', 'no'].map(k => `<td style="line-height:22px">${t.cars.length ? t.cars.map(c => c[k] ? esc(c[k]) : '—').join('<br>') : no}</td>`).join('')}<td style="text-align:center">${contractPill(t)}</td><td>${t.contract_on ? esc(t.contract_on) : no}</td><td>${t.contract_end ? esc(t.contract_end) : no}</td><td>${served(t.contract_on, t.contract_end, t.status)}</td><td>${t.pay_day ? `${MONTHS[t.pay_month]} ${dayText(t.pay_day)}` : no}</td><td>${t.pay_type ? TAX[t.pay_type] : '<span class="sub" style="color:var(--orange)">정하지 않음</span>'}</td><td>${t.bank ? esc(t.bank) : no}</td><td>${t.account ? esc(full[t.id]?.account || t.account) : no}</td><td>${t.holder ? esc(t.holder) : no}</td><td>${t.company ? esc(t.company) : no}${t.company_old ? '<div class="sub" style="color:var(--orange)">협력사에서 다시 고르기</div>' : ''}</td><td style="text-align:center">${photoCount(t)}</td></tr>`).join('')}</tbody></table></div></section>`;
    box.querySelector('[data-co]')?.addEventListener('change', e => { co = e.target.value; draw(); });
    box.querySelectorAll('[data-id]').forEach(tr => {
      const open = () => editTeam(r.items.find(t => t.id === Number(tr.dataset.id)), r, () => reload('저장했습니다.'));
      tr.onclick = open; tr.onkeydown = e => { if (e.key === 'Enter') open(); };
    });
  }
}

/**
 * 설치팀 등록 (12-30 사용자): 거래처 등록 창이 먼저 뜨고, 저장하면 그 팀의 정보(소속사·차량·계약일·계좌) 창으로 이어짐.
 * 창 하나로 합쳤던 것(v370)은 사용자가 거래처 등록부터 뜨기를 바라 되돌림. again = 화면을 다시 읽고 새 목록을 돌려줌
 */
function newTeam(before, again, saved) {
  const had = new Set(before.map(t => t.id));
  editPartner({ ...newPartner(), is_carrier: 1, roles: ['crew'] }, { onSaved: async () => {
    const now = await again(), t = now.items.find(x => !had.has(x.id));
    if (!t) { toast("거래처만 등록했습니다. 설치팀으로 쓰려면 협력사 종류에서 '직영설치팀'을 골라 주세요.", true); return; }
    editTeam(t, now, saved);
    toast('거래처를 등록했습니다. 이어서 설치팀 정보를 넣어 주세요.');
  } });
}

/** 팀 정보 창. 계좌번호는 비워 두면 저장한 것 그대로. 사진과 파일만 고르는 대로 바로 저장 */
function editTeam(t, { banks, companies: list, others = [], can_add: canAdd, car_types: carTypes = [], car_tons: carTons = [], can_rrn: canRrn }, saved) {
  const plain = location.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(location.hostname), dis = plain ? ' disabled' : '', edits = editsTeams(), noAcc = plain || !usesAccounts() ? ' disabled' : '';
  let done = false, first = '';
  // 소속사 칸은 label 로 감싸지 말 것: label 안에서는 이름을 눌러 골라도 첫 버튼([+ 협력사 등록])이 함께 눌림 (v361~v369 의 오류)
  const m = modal(`${t.name} 설치팀 정보`, `<div class="crew-cols"><div style="min-width:0">${edits ? '<div data-contract style="margin-bottom:14px"></div>' : ''}<form class="grid g4" novalidate><div class="field"><span style="display:flex;justify-content:space-between;align-items:center">소속사${canAdd ? '<button type="button" class="btn link sm" data-company-new style="height:20px;padding:0">+ 협력사 등록</button>' : ''}</span><select class="inp" name="company_id" aria-label="소속사">${options(list, t.company_id, { empty: '선택' })}</select>${t.company_old ? `<span class="sub" style="color:var(--orange)">전에 적은 "${esc(t.company_old)}"을(를) 협력사에서 다시 골라 주세요</span>` : ''}</div>
      <label class="field">팀명<input class="inp" name="team_name" maxlength="100" autocomplete="off" value="${esc(t.team_name || '')}"></label>
      <label class="field">대표자 성명<input class="inp" name="rep_name" maxlength="50" autocomplete="off" value="${esc(t.rep_name || '')}" placeholder="${esc(t.ceo_name || '')}" title="계약서와 동의서를 받는 대표자 개인${t.ceo_name ? '. 비우면 거래처의 대표자명을 씁니다' : ''}"></label>
      <label class="field">대표자 생년월일<input class="inp" type="date" name="birth_on" min="1900-01-01" max="${today()}" value="${esc(t.birth_on || '')}"></label>
      <div class="field s4"><span style="display:flex;justify-content:space-between;align-items:center">톤수 · 차종 · 차량번호<button type="button" class="btn link sm" data-car-add style="height:20px;padding:0">+ 차량 추가</button></span><div data-cars class="crew-cars"></div></div>
      <label class="field">계약일<input class="inp" type="date" name="contract_on" value="${esc(t.contract_on || '')}"><span class="sub">근무 연수 <span data-served></span></span></label>
      <label class="field">계약 종료일 (정해졌으면)<input class="inp" type="date" name="contract_end" value="${esc(t.contract_end || '')}"></label>
      <label class="field">지급 방식<select class="inp" name="pay_type"><option value="">고르기</option>${Object.entries(TAX).map(([k, l]) => `<option value="${k}"${t.pay_type === k ? ' selected' : ''}>${l}</option>`).join('')}</select><span class="sub">사업자등록증이 없으면 임시직</span></label>
      <label class="field">지급하는 달<select class="inp" name="pay_month">${MONTHS.map((l, i) => `<option value="${i}"${t.pay_month === i ? ' selected' : ''}>정산월의 ${l}</option>`).join('')}</select></label>
      <label class="field">지급일<select class="inp" name="pay_day"><option value="">정하지 않음</option>${[...Array(31)].map((_, i) => `<option value="${i + 1}"${t.pay_day === i + 1 ? ' selected' : ''}>${dayText(i + 1)}</option>`).join('')}</select></label>
      <label class="field">은행<select class="inp" name="bank"${noAcc}>${nameOptions(banks, t.bank, '고르기')}</select></label>
      <label class="field">계좌번호${t.account && usesAccounts() ? ' (비우면 그대로)' : ''}<input class="inp" name="account" inputmode="numeric" autocomplete="off" maxlength="24" placeholder="${esc(t.account || (noAcc ? '' : '숫자와 - 만'))}"${noAcc}>${!usesAccounts() ? '<span class="sub">계좌는 따로 권한이 있어야 넣고 고칩니다</span>' : ''}</label>
      <label class="field">예금주<input class="inp" name="holder" maxlength="50" autocomplete="off" value="${esc(t.holder || '')}"${noAcc}></label>
      ${canRrn ? `<div class="field" data-rrn-box hidden><label for="crew-rrn">주민등록번호</label><span style="display:flex;gap:6px"><input class="inp" id="crew-rrn" name="rrn" inputmode="numeric" autocomplete="off" maxlength="14" placeholder="${esc(t.rrn || '000000-0000000')}"${dis}>${t.rrn ? `<button type="button" class="btn sm" data-rrn-see style="align-self:center"${dis}>전체 보기</button>` : ''}</span><span class="sub" data-rrn-note></span>${t.rrn ? '<label class="ck"><input type="checkbox" name="rrn_delete"> 저장된 주민등록번호 지우기</label>' : ''}</div>` : ''}
      ${t.company_old ? '<label class="ck"><input type="checkbox" name="company_clear"> 전에 적은 소속사 이름 지우기</label>' : ''}
      ${t.account && usesAccounts() ? '<label class="ck"><input type="checkbox" name="account_delete"> 저장된 계좌 지우기</label>' : ''}${plain ? '<span class="sub">계좌번호와 주민등록번호는 https 주소로 접속해야 넣을 수 있습니다.</span>' : ''}</form></div><aside class="crew-photos" data-photos aria-label="사진·파일"></aside></div>`,
  { onClose: () => { shots.stop(); if ((shots.changed || deal.changed) && !done) Promise.resolve(saved()).catch(fail); }, footer: `<button type="button" class="btn" data-close>${edits ? '취소' : '닫기'}</button><button type="button" class="btn primary" data-ok${edits ? '' : ' hidden disabled'}>저장</button>`, canClose: () => done || !edits || (snap() === first && !shots.busy) || confirm(shots.busy ? '사진이나 파일을 올리는 중입니다. 그만두고 닫을까요?' : '저장하지 않은 내용이 있습니다. 닫을까요?') });
  m.el.classList.add('big-pop'); // 스크롤 없이 한눈에 (12-30 사용자)
  const f = m.el.querySelector('form'), ok = m.el.querySelector('[data-ok]');
  // 차량은 여러 대까지. 이름 없는 칸이라 저장할 때 따로 모음
  const pick = (k, name, list, v = '') => `<span style="min-width:0"><select class="inp" data-${k} aria-label="${name}"><option value="">${name}</option>${[...new Set([...list, v])].filter(Boolean).map(x => `<option value="${esc(x)}"${x === v ? ' selected' : ''}>${esc(x)}</option>`).join('')}<option value="*">직접 적기</option></select></span>`;
  const cars = m.el.querySelector('[data-cars]'), addCar = (c = {}) => {
    if (cars.children.length >= 5) { toast('차량은 5대까지 넣을 수 있습니다.', true); return; }
    cars.insertAdjacentHTML('beforeend', `<div data-car style="display:grid;grid-template-columns:1fr 1fr 1.4fr auto;gap:8px">${pick('ton', '톤수', carTons, c.ton)}${pick('type', '차종', carTypes, c.type)}<input class="inp" data-no maxlength="30" autocomplete="off" placeholder="예: 경기81바6610" aria-label="차량번호" value="${esc(c.no || '')}"><button type="button" class="btn sm" data-car-del aria-label="이 차량 빼기" style="align-self:center">빼기</button></div>`);
    const row = cars.lastElementChild;
    // "직접 적기"를 고르면 그 자리가 글자 칸으로 바뀜
    row.querySelectorAll('select').forEach(s => s.addEventListener('change', () => {
      if (s.value !== '*') return;
      const [k, name] = s.matches('[data-ton]') ? ['ton', '톤수'] : ['type', '차종'];
      s.outerHTML = `<input class="inp" data-${k} maxlength="30" autocomplete="off" placeholder="${name} 적기" aria-label="${name}">`;
      row.querySelector(`[data-${k}]`).focus();
    }));
    row.querySelector('[data-car-del]').onclick = () => { row.remove(); if (!cars.children.length) addCar(); };
  };
  (t.cars?.length ? t.cars : [{}]).forEach(addCar);
  m.el.querySelector('[data-car-add]').onclick = () => { addCar(); cars.lastElementChild.querySelector('[data-ton]').focus(); };
  let typed = ''; // 소속사로 찾다가 못 찾은 이름
  combo(f.company_id, { placeholder: '협력사 이름을 적어 찾기', extra: o => { const c = list.find(c => String(c.id) === o.value); return c ? [[c.full_name === c.name ? '' : c.full_name, c.id === t.id ? '이 팀 자신' : c.crew ? '직영설치팀' : ''].filter(Boolean).join(' · '), c.full_name] : ''; },
    none: x => whyNot(x, list, others), miss: x => { typed = x; toast(whyNot(x, list, others), true); } });
  // 거래처를 다른 창에서 등록했거나 화면을 오래 켜 두었어도 새 목록에서 고르게, 창을 열 때와 돌아올 때 다시 받음
  const fresh = async added => {
    const had = new Set(list.map(c => c.id)), r = await api('/crew/teams');
    if (!m.el.isConnected) return;
    ({ companies: list, others } = r);
    const news = list.filter(c => !had.has(c.id)), now = added && news.length === 1 ? String(news[0].id) : f.company_id.value;
    f.company_id.innerHTML = options(list, now, { empty: '선택' });
    if (added) { f.company_id.value = now; typed = ''; } // 칸 글자도 바꿈. 아닐 때는 적던 글자를 그대로 둠
  };
  const back = () => { if (!m.el.isConnected) removeEventListener('focus', back); else if (!document.querySelector('#partner-form')) fresh().catch(() => {}); };
  addEventListener('focus', back);
  fresh().catch(() => {});
  // 없는 회사는 이 창을 연 채로 등록하고 바로 고름
  m.el.querySelector('[data-company-new]')?.addEventListener('click', () => editPartner({ ...newPartner(), is_carrier: 1, name: typed }, { onSaved: () => fresh(true) }));
  // 주민등록번호는 임시직만 (원천세 신고용). 사업자로 바꾼 팀은 저장된 번호를 지울 수만 있음
  if (canRrn) {
    const b = m.el.querySelector('[data-rrn-box]'), see = b.querySelector('[data-rrn-see]');
    const show = () => {
      const on = f.pay_type.value === 'income';
      b.hidden = !on && !t.rrn; f.rrn.disabled = plain || !on; if (!on) f.rrn.value = '';
      b.querySelector('[data-rrn-note]').innerHTML = on ? `원천세 신고에만 씁니다.${t.rrn ? ' 비워 두면 저장한 번호 그대로이고, 전체를 보면 이력에 남습니다.' : ''}` : '<span style="color:var(--orange)">임시직이 아니면 필요 없는 번호입니다. 3.3%로 지급한 내역의 신고가 끝났으면 지워 주세요.</span>';
    };
    f.pay_type.addEventListener('change', show); show();
    f.rrn.oninput = () => { const x = f.rrn.value.replace(/\D/g, '').slice(0, 13); f.rrn.value = x.length > 6 ? `${x.slice(0, 6)}-${x.slice(6)}` : x; };
    if (see) see.onclick = async () => {
      if (see.textContent === '가리기') { f.rrn.placeholder = t.rrn; see.textContent = '전체 보기'; return; }
      try { f.rrn.placeholder = (await api(`/crew/teams/${t.id}/rrn`, { method: 'POST' })).rrn; see.textContent = '가리기'; } catch (e) { fail(e); }
    };
  }
  const years = () => { m.el.querySelector('[data-served]').innerHTML = served(f.contract_on.value, f.contract_end.value, t.status || t.off); };
  for (const x of [f.contract_on, f.contract_end]) { x.addEventListener('input', years); x.addEventListener('change', years); } years();
  const deal = edits ? contractBox(m.el.querySelector('[data-contract]'), t) : { changed: false };
  const shots = photoBox(m.el.querySelector('[data-photos]'), { name: t.name, at: `/crew/teams/${t.id}/photos`, one: '/crew/photos' }, on => { ok.disabled = on; });
  f.account.oninput = () => { const x = f.account.value.replace(/[^\d-]/g, ''); if (x !== f.account.value) f.account.value = x; };
  const body = () => ({ ...formData(f), cars: [...cars.children].map(x => ({ ton: x.querySelector('[data-ton]').value, type: x.querySelector('[data-type]').value, no: x.querySelector('[data-no]').value })) });
  const snap = () => JSON.stringify(body());
  first = snap();
  if (!edits) m.el.querySelectorAll('form input, form select, form button:not([data-rrn-see])').forEach(x => { x.disabled = true; });
  const go = async () => {
    if (ok.disabled) return;
    ok.disabled = true;
    try { await api(`/crew/teams/${t.id}`, { method: 'PUT', body: body() }); } catch (e) { ok.disabled = false; showErrors(f, e); return; }
    done = true;
    m.close();
    try { await saved(); } catch (e) { fail(e); }
  };
  ok.onclick = () => go(); f.onsubmit = e => { e.preventDefault(); go(); };
}

/* ---------- 연도별 누계 ---------- */
async function yearly(box, actions, at, go, data) {
  const y = at.slice(0, 4), whole = data || await api('/crew/year', { query: { year: y } }), cos = companies(whole.items);
  if (!cos.includes(co)) co = '';
  const r = { ...whole, items: whole.items.filter(x => !co || coOf(x) === co) };
  const teams = [...new Map(r.items.map(x => [x.id, x.name]))].map(([id, name]) => { const list = r.items.filter(x => x.id === id); return { id, name, list, company: list.at(-1).company, team_name: list.at(-1).team_name, ...Object.fromEntries(COLS.map(c => [c.k, sum(list, c.k)])) }; });
  const all = r.years, months = [...Array(12)].map((_, i) => i + 1), had = new Set(r.items.filter(x => INPUT.some(k => x[k])).map(x => x.month)).size; // 월평균은 금액이 있는 달로 나눔
  const label = k => head(COLS.find(c => c.k === k)), T = k => sum(r.items, k);
  const byMonth = (list, m, k) => sum(list.filter(x => x.month === m), k);
  if (r.items.length) {
    actions.innerHTML = `<button type="button" class="btn" data-xlsx>${icon.down}엑셀</button>`;
    actions.querySelector('[data-xlsx]').onclick = excel;
  }
  const yearsCard = all.length ? `<section class="card"><div class="card-h"><h2>연도별 합계</h2>${co ? '<span class="sub">소속사 전체</span>' : ''}</div><div class="scroll-x"><table class="t crew"><thead><tr><th>연도</th><th class="r">팀</th><th class="r">정산한 달</th>${COLS.map(c => `<th class="r">${head(c)}</th>`).join('')}</tr></thead><tbody>${all.map(x => `<tr class="click" data-year="${x.year}" tabindex="0"><td><b>${x.year}년</b></td><td class="r">${x.teams}</td><td class="r">${x.months}</td>${COLS.map(c => `<td class="r">${amount(x[c.k])}</td>`).join('')}</tr>`).join('')}</tbody></table></div></section>` : '';
  box.innerHTML = r.items.length ? `${summary(T, c => had ? `월평균 ${won(Math.round(T(c.k) / had))}원` : '')}${yearsCard}
    <section class="card"><div class="card-h"><h2>${y}년 소속사별 월별 합계</h2>${coSelect(cos, co)}<select class="inp sm" data-item aria-label="볼 항목" style="width:170px">${COLS.map(c => `<option value="${c.k}"${c.k === item ? ' selected' : ''}>${head(c)}</option>`).join('')}</select></div><div class="scroll-x" data-co-months></div></section>
    <section class="card"><div class="card-h"><h2>${y}년 설치팀별 월별 합계</h2><span class="sub" data-item-name></span><span class="sub">팀을 누르면 그 팀의 달마다 모든 항목이 나옵니다</span></div><div class="scroll-x" data-months></div></section>
    <section class="card"><div class="card-h"><h2>${y}년 항목별 누계</h2></div><div class="scroll-x"><table class="t crew"><thead><tr><th>설치팀</th>${COLS.map(c => `<th class="r">${head(c)}</th>`).join('')}</tr></thead><tbody>${teams.map(t => `<tr class="click" data-team="${t.id}" tabindex="0"><td><b>${esc(t.name)}</b>${belong(t)}</td>${COLS.map(c => `<td class="r">${amount(t[c.k])}</td>`).join('')}</tr>`).join('')}</tbody>
      <tfoot><tr><td>합계 ${teams.length}팀</td>${COLS.map(c => `<td class="r">${amount(T(c.k))}</td>`).join('')}</tr></tfoot></table></div></section>${r.items.some(x => x.company) ? `<section class="card"><div class="card-h"><h2>${y}년 소속사별 누계</h2></div><div class="scroll-x">${coTable(r.items)}</div></section>` : ''}`
    : `<section class="card"><div class="empty">${y}년에 저장한 설치팀 정산이 없습니다.</div></section>${yearsCard}`;
  const press = (el, fn) => { el.onclick = fn; el.onkeydown = e => { if (e.key === 'Enter') fn(); }; };
  const bind = root => root.querySelectorAll('[data-team]').forEach(tr => press(tr, () => detail(teams.find(t => t.id === Number(tr.dataset.team)))));
  const drawMonths = () => {
    const b = box.querySelector('[data-months]');
    b.innerHTML = `<table class="t crew"><thead><tr><th>설치팀</th>${months.map(m => `<th class="r"><a href="#/crew/month/${y}-${String(m).padStart(2, '0')}">${m}월</a></th>`).join('')}<th class="r">${label(item)} 누계</th></tr></thead><tbody>${teams.map(t => `<tr class="click" data-team="${t.id}" tabindex="0"><td><b>${esc(t.name)}</b>${belong(t)}</td>${months.map(m => `<td class="r">${t.list.some(x => x.month === m) ? amount(byMonth(t.list, m, item)) : '<span class="sub">—</span>'}</td>`).join('')}<td class="r"><b>${amount(t[item])}</b></td></tr>`).join('')}</tbody>
      <tfoot><tr><td>합계</td>${months.map(m => `<td class="r">${amount(byMonth(r.items, m, item))}</td>`).join('')}<td class="r">${amount(T(item))}</td></tr></tfoot></table>`;
    bind(b);
    box.querySelector('[data-item-name]').textContent = label(item);
    // 소속사별 월별 합계 (12-31 사용자)
    box.querySelector('[data-co-months]').innerHTML = `<table class="t crew"><thead><tr><th>소속사</th>${months.map(m => `<th class="r">${m}월</th>`).join('')}<th class="r">${label(item)} 누계</th></tr></thead><tbody>${companies(r.items).map(c => { const l = r.items.filter(x => coOf(x) === c); return `<tr><td><b>${esc(c)}</b></td>${months.map(m => `<td class="r">${l.some(x => x.month === m) ? amount(byMonth(l, m, item)) : '<span class="sub">—</span>'}</td>`).join('')}<td class="r"><b>${amount(sum(l, item))}</b></td></tr>`; }).join('')}</tbody>
      <tfoot><tr><td>합계</td>${months.map(m => `<td class="r">${amount(byMonth(r.items, m, item))}</td>`).join('')}<td class="r">${amount(T(item))}</td></tr></tfoot></table>`;
  };
  bind(box);
  box.querySelector('[data-co]')?.addEventListener('change', e => { co = e.target.value; yearly(box, actions, at, go, whole).catch(fail); });
  box.querySelectorAll('[data-year]').forEach(tr => press(tr, () => go('year', tr.dataset.year)));
  if (r.items.length) { drawMonths(); box.querySelector('[data-item]').onchange = e => { item = e.target.value; drawMonths(); }; }

  function detail(t) {
    modal(`${t.name} ${y}년`, `<div class="scroll-x"><table class="t crew"><thead><tr><th>달</th>${COLS.map(c => `<th class="r">${head(c)}</th>`).join('')}<th>메모</th></tr></thead><tbody>${t.list.map(x => `<tr><td><b>${x.month}월</b>${r.confirmed.includes(x.month) ? '' : ' <span class="sub">확정 전</span>'}</td>${COLS.map(c => `<td class="r">${amount(x[c.k])}</td>`).join('')}<td>${esc(x.memo || '')}</td></tr>`).join('')}</tbody>
      <tfoot><tr><td>누계</td>${COLS.map(c => `<td class="r">${amount(t[c.k])}</td>`).join('')}<td></td></tr></tfoot></table></div>`, { wide: true });
  }
  function excel() {
    const H = v => ({ v, s: 'head' }), C = v => ({ v, s: 'cell' }), N = v => ({ v: v || 0, s: 'num' }), title = v => [[{ v, s: 'title' }], []];
    const wide = n => [16, ...Array(n).fill(13)];
    const tabs = [...new Set(['pay', item])], safe = k => label(k).replace(/[\\/?*[\]:]/g, '');
    download(makeStyledBook([
      { sheet: '연도별 합계', rows: [...title('설치팀 정산 연도별 합계'), ['연도', ...COLS.map(head)].map(H), ...all.map(x => [C(`${x.year}년`), ...COLS.map(c => N(x[c.k]))])], widths: wide(14), merges: ['A1:O1'], heights: { 1: 34 }, landscape: true },
      ...tabs.map(k => ({ sheet: `소속사 월별 ${safe(k)}`, rows: [...title(`${y}년 소속사별 월별 ${label(k)}${co ? ` · ${co}` : ''}`), ['소속사', ...months.map(m => `${m}월`), '누계'].map(H), ...companies(r.items).map(c => { const l = r.items.filter(x => coOf(x) === c); return [C(c), ...months.map(m => N(byMonth(l, m, k))), N(sum(l, k))]; }), [H('합계'), ...months.map(m => N(byMonth(r.items, m, k))), N(T(k))]], widths: wide(13), merges: ['A1:N1'], heights: { 1: 34 }, landscape: true })),
      ...tabs.map(k => ({ sheet: `설치팀 월별 ${safe(k)}`, rows: [...title(`${y}년 월별 ${label(k)}${co ? ` · ${co}` : ''}`), ['소속사', '팀명', '설치팀', ...months.map(m => `${m}월`), '누계'].map(H), ...teams.map(t => [C(t.company || ''), C(t.team_name || ''), C(t.name), ...months.map(m => N(byMonth(t.list, m, k))), N(t[k])]), [H('합계'), H(''), H(''), ...months.map(m => N(byMonth(r.items, m, k))), N(T(k))]], widths: [16, 14, ...wide(13)], merges: ['A1:P1'], heights: { 1: 34 }, landscape: true })),
      { sheet: '항목별 누계', rows: [...title(`${y}년 설치팀 정산 누계${co ? ` · ${co}` : ''}`), ['소속사', '팀명', '설치팀', ...COLS.map(head)].map(H), ...teams.map(t => [C(t.company || ''), C(t.team_name || ''), C(t.name), ...COLS.map(c => N(t[c.k]))]), [H('합계'), H(''), H(''), ...COLS.map(c => N(T(c.k)))]], widths: [16, 14, ...wide(14)], merges: ['A1:Q1'], heights: { 1: 34 }, landscape: true },
      ...(r.items.some(x => x.company) ? [{ sheet: '소속사별 누계', rows: [...title(`${y}년 소속사별 누계`), ['소속사', '팀', ...COLS.map(head)].map(H), ...coSheet(r.items)], widths: wide(15), merges: ['A1:P1'], heights: { 1: 34 }, landscape: true }] : []),
    ]), `설치팀정산_${y}년_누계.xlsx`);
  }
}

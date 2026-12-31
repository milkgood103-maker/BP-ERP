// 정산운영 > 고정비 관리 (12-31 사용자). 거래처 관리에서 "물류기기"로 등록한 업체마다 달마다 정산서를 붙이고 단가를 적음
import { api, can, esc, fail, icon, modal, toast, today, won } from '../core.js';
import { line, total } from '../fixed-calc.js';
import { settleMonth } from '../settle-import.js';
import { download } from '../xlsx.js';
import { ymText } from './faults.js';
import { editPartner, newPartner } from './partners.js';
import { comma, liveComma } from './quotes.js';

const STATUS = { none: ['정산서 대기', 'orange'], open: ['확정 전', 'orange'], done: ['확정', 'navy'], paid: ['지급 완료', 'green'] };
const TAX = [['add', '별도'], ['in', '포함'], ['free', '면세']];
const pill = s => `<span class="pill ${STATUS[s][1]}">${STATUS[s][0]}</span>`;
const size = b => b >= 1048576 ? `${(b / 1048576).toFixed(1)}MB` : `${Math.max(1, Math.round(b / 1024))}KB`;
const words = e => Object.values(e.fields || {}).join(' ') || e.message;
const diff = v => v ? `<span class="${v > 0 ? 'sub o' : 'sub'}">${v > 0 ? '+' : '−'}${won(Math.abs(v))}</span>` : '<span class="sub">같음</span>';
let ym = '', year = '', tab = 'month';

export async function render(page, actions) {
  ym ||= settleMonth();
  year ||= ym.slice(0, 4);
  let r, seq = 0;
  const draw = () => (tab === 'month' ? month() : years());
  async function load(msg) {
    const my = ++seq, got = tab === 'month' ? await api('/fixed-costs', { query: { ym } }) : await api('/fixed-costs/year', { query: { year } });
    if (my !== seq || !page.isConnected) return;
    r = got; draw();
    if (msg) toast(msg);
  }
  const addFirm = () => editPartner({ ...newPartner(), is_carrier: 1, roles: ['fixed'] }, { onSaved: () => load() });
  function bar() {
    actions.innerHTML = `${tab === 'month' ? `<input type="month" class="inp" data-ym value="${ym}" aria-label="정산월" style="width:160px">` : `<select class="inp" data-year aria-label="연도" style="width:auto">${Array.from({ length: 6 }, (_, i) => Number(today().slice(0, 4)) + 1 - i).map(y => `<option value="${y}"${String(y) === year ? ' selected' : ''}>${y}년</option>`).join('')}</select>`}
      ${can('fixed.edit') && can('master.edit') ? `<button type="button" class="btn primary" data-firm>${icon.plus}고정비 거래처 등록</button>` : ''}`;
    actions.querySelector('[data-ym]')?.addEventListener('change', e => { if (e.target.value) { ym = e.target.value; load().catch(fail); } });
    actions.querySelector('[data-year]')?.addEventListener('change', e => { year = e.target.value; load().catch(fail); });
    actions.querySelector('[data-firm]')?.addEventListener('click', addFirm);
  }
  const seg = () => `<div class="seg" role="group" aria-label="보기">${[['month', '월별'], ['year', '연도별 현황']].map(([k, l]) => `<button type="button" data-tab="${k}" aria-pressed="${tab === k}">${l}</button>`).join('')}</div>`;
  const tabs = () => page.querySelectorAll('[data-tab]').forEach(b => { b.onclick = () => { if (tab === b.dataset.tab) return; tab = b.dataset.tab; bar(); load().catch(fail); }; });

  function month() {
    const has = r.items.filter(x => x.id), sum = f => has.reduce((a, x) => a + f(x), 0), supply = sum(x => x.supply);
    const fixed = has.filter(x => x.status !== 'open'), unpaid = has.filter(x => x.status === 'done');
    page.innerHTML = `<section class="kpis"><div class="kpi dark"><span class="l">${ymText(ym)} 고정비</span><span class="v">${won(supply)}<small> 원</small></span><span class="sub">공급가 · 부가세 포함 ${won(supply + sum(x => x.vat))}원</span></div>
      <div class="kpi"><span class="l">지난달 고정비</span><span class="v">${won(r.last_total)}<small> 원</small></span><span class="sub">${has.length === r.items.length && r.last_total ? `이번 달이 ${supply === r.last_total ? '같음' : `${won(Math.abs(supply - r.last_total))}원 ${supply > r.last_total ? '많음' : '적음'}`}` : '공급가'}</span></div>
      <div class="kpi${fixed.length < r.items.length ? ' warn' : ''}"><span class="l">확정</span><span class="v">${fixed.length}<small> / ${r.items.length}곳</small></span><span class="sub">확정한 것만 손익에 들어감</span></div>
      <div class="kpi"><span class="l">지급할 금액</span><span class="v">${won(unpaid.reduce((a, x) => a + x.supply + x.vat, 0))}<small> 원</small></span><span class="sub">확정했지만 지급 전 ${unpaid.length}곳 · 부가세 포함</span></div></section>
      <section class="card"><div class="card-h">${seg()}<div class="spacer"></div><span class="sub">업체를 누르면 정산서를 붙이고 단가를 적습니다</span></div>
      ${r.items.length ? `<div class="scroll-x"><table class="t"><thead><tr><th>업체</th><th>구분</th><th class="r">공급가</th><th class="r">부가세</th><th class="r">합계</th><th class="r">지난달과 차이</th><th>정산서</th><th>상태</th></tr></thead><tbody>
        ${r.items.map((x, i) => `<tr class="click" data-i="${i}" tabindex="0"><td><b>${esc(x.name)}</b>${x.memo ? `<div class="sub">${esc(x.memo)}</div>` : ''}</td><td class="wrap" style="min-width:120px">${x.categories.map(c => `<span class="tag" style="margin:1px 0">${esc(c)}</span>`).join(' ') || '<span class="sub">—</span>'}</td>
          ${x.id ? `<td class="r"><b>${won(x.supply)}</b>${x.blanks ? '<div class="sub o">단가 빈 행 있음</div>' : ''}</td><td class="r">${won(x.vat)}</td><td class="r">${won(x.supply + x.vat)}</td><td class="r">${x.last == null ? '<span class="sub">지난달 없음</span>' : diff(x.supply - x.last)}</td><td>${x.files ? `${x.files}개` : '<span class="sub o">없음</span>'}</td>`
          : `<td class="r"><span class="sub">—</span></td><td></td><td></td><td class="r">${x.last == null ? '' : `<span class="sub">지난달 ${won(x.last)}</span>`}</td><td><span class="sub">—</span></td>`}<td>${pill(x.status)}${x.paid_on ? `<div class="sub">${esc(x.paid_on)}</div>` : ''}</td></tr>`).join('')}</tbody></table></div>`
      : `<div class="empty">고정비 거래처가 없습니다. ${can('master.edit') ? '[고정비 거래처 등록]을 누르거나, 이미 있는 거래처면 거래처 관리에서 협력사 종류의 "물류기기"를 체크하세요. 복합기·식대 업체도 같습니다.' : '거래처 관리에서 협력사 종류를 "물류기기"로 등록하면 여기에 나옵니다.'}</div>`}</section>`;
    tabs();
    page.querySelectorAll('[data-i]').forEach(tr => { const go = () => open(r.items[tr.dataset.i].partner_id); tr.onclick = go; tr.onkeydown = e => { if (e.key === 'Enter') go(); }; });
  }

  function years() {
    const ms = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
    const table = (title, rows) => {
      const by = new Map();
      rows.forEach(x => { if (!by.has(x.k)) by.set(x.k, { name: x.name, m: {} }); by.get(x.k).m[x.ym] = x; });
      const list = [...by.values()], add = v => v.reduce((a, x) => a + x, 0), cell = v => `<td class="r">${v ? won(v) : '<span class="sub">—</span>'}</td>`;
      return `<div class="scroll-x"><table class="t tight"><thead><tr><th>${title}</th>${ms.map(m => `<th class="r">${Number(m.slice(5))}월</th>`).join('')}<th class="r">합계</th></tr></thead><tbody>
        ${list.map(x => `<tr><td><b>${esc(x.name)}</b></td>${ms.map(m => x.m[m] ? `<td class="r"><span${x.m[m].open ? ' style="color:var(--orange)" title="확정 전"' : ''}>${won(x.m[m].won)}</span></td>` : cell(0)).join('')}<td class="r"><b>${won(add(Object.values(x.m).map(v => v.won)))}</b></td></tr>`).join('')}
        <tr style="background:#FAFBFC"><td><b>합계</b></td>${ms.map(m => cell(add(list.map(x => x.m[m]?.won || 0)))).join('')}<td class="r"><b>${won(add(rows.map(x => x.won)))}</b></td></tr></tbody></table></div>`;
    };
    page.innerHTML = `<section class="card"><div class="card-h">${seg()}<div class="spacer"></div><span class="sub">공급가 기준 · 주황색은 확정 전</span></div>${r.partners.length ? table('구분', r.categories) : `<div class="empty">${esc(year)}년에 적은 고정비가 없습니다.</div>`}</section>
      ${r.partners.length ? `<section class="card"><div class="card-h"><h2>업체별</h2></div>${table('업체', r.partners)}</section>` : ''}`;
    tabs();
  }

  let opening = false;
  async function open(id) {
    if (opening || document.querySelector('.modal-bg')) return;
    opening = true;
    try { bill(await api('/fixed-costs/bill', { query: { ym, partner_id: id } }), load, open); } catch (e) { fail(e); } finally { opening = false; }
  }
  bar();
  await load();
}

/** 업체 한 곳의 한 달 */
function bill(b, reload, reopen) {
  const edit = b.can_edit && ['none', 'open'].includes(b.status), dis = edit ? '' : 'disabled', files0 = b.can_edit;
  const rows = b.lines.length ? b.lines.map(l => ({ ...l, price: l.price ?? '' })) : [{ qty: 1, tax: 'add' }];
  const fromLast = b.status === 'none' && b.lines.length;
  let pending = [], dirty = false, busy = false, changed = false, manual = !!b.vat_manual;
  const dl = (id, list) => `<datalist id="${id}">${list.map(x => `<option value="${esc(x)}">`).join('')}</datalist>`;
  const btn = (k, l, c = '') => `<button type="button" class="btn ${c}" data-do="${k}">${l}</button>`;
  const m = modal(`${b.name} · ${ymText(b.ym)} 고정비`, `
    ${fromLast ? `<div class="notice navy"><div>${ymText(b.prev.ym)}의 품목과 단가를 가져왔습니다. 받은 정산서와 수량·단가를 맞춰 본 뒤 저장하세요.</div></div>` : ''}
    <div><div class="card-h" style="padding:0 0 8px;border:0"><h2>정산서</h2><span class="sub">PDF, 엑셀, 워드, 한글, 사진 · 끌어다 놓아도 됩니다</span><div class="spacer"></div>${files0 ? '<label class="btn sm">파일 붙이기<input type="file" multiple data-file hidden accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.xlsx,.xls,.xlsb,.xlsm,.docx,.doc,.hwp,.hwpx"></label>' : ''}</div><div data-files style="display:flex;flex-direction:column;gap:6px"></div></div>
    <div class="scroll-x"><table class="t q-grid"><thead><tr><th></th><th style="min-width:110px">구분</th><th style="min-width:170px">품목·규격</th><th style="min-width:130px">센터</th><th style="min-width:80px">수량</th><th style="min-width:64px">단위</th><th style="min-width:110px">단가</th><th style="min-width:84px">부가세</th><th style="min-width:110px">공급가</th><th style="min-width:110px">지난번 단가</th><th style="min-width:130px">비고</th><th></th></tr></thead><tbody></tbody></table></div>
    <div style="display:flex;flex-wrap:wrap;gap:12px 20px;align-items:flex-start">${edit ? '<button type="button" class="btn sm" data-row>+ 행 추가</button>' : ''}<label class="field" style="flex:1 1 260px">메모<input class="inp" data-memo maxlength="500" value="${esc(b.memo || '')}" ${dis}></label>
      <div style="display:grid;grid-template-columns:auto 150px;gap:6px 14px;align-items:center;margin-left:auto;font-variant-numeric:tabular-nums"><span class="sub">공급가</span><b data-supply style="text-align:right"></b><span class="sub">부가세</span><input class="inp sm num" data-vat inputmode="numeric" aria-label="부가세" title="정산서와 원 단위가 다르면 고쳐 적으세요. 비우면 다시 자동으로 계산합니다" ${dis}><span class="sub">합계</span><b data-total style="text-align:right;font-size:17px"></b></div></div>
    ${dl('fx-cat', b.categories)}${dl('fx-item', b.items)}${dl('fx-unit', b.units)}`, {
    footer: `${edit && b.id ? '<button type="button" class="btn" data-do="del" style="margin-right:auto">삭제</button>' : ''}<button type="button" class="btn" data-close>닫기</button>
      ${edit ? btn('save', '저장') + btn('confirm', '저장하고 확정', 'primary') : ''}
      ${b.can_edit && b.status === 'done' ? btn('release', '확정 풀기') + `<input type="date" class="inp" data-paid value="${today()}" aria-label="지급한 날" style="width:150px">` + btn('paid', '지급 완료', 'primary') : ''}${b.can_edit && b.status === 'paid' ? `<span class="sub" style="align-self:center">${esc(b.paid_on)} 지급</span>` + btn('unpaid', '지급 완료 취소') : ''}`,
    canClose: () => busy ? false : !(dirty || pending.length) || confirm('저장하지 않은 내용이 있습니다. 닫을까요?'),
    onClose: () => { if (changed) reload().catch(fail); },
  });
  m.el.classList.add('xwide');
  const $ = s => m.el.querySelector(s), tbody = $('.q-grid tbody'), vat = $('[data-vat]');
  const key = l => [l.category, l.item, l.center, l.unit].map(v => (v || '').replace(/\s/g, '')).join('|');
  const prev = new Map((b.prev?.lines || []).map(l => [key(l), l]));
  const nums = () => rows.map(l => ({ ...l, price: Number(String(l.price ?? '').replace(/,/g, '')) || 0, qty: String(l.qty ?? '') === '' ? 1 : Number(String(l.qty).replace(/,/g, '')) || 0 }));
  const lastCell = l => { const p = prev.get(key(l)); if (!p || p.price == null) return '<span class="sub">—</span>'; const now = Number(String(l.price ?? '').replace(/,/g, '')); return `${comma(p.price)}${String(l.price ?? '') !== '' && now !== p.price ? `<div class="sub o">${now > p.price ? '+' : '−'}${comma(Math.round(Math.abs(now - p.price) * 100) / 100)}</div>` : ''}`; };
  function sums() {
    const list = nums(), t = total(list);
    list.forEach((l, y) => { const tr = tbody.rows[y]; tr.querySelector('[data-amt]').textContent = won(line(l.price, l.qty, l.tax)[0]); tr.querySelector('[data-last]').innerHTML = lastCell(rows[y]); });
    if (!manual) vat.value = comma(t.vat);
    const v = manual ? Number(vat.value.replace(/,/g, '')) || 0 : t.vat;
    $('[data-supply]').textContent = `${won(t.supply)}원`;
    $('[data-total]').textContent = `${won(t.supply + v)}원`;
  }
  function draw() {
    const inp = (l, k, more = '') => `<input class="inp sm${['qty', 'price'].includes(k) ? ' num' : ''}" data-k="${k}" value="${esc(['qty', 'price'].includes(k) ? comma(l[k]) : l[k])}" autocomplete="off" ${dis} ${more}>`;
    tbody.innerHTML = rows.map((l, y) => `<tr><td class="sub r">${y + 1}</td><td>${inp(l, 'category', 'list="fx-cat" maxlength="30" aria-label="구분"')}</td><td>${inp(l, 'item', 'list="fx-item" maxlength="100" aria-label="품목·규격"')}</td>
      <td><select class="inp sm" data-k="center" aria-label="센터" ${dis}><option value="">회사 공통</option>${[...new Set([...b.centers, ...(l.center ? [l.center] : [])])].map(c => `<option${c === l.center ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></td>
      <td>${inp(l, 'qty', 'inputmode="decimal" aria-label="수량"')}</td><td>${inp(l, 'unit', 'list="fx-unit" maxlength="20" aria-label="단위"')}</td><td>${inp(l, 'price', 'inputmode="decimal" aria-label="단가"')}</td>
      <td><select class="inp sm" data-k="tax" aria-label="부가세" ${dis}>${TAX.map(([k, n]) => `<option value="${k}"${k === (l.tax || 'add') ? ' selected' : ''}>${n}</option>`).join('')}</select></td><td class="r" data-amt></td><td class="r" data-last></td><td>${inp(l, 'note', 'maxlength="200" aria-label="비고"')}</td>
      <td class="act">${edit ? `<button type="button" class="btn sm" data-rm="${y}" aria-label="${y + 1}번째 행 삭제">×</button>` : ''}</td></tr>`).join('');
    sums();
  }
  if (manual) vat.value = comma(b.vat);
  draw();
  const onEdit = e => { const k = e.target.dataset.k; if (!k) return; if (['qty', 'price'].includes(k)) liveComma(e.target); rows[e.target.closest('tr').rowIndex - 1][k] = e.target.value; dirty = true; sums(); };
  tbody.oninput = onEdit;
  tbody.onclick = e => { const x = e.target.closest('[data-rm]'); if (!x) return; rows.splice(Number(x.dataset.rm), 1); if (!rows.length) rows.push({ qty: 1, tax: 'add' }); dirty = true; draw(); };
  $('[data-row]')?.addEventListener('click', () => { const l = rows.at(-1); rows.push({ category: l?.category || '', center: l?.center || '', unit: l?.unit || '', tax: l?.tax || 'add', qty: 1 }); dirty = true; draw(); tbody.rows[rows.length - 1].querySelector('[data-k=item]').focus(); });
  $('[data-memo]').oninput = () => { dirty = true; };
  vat.oninput = () => { liveComma(vat); manual = true; dirty = true; sums(); };
  vat.onchange = () => { if (!vat.value.trim()) { manual = false; sums(); } };

  /* 정산서: 처음 저장하기 전에는 모아 두었다가 저장할 때, 그 뒤에는 고르는 즉시 올림 */
  const box = $('[data-files]');
  const send = list => { const fd = new FormData(); list.forEach(x => fd.append('files[]', x)); return api(`/fixed-costs/${b.id}/files`, { method: 'POST', body: fd }); };
  const drawFiles = () => {
    box.innerHTML = [...b.files.map(x => `<div class="vq-file"><button type="button" class="btn sm" data-open="${x.id}">${x.inline ? '열기' : '내려받기'}</button><span>${esc(x.name)}</span><span class="sub">${size(x.size)}</span>${edit ? `<button type="button" class="btn sm" data-off="${x.id}" aria-label="${esc(x.name)} 삭제">삭제</button>` : ''}</div>`),
      ...pending.map((x, i) => `<div class="vq-file"><span class="pill orange">저장할 때 올라감</span><span>${esc(x.name)}</span><span class="sub">${size(x.size)}</span><button type="button" class="btn sm" data-cancel="${i}">빼기</button></div>`)].join('') || '<span class="sub">붙인 정산서가 없습니다.</span>';
  };
  drawFiles();
  $('[data-file]')?.addEventListener('change', async e => {
    const list = [...e.target.files];
    e.target.value = '';
    if (!list.length) return;
    if (!b.id) { pending.push(...list); drawFiles(); return; }
    busy = true;
    try { b.files = (await send(list)).files; changed = true; toast('정산서를 붙였습니다.'); drawFiles(); } catch (err) { toast(words(err), true); } finally { busy = false; }
  });
  box.onclick = async e => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.cancel) { pending.splice(Number(t.dataset.cancel), 1); drawFiles(); return; }
    const x = b.files.find(y => y.id === Number(t.dataset.open || t.dataset.off));
    if (t.dataset.off) {
      if (!confirm(`${x.name} 파일을 지울까요? 되돌릴 수 없습니다.`)) return;
      try { b.files = (await api(`/fixed-cost-files/${x.id}`, { method: 'DELETE' })).files; changed = true; drawFiles(); } catch (err) { fail(err); }
      return;
    }
    const win = x.inline ? window.open('', '_blank') : null; // 누른 순간에 열어야 팝업으로 막히지 않음
    try { const blob = await (await api(`/fixed-cost-files/${x.id}`, { raw: true })).blob(); if (win) win.location = URL.createObjectURL(blob); else download(blob, x.name); } catch (err) { win?.close(); fail(err); }
  };

  const post = (path, body) => api(`/fixed-costs/${b.id}/${path}`, { method: 'POST', body });
  async function save(confirmIt) {
    const body = { ym: b.ym, partner_id: b.partner_id, version: b.version, lines: rows, vat_manual: manual ? 1 : 0, vat: vat.value, memo: $('[data-memo]').value };
    // 정산서를 먼저 올린 뒤 확정: 파일이 안 올라갔는데 확정되는 일이 없게
    const now = confirmIt && !pending.length;
    const got = await api('/fixed-costs/bill', { method: 'PUT', body: { ...body, confirm: now ? 1 : 0 } });
    Object.assign(b, got); changed = true; dirty = false;
    if (pending.length) {
      b.files = (await send(pending)).files; pending = []; drawFiles();
      if (confirmIt) await post('confirm', { on: 1 });
    }
  }
  const acts = {
    save: [() => save(false), '저장했습니다.'],
    confirm: [() => save(true), '확정했습니다. 손익 관리에 들어갑니다.'],
    release: [() => post('confirm', { on: 0 }), '확정을 풀었습니다.', true],
    paid: [() => { const v = $('[data-paid]').value; if (!v) throw new Error('지급한 날을 골라 주세요.'); return post('paid', { paid_on: v }); }, '지급 완료로 표시했습니다.'],
    unpaid: [() => post('paid', { paid_on: null }), '지급 완료를 취소했습니다.', true],
    del: [() => api(`/fixed-costs/${b.id}`, { method: 'DELETE' }), '지웠습니다.'],
  };
  m.el.querySelectorAll('[data-do]').forEach(t => {
    t.onclick = async () => {
      if (busy) return;
      const [fn, msg, again] = acts[t.dataset.do];
      if (t.dataset.do === 'confirm' && !b.files.length && !pending.length && !confirm('붙인 정산서가 없습니다. 그래도 확정할까요?')) return;
      if (t.dataset.do === 'del' && !confirm(`${b.name}의 ${ymText(b.ym)} 고정비와 붙인 정산서를 지울까요? 되돌릴 수 없습니다.`)) return;
      busy = true;
      const all = [...m.el.querySelectorAll('[data-do]')];
      all.forEach(x => { x.disabled = true; });
      try {
        await fn();
        busy = false; dirty = false; changed = false;
        m.close();
        await reload(msg);
        if (again) reopen(b.partner_id);
      } catch (e) { toast(words(e), true); } finally { busy = false; all.forEach(x => { x.disabled = false; }); }
    };
  });
}

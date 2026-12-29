// 비품 관리 (12-28 사용자): 비품구매 품목의 센터별 재고. 도착하면 저절로 들어오고, 사용·이동·폐기·실사를 여기서 적음
import { api, can, esc, fail, formData, icon, md, modal, num, options, showErrors, toast, today } from '../core.js';
import { isMobile } from '../mobile.js';
import { CATEGORIES } from '../supply-parts.js';
import { download, makeStyledBook } from '../xlsx.js';

const f = { center: '', q: '', short: false };
const KIND = { arrive: ['도착', 'green'], use: ['사용', ''], drop: ['폐기', 'orange'], out: ['보냄', 'navy'], in: ['받음', 'navy'], count: ['실사', 'violet'] };
const day = s => s ? md(`${s} 00:00:00`) : '';
const sign = n => `${n > 0 ? '+' : ''}${num(n)}`;
const named = list => list.map(x => ({ id: x, name: x }));
const FOOT = label => `<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-ok>${label}</button>`;

export async function render(page, actions) {
  const manage = can('supply.manage');
  let r = await api('/supplies/stock');
  actions.innerHTML = `${manage ? '<button type="button" class="btn" data-cats>품목 카테고리</button>' : ''}${isMobile() ? '' : `<button type="button" class="btn" data-excel>${icon.down}엑셀</button>`}${manage ? '<button type="button" class="btn primary" data-count>재고 실사</button>' : ''}`;
  const on = (sel, fn) => actions.querySelector(sel)?.addEventListener('click', fn);
  on('[data-cats]', () => categoryModal(r.options, reload));
  on('[data-count]', () => count());
  on('[data-excel]', excel);
  page.innerHTML = `<div class="filters${isMobile() ? ' m-filters' : ''}"><div class="${isMobile() ? 'grid g2' : 'filters'}"><label class="field inline">센터<select class="inp sm" name="center"></select></label>
      <label class="field inline">찾기<input type="search" class="inp sm" name="q" placeholder="품목" value="${esc(f.q)}"></label></div><label class="ck"><input type="checkbox" data-short${f.short ? ' checked' : ''}> 부족한 것만</label></div><div data-list style="display:flex;flex-direction:column;gap:12px"></div>`;
  const box = page.querySelector('[data-list]');
  page.querySelectorAll('.filters [name]').forEach(el => el.addEventListener('input', () => { f[el.name] = el.value; draw(); }));

  page.querySelector('[data-short]').onchange = e => { f.short = e.target.checked; draw(); };

  async function reload(msg) { if (msg) toast(msg); try { r = await api('/supplies/stock'); draw(); } catch (e) { fail(e); } }
  const centers = () => [...new Set([...r.centers, ...r.items.map(x => x.center)])];
  const shown = () => { const w = f.q.replace(/\s/g, '').toLowerCase(); return r.items.filter(x => (!f.center || x.center === f.center) && (!f.short || x.short) && x.item.replace(/\s/g, '').toLowerCase().includes(w)); };

  function draw() {
    const sel = page.querySelector('[name=center]');
    if (f.center && !centers().includes(f.center)) f.center = '';
    sel.innerHTML = options(named(centers()), f.center, { empty: '전체' });
    const list = shown(), none = r.options.filter(o => o.active && !o.category).length, goods = r.options.some(o => o.category === 'goods');
    const stock = x => `<b${x.stock < 0 ? ' class="o" style="color:var(--orange)"' : ''}>${num(x.stock)}</b>`;
    const counted = x => x.counted_on ? `${day(x.counted_on)}${x.diff ? ` <span class="sub o">오차 ${sign(x.diff)}</span>` : ' <span class="sub">맞음</span>'}` : '<span class="sub">아직 안 함</span>';
    const warn = x => x.stock < 0 ? '<div class="sub o">받은 것보다 많이 나갔습니다. 실사해 주세요.</div>' : '';
    const lack = r.items.filter(x => x.short && (!f.center || x.center === f.center));
    const min = x => x.min == null ? (manage ? '<button type="button" class="btn link sm" data-min>정하기</button>' : '<span class="sub">-</span>')
      : `${manage ? `<button type="button" class="btn link sm" data-min>${num(x.min)}</button>` : num(x.min)}${x.short ? `<div class="sub o">${num(x.short)}개 부족</div>` : ''}${x.coming ? `<div class="sub">오는 중 ${num(x.coming)}</div>` : ''}`;
    box.innerHTML = `${lack.length ? `<div class="notice" style="flex-wrap:wrap;align-items:center"><span><b>최소 재고보다 모자란 비품 ${lack.length}개</b> ${esc(lack.slice(0, 4).map(x => `${x.center} ${x.item}`).join(', '))}${lack.length > 4 ? ' 외' : ''}</span><button type="button" class="btn sm" data-ask>부족한 만큼 구매 요청</button></div>` : ''}${none && manage ? `<div class="notice" style="flex-wrap:wrap"><span>카테고리를 고르지 않은 품목이 ${none}개 있습니다. 비품구매로 고른 품목만 재고에 나옵니다.</span><button type="button" class="btn sm" data-cats2>카테고리 고르기</button></div>` : ''}
      ${!list.length ? `<section class="card"><div class="empty">${r.items.length ? '이 조건의 비품이 없습니다.' : goods ? '아직 재고가 없습니다. 비품이 도착하면 저절로 들어옵니다. 이미 갖고 있는 비품은 [재고 실사]에서 수량을 적어 주세요.' : '재고를 관리하는 품목이 없습니다. 품목의 카테고리를 비품구매로 고르면 여기에 나옵니다.'}</div></section>`
      : isMobile() ? `<div class="m-list">${list.map(x => `<div class="m-card" data-i="${r.items.indexOf(x)}"><span class="m-row"><b class="m-cust">${esc(x.item)}</b><span>${stock(x)}개</span></span><span class="sub">${esc(x.center)}${x.last_in ? ` · ${day(x.last_in)} 입고` : ''}</span><span>실사 ${counted(x)}</span><span>최소 ${min(x)}</span>${warn(x)}<span class="m-row"><button type="button" class="btn sm" data-log>내역</button><button type="button" class="btn sm" data-move>사용·이동</button></span></div>`).join('')}</div>`
      : `<section class="card"><div class="card-h"><span class="sub">줄을 누르면 입출고 내역이 나옵니다. 구매한 비품이 도착하면 재고에 저절로 들어옵니다.</span></div><div class="scroll-x"><table class="t"><thead><tr><th>품목</th><th>센터</th><th class="r">재고</th><th class="r">최소 재고</th><th class="r">최근 30일 사용</th><th>마지막 입고</th><th>마지막 실사</th><th></th></tr></thead><tbody>
        ${list.map(x => `<tr class="click" data-i="${r.items.indexOf(x)}"><td><b>${esc(x.item)}</b>${warn(x)}</td><td>${esc(x.center)}</td><td class="r">${stock(x)}</td><td class="r">${min(x)}</td><td class="r">${x.used ? num(x.used) : '<span class="sub">-</span>'}</td><td>${day(x.last_in) || '<span class="sub">-</span>'}</td><td>${counted(x)}</td><td class="r"><button type="button" class="btn sm" data-move>사용·이동</button></td></tr>`).join('')}</tbody></table></div></section>`}`;
    box.querySelector('[data-cats2]')?.addEventListener('click', () => categoryModal(r.options, reload));
    box.querySelectorAll('[data-i]').forEach(el => { const x = r.items[el.dataset.i]; el.onclick = e => { if (e.target.closest('[data-move]')) move(x); else if (e.target.closest('[data-min]')) minimum(x); else log(x); }; });
    box.querySelector('[data-ask]')?.addEventListener('click', () => ask(lack));
  }

  // ───────── 최소 재고와 부족한 만큼 구매 요청 (12-29) ─────────
  function minimum(x) {
    const m = modal(`${x.item} 최소 재고`, `<form style="display:contents"><span class="sub">${esc(x.center)} · 지금 재고 ${num(x.stock)}개${x.used ? ` · 최근 30일에 ${num(x.used)}개 사용` : ''}</span>
      <label class="field">최소 재고<input class="inp num" name="qty" inputmode="numeric" autocomplete="off" value="${x.min ?? ''}"></label><span class="sub">재고가 이보다 적어지면 부족으로 표시합니다. 비우면 표시하지 않습니다.</span></form>`, { footer: FOOT('저장') });
    const form = m.el.querySelector('form'), ok = m.el.querySelector('[data-ok]');
    form.elements.qty.focus();
    const go = async () => {
      if (ok.disabled) return;
      ok.disabled = true;
      try { await api('/supplies/stock/minimum', { method: 'POST', body: { item: x.item, center: x.center, qty: form.elements.qty.value } }); m.close(); await reload('저장했습니다.'); } catch (e) { showErrors(form, e); }
      ok.disabled = false;
    };
    ok.onclick = go; form.onsubmit = e => { e.preventDefault(); go(); };
  }
  function ask(list) {
    const m = modal('부족한 비품 구매 요청', `<span class="sub">최소 재고까지 모자란 수량입니다. 묶음으로 사면 수량을 고치세요. 0으로 두면 요청하지 않습니다. 청구처는 당사 부담으로 들어가고, 비품 구매 화면에서 고칠 수 있습니다.</span>
      <div class="scroll-x"><table class="t"><thead><tr><th>센터</th><th>품목</th><th class="r">재고</th><th class="r">최소</th><th class="r">요청 수량</th></tr></thead><tbody>${list.map((x, i) => `<tr><td>${esc(x.center)}</td><td>${esc(x.item)}</td><td class="r">${num(x.stock)}</td><td class="r">${num(x.min)}</td><td class="r"><input class="inp sm num" data-q="${i}" inputmode="numeric" value="${x.short}" aria-label="${esc(x.item)} 요청 수량" style="width:84px;text-align:right"></td></tr>`).join('')}</tbody></table></div>`, { footer: FOOT('구매 요청') });
    const ok = m.el.querySelector('[data-ok]');
    ok.onclick = async () => {
      const by = new Map();
      m.el.querySelectorAll('[data-q]').forEach(el => { const x = list[el.dataset.q], qty = Number(el.value.replace(/\D/g, '')); if (qty) by.set(x.center, [...(by.get(x.center) || []), { item: x.item, qty, note: `최소 재고 ${x.min}개 맞춤` }]); });
      if (!by.size) return toast('요청할 수량이 없습니다.', true);
      ok.disabled = true;
      try {
        for (const [center, lines] of by) {
          for (let i = 0; i < lines.length; i += 30) await api('/supplies', { method: 'POST', body: { asked_on: today(), center, lines: lines.slice(i, i + 30) } });
        }
        m.close(); window.dispatchEvent(new Event('bp:supplies')); await reload('구매를 요청했습니다. 비품 구매 화면에서 확인할 수 있습니다.');
      } catch (e) { fail(e); ok.disabled = false; reload(); }
    };
  }

  // ───────── 사용·이동·폐기 ─────────
  function move(x) {
    let kind = 'use';
    const to = r.centers.filter(c => c !== x.center), KINDS = { use: '사용', ...(to.length ? { move: '다른 센터로' } : {}), drop: '폐기' };
    const m = modal(`${x.item} 사용·이동`, `<form style="display:contents"><span class="sub">${esc(x.center)} · 지금 재고 <b>${num(x.stock)}개</b></span>
      <div class="seg" role="group" aria-label="종류" style="align-self:flex-start">${Object.entries(KINDS).map(([k, l]) => `<button type="button" data-k="${k}">${l}</button>`).join('')}</div>
      <div class="grid g2"><label class="field">수량<input class="inp num" name="qty" inputmode="numeric" autocomplete="off"></label><label class="field">날짜<input type="date" class="inp" name="on_date" max="${today()}" value="${today()}"></label></div>
      <label class="field" data-to>받을 센터<select class="inp" name="to_center">${options(named(to), to.length === 1 ? to[0] : '', { empty: '선택' })}</select></label>
      <label class="field"><span data-note></span><input class="inp" name="note" maxlength="200"></label></form>`, { footer: FOOT('저장') });
    const form = m.el.querySelector('form'), ok = m.el.querySelector('[data-ok]');
    const show = () => {
      m.el.querySelectorAll('[data-k]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.k === kind)));
      m.el.querySelector('[data-to]').hidden = kind !== 'move';
      m.el.querySelector('[data-note]').textContent = kind === 'drop' ? '버린 이유' : '비고 (안 적어도 됨)';
    };
    m.el.querySelectorAll('[data-k]').forEach(b => { b.onclick = () => { kind = b.dataset.k; show(); }; });
    show(); form.elements.qty.focus();
    const go = async () => {
      if (ok.disabled) return;
      ok.disabled = true;
      try { await api('/supplies/stock/move', { method: 'POST', body: { ...formData(form), kind, item: x.item, center: x.center } }); m.close(); await reload('저장했습니다.'); } catch (e) { showErrors(form, e); }
      ok.disabled = false;
    };
    ok.onclick = go; form.onsubmit = e => { e.preventDefault(); go(); };
  }

  // ───────── 실사 ─────────
  function count() {
    const goods = [...new Set([...r.options.filter(o => o.active && o.category === 'goods').map(o => o.name), ...r.items.map(x => x.item)])].sort((a, b) => a.localeCompare(b, 'ko'));
    if (!goods.length) return toast('재고를 관리하는 품목이 없습니다. 먼저 [품목 카테고리]에서 비품구매를 골라 주세요.', true);
    let center = f.center || (centers().length === 1 ? centers()[0] : '');
    const m = modal('재고 실사', `<form style="display:contents"><label class="field">센터<select class="inp" name="center">${options(named(centers()), center, { empty: '선택' })}</select></label>
      <span class="sub">실제로 센 수량만 적으세요. 비워 둔 품목은 그대로 둡니다. 저장하면 재고가 적은 수량으로 바뀌고 오차가 남습니다.</span><div data-rows></div>
      <label class="field">비고 (안 적어도 됨)<input class="inp" name="note" maxlength="200" placeholder="예: 12월 말 정기 실사"></label></form>`, { footer: FOOT('실사 저장') });
    const form = m.el.querySelector('form'), ok = m.el.querySelector('[data-ok]'), rows = m.el.querySelector('[data-rows]');
    const book = item => r.items.find(x => x.item === item && x.center === center)?.stock ?? 0;
    const list = () => {
      ok.disabled = !center;
      rows.innerHTML = center ? `<div class="scroll-x"><table class="t"><thead><tr><th>품목</th><th class="r">장부</th><th class="r">실제</th><th class="r">오차</th></tr></thead><tbody>${goods.map((g, i) => `<tr><td>${esc(g)}</td><td class="r">${num(book(g))}</td><td class="r"><input class="inp sm num" data-g="${i}" inputmode="numeric" autocomplete="off" aria-label="${esc(g)} 실제 수량" style="width:84px;text-align:right"></td><td class="r" data-d></td></tr>`).join('')}</tbody></table></div>` : '';
      rows.querySelectorAll('[data-g]').forEach(el => { el.oninput = () => {
        el.value = el.value.replace(/\D/g, '');
        const gap = el.value === '' ? null : Number(el.value) - book(goods[el.dataset.g]);
        el.closest('tr').querySelector('[data-d]').innerHTML = gap == null ? '' : gap ? `<span style="color:var(--orange)">${sign(gap)}</span>` : '맞음';
      }; });
    };
    form.elements.center.onchange = e => { center = e.target.value; list(); };
    list();
    const go = async () => {
      if (ok.disabled) return;
      const counts = [...rows.querySelectorAll('[data-g]')].filter(el => el.value !== '').map(el => ({ item: goods[el.dataset.g], qty: el.value, book: book(goods[el.dataset.g]) }));
      if (!counts.length) return toast('실제로 센 수량을 하나 이상 적어 주세요.', true);
      ok.disabled = true;
      try { const got = await api('/supplies/stock/count', { method: 'POST', body: { center, note: form.elements.note.value, counts } }); m.close(); await reload(`${got.count}개 품목을 실사했습니다. ${got.diff ? `${got.diff}개 품목에 오차가 있습니다.` : '모두 맞습니다.'}`); } catch (e) { fail(e); if (e.status === 409) reload(); }
      ok.disabled = false;
    };
    ok.onclick = go; form.onsubmit = e => { e.preventDefault(); go(); };
  }

  // ───────── 내역 ─────────
  const what = l => l.kind === 'count' ? `장부 ${num(l.counted - l.delta)} → 실제 ${num(l.counted)}` : l.kind === 'out' ? `${l.other || ''}(으)로` : l.kind === 'in' ? `${l.other || ''}에서` : '';
  async function log(x) {
    let got;
    try { got = await api('/supplies/stock/log', { query: { item: x.item, center: x.center } }); } catch (e) { fail(e); return; }
    const m = modal(`${x.item} 입출고 내역`, `<span class="sub">${esc(x.center)} · 지금 재고 <b>${num(x.stock)}개</b></span>
      <div class="scroll-x"><table class="t"><thead><tr><th>날짜</th><th>구분</th><th class="r">수량</th><th>내용</th><th></th></tr></thead><tbody>${got.items.map(l => `<tr><td>${day(l.on)}</td><td><span class="pill ${KIND[l.kind][1]}">${KIND[l.kind][0]}</span></td><td class="r">${l.kind === 'count' ? (l.delta ? `<span style="color:var(--orange)">${sign(l.delta)}</span>` : '맞음') : sign(l.delta)}</td>
        <td class="wrap">${esc(what(l))}<div class="sub">${esc([l.by, l.note].filter(Boolean).join(' · '))}</div></td><td class="r">${l.can_cancel ? `<button type="button" class="btn sm" data-del="${l.id}">취소</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="5"><div class="empty">내역이 없습니다.</div></td></tr>'}</tbody></table></div>`,
    { footer: '<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-go>사용·이동</button>' });
    m.el.querySelector('[data-go]').onclick = () => { m.close(); move(x); };
    m.el.querySelectorAll('[data-del]').forEach(b => { b.onclick = async () => {
      if (!confirm('이 기록을 취소할까요? 재고가 그만큼 되돌아갑니다.')) return;
      b.disabled = true;
      try { await api(`/supplies/stock/moves/${b.dataset.del}`, { method: 'DELETE' }); m.close(); await reload('기록을 취소했습니다.'); } catch (e) { fail(e); b.disabled = false; }
    }; });
  }

  async function excel() {
    let got;
    try { got = await api('/supplies/stock/log', { query: { center: f.center } }); } catch (e) { fail(e); return; }
    const h = v => ({ v, s: 'head' }), c = v => ({ v, s: 'cell' }), n = v => ({ v, s: 'num' }), list = shown(), items = new Set(list.map(x => x.item));
    if (!list.length) return toast('내려받을 줄이 없습니다.', true);
    download(makeStyledBook([
      { sheet: '재고', widths: [20, 14, 10, 10, 8, 14, 13, 13, 10], rows: [['품목', '센터', '재고', '최소 재고', '부족', '최근 30일 사용', '마지막 입고', '마지막 실사', '실사 오차'].map(h), ...list.map(x => [c(x.item), c(x.center), n(x.stock), n(x.min), n(x.short || null), n(x.used), c(x.last_in), c(x.counted_on), n(x.diff)])] },
      { sheet: '입출고 내역', widths: [12, 20, 14, 9, 10, 26, 12, 30], landscape: true, rows: [['날짜', '품목', '센터', '구분', '수량', '내용', '적은 사람', '비고'].map(h), ...got.items.filter(l => items.has(l.item)).map(l => [c(l.on), c(l.item), c(l.center), c(KIND[l.kind][0]), n(l.delta), c(what(l)), c(l.by), c(l.note)])] },
    ]), `비품재고_${f.center || '전체'}_${today()}.xlsx`);
  }

  draw();
}

/** 품목마다 카테고리를 한 번에 고르기 */
function categoryModal(list, onDone) {
  const items = [...list].filter(o => o.active).sort((a, b) => (a.category ? 1 : 0) - (b.category ? 1 : 0) || a.name.localeCompare(b.name, 'ko'));
  const m = modal('품목 카테고리', `<span class="sub">비품구매로 고른 품목만 재고를 관리합니다. 품목 추가와 이름 바꾸기는 비품 구매의 [품목·센터]에서 합니다.</span>
    <div style="display:flex;flex-direction:column;gap:8px">${items.map(o => `<label class="m-row"><span class="m-grow">${esc(o.name)}</span><select class="inp sm" data-id="${o.id}" style="width:150px;flex:none">${options(CATEGORIES, o.category, { empty: '미분류' })}</select></label>`).join('') || '<div class="empty">품목이 없습니다.</div>'}</div>`, { footer: FOOT('저장') });
  const ok = m.el.querySelector('[data-ok]');
  ok.onclick = async () => {
    const changed = [...m.el.querySelectorAll('select[data-id]')].map(s => ({ id: Number(s.dataset.id), category: s.value })).filter(x => (items.find(o => o.id === x.id).category || '') !== x.category);
    if (!changed.length) { m.close(); return; }
    ok.disabled = true;
    try { await api('/supplies/categories', { method: 'POST', body: { items: changed } }); m.close(); await onDone(`${changed.length}개 품목의 카테고리를 저장했습니다.`); } catch (e) { fail(e); ok.disabled = false; }
  };
}

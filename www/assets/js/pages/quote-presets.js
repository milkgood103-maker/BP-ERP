// 견적 기준 (엑셀 "마스터" 시트): 견적 작성에서 불러 쓰는 제목·운영 비고·기준 단가
import { api, can, esc, fail, formData, icon, modal, toast, won } from '../core.js';

const NOTE = {
  title: '견적 등록의 제목 목록에 먼저 나옵니다. 이미 쓴 제목도 목록에 함께 나옵니다.', remark: '항목별 운영 비고에서 체크해 넣습니다.',
  handling: '입출고비에서 [기준 불러오기]로 넣습니다.', delivery: '배송구분에 따른 청구율에서 [기준 불러오기]로 넣습니다.',
  extra: '양중비외 실비에서 [기준 불러오기]로 넣습니다.', as: 'AS 운영비에서 [기준 불러오기]로 넣습니다.',
  pallet: '보관비를 적을 때 직원이 보는 평수·보관료 환산표입니다.', parcel: '견적 택배비에 세변합을 적으면 그 크기까지의 공급가액이 자동으로 들어갑니다. 롯데의 운임타입은 구간(60 미만 S, 80 미만 A …)대로 채워지고, 다른 택배사는 직접 적습니다. 집화수수료 = (부가합계 − 제외금액) × 수수료율, 택배원가 = (부가합계 − 집화수수료) ÷ 1.1입니다.',
};
/** 택배 원가를 적는 동안 보여 주는 계산. 저장된 줄의 계산은 PresetController::parcelAmounts. 식을 바꾸면 두 곳을 함께 */
const toWon = v => Math.round(Math.round(v * 1e6) / 1e6); // 163.5 가 163.4999… 로 계산되는 소수 오차를 지우고 원 단위로 (서버와 같게)
const parcelAmounts = (total, deduct, rate) => { const fee = Math.max(0, total - deduct) * rate / 100; return { fee: toWon(fee), cost: toWon((total - fee) / 1.1) }; };
const FREE = ['title', 'remark']; // 금액이 없는 기준은 견적 등록 권한만 있으면 고침

export async function render(page, actions) {
  const meta = await api('/quotes/meta');
  const canKind = k => can('quote.edit') && (FREE.includes(k) || can('quote.cost'));
  const label = Object.fromEntries(meta.sections.map(s => [s.key, s.label]));
  const again = () => render(page, actions);
  actions.innerHTML = (can('quote.edit') ? '<button type="button" class="btn" data-kinds>묶음 순서</button>' : '') + (can('quote.edit') && can('quote.cost') ? '<button type="button" class="btn" data-import>엑셀 정리 파일 넣기</button><input type="file" accept=".json,application/json" data-file hidden>' : '');
  actions.querySelector('[data-kinds]')?.addEventListener('click', () => reorder('묶음 순서', '이 화면에 나오는 묶음의 위아래 순서입니다.', meta.preset_kinds.map(k => [k.key, k.label]), kinds => ({ kinds }), again));
  const file = actions.querySelector('[data-file]');
  actions.querySelector('[data-import]')?.addEventListener('click', () => file.click());
  file?.addEventListener('change', async () => {
    try {
      let data;
      try { data = JSON.parse(await file.files[0].text()); } catch { throw new Error('견적 정리 파일(.json)이 아닙니다.'); }
      const count = Object.values(data.presets || {}).reduce((a, b) => a + (b?.length || 0), 0);
      if (!confirm(`기준 ${count}개와 견적 ${data.quotes?.length || 0}건을 넣을까요? 이미 있는 것은 건너뜁니다.`)) return;
      const r = await api('/quotes/import', { method: 'POST', body: data });
      toast(`기준 ${r.presets}개, 견적 ${r.quotes}건을 넣었습니다.${r.skipped ? ` (이미 있어 건너뜀 ${r.skipped})` : ''}`); again();
    } catch (e) { toast(Object.values(e.fields || {}).join(' ') || e.message, true); } finally { file.value = ''; }
  });
  const cell = (c, v) => v == null || v === '' ? '' : c.type === 'section' ? esc(label[v] || v) : c.type === 'pct' ? `${v}%` : typeof v === 'number' ? (Number.isInteger(v) ? won(v) : v) : esc(v);
  const left = c => c.type === 'text' || c.type === 'section';
  page.innerHTML = meta.preset_kinds.map(k => {
    const list = meta.presets[k.key] || [], ed = canKind(k.key);
    return `<section class="card"><div class="card-h"><div style="flex:1"><h2>${esc(k.label)}</h2><span class="sub">${NOTE[k.key] || ''}</span></div>${ed && k.key === 'parcel' && list.length ? '<button type="button" class="btn sm" data-rate>수수료율 한 번에 넣기</button>' : ''}${ed && list.length > 1 ? `<button type="button" class="btn sm" data-order="${k.key}">순서 바꾸기</button>` : ''}${ed ? `<button type="button" class="btn sm" data-new="${k.key}">${icon.plus}추가</button>` : ''}</div>
      ${list.length ? `<div class="scroll-x"><table class="t"><thead><tr>${k.cols.map(c => `<th class="${left(c) ? '' : 'r'}">${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${list.map(r => `<tr class="${ed ? 'click' : ''}" ${ed ? `data-e="${k.key}|${r.id}" tabindex="0"` : ''}>${k.cols.map(c => `<td class="${left(c) ? 'wrap' : 'r'}">${cell(c, r[c.key])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<div class="empty">등록된 기준이 없습니다.</div>'}</section>`;
  }).join('');
  page.querySelectorAll('[data-new]').forEach(b => b.onclick = () => edit(b.dataset.new, {}));
  page.querySelectorAll('[data-order]').forEach(b => b.onclick = () => {
    const k = meta.preset_kinds.find(x => x.key === b.dataset.order);
    reorder(`${k.label} 순서`, k.key === 'pallet' ? '보관비의 팔레트 환산표에도 이 순서로 나옵니다.' : k.key === 'parcel' ? '맨 위 줄의 택배사가 견적 택배비에 먼저 들어갑니다.' : '견적 등록에서 고를 때도 이 순서로 나옵니다.',
      meta.presets[k.key].map(r => [r.id, k.cols.map(c => cell(c, r[c.key])).filter(Boolean).join(' · ')]), ids => ({ kind: k.key, ids }), again);
  });
  page.querySelector('[data-rate]')?.addEventListener('click', () => {
    const list = meta.presets.parcel, couriers = [...new Set(list.map(r => r.courier))];
    const m = modal('집화수수료율 한 번에 넣기', `<form class="grid g2" data-f><label class="field">택배사<select class="inp" name="courier">${couriers.map(c => `<option>${esc(c)}</option>`).join('')}</select></label>
      <label class="field">집화수수료율 (%)<input class="inp num" name="rate" data-t="pct" inputmode="decimal"></label>
      <label class="field">수수료 제외금액<input class="inp num" name="deduct" data-t="num" inputmode="numeric"></label><button hidden></button></form><p class="sub" style="margin:0">집화수수료 = (부가합계 − 제외금액) × 수수료율</p><p class="sub" style="margin:0" data-n></p>`,
    { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>넣기</button>' });
    const f = m.el.querySelector('[data-f]'), ok = m.el.querySelector('[data-ok]');
    const note = () => { const mine = list.filter(r => r.courier === f.elements.courier.value), had = mine.filter(r => r.rate != null).length; m.el.querySelector('[data-n]').textContent = `${mine.length}행에 넣습니다.${had ? ` 이미 적은 ${had}행도 바뀝니다.` : ''} 수수료율을 비우고 누르면 지웁니다.`; };
    const pick = () => { f.elements.deduct.value = comma(list.find(r => r.courier === f.elements.courier.value).deduct); note(); };
    bindAmount(f.elements.rate); bindAmount(f.elements.deduct); f.elements.courier.onchange = pick; pick();
    f.onsubmit = e => { e.preventDefault(); ok.click(); };
    ok.onclick = async () => {
      if (ok.disabled) return;
      ok.disabled = true;
      try { const r = await api('/quotes/parcel-rate', { method: 'PUT', body: plain(formData(f), f) }); m.close(); toast(r.rows ? `${r.rows}행을 바꿨습니다.` : '이미 같은 수수료율입니다.'); again(); } catch (e) { toast(Object.values(e.fields || {}).join(' ') || e.message, true); ok.disabled = false; }
    };
  });
  page.querySelectorAll('[data-e]').forEach(tr => {
    tr.onclick = () => { const [k, id] = tr.dataset.e.split('|'); edit(k, meta.presets[k].find(r => String(r.id) === id)); };
    tr.onkeydown = e => { if (e.key === 'Enter') tr.onclick(); };
  });

  function edit(kind, r) {
    const k = meta.preset_kinds.find(x => x.key === kind);
    const m = modal(`${k.label} ${r.id ? '수정' : '추가'}`, `<form class="grid g2" data-f>${k.cols.map(c => c.type === 'section'
      ? `<label class="field">${esc(c.label)}<select class="inp" name="${c.key}">${meta.sections.map(s => `<option value="${s.key}"${r[c.key] === s.key ? ' selected' : ''}>${esc(s.label)}</option>`).join('')}</select></label>`
      : `<label class="field"${c.key === 'text' || c.key === 'apply' || c.key === 'detail' ? ' style="grid-column:1/-1"' : ''}>${esc(c.label)}${c.type === 'pct'
        ? `<span style="position:relative;display:block"><input class="inp num" name="${c.key}" data-t="pct" inputmode="decimal" style="padding-right:26px" value="${esc(r[c.key] ?? '')}"><span style="position:absolute;right:10px;top:50%;transform:translateY(-50%);color:var(--muted,#6b7280);pointer-events:none">%</span></span>`
        : `<input class="inp${c.type === 'text' ? '' : ' num'}" name="${c.key}"${c.type === 'text' ? '' : ` data-t="${c.type}"`} value="${esc(c.type === 'text' ? r[c.key] ?? '' : comma(r[c.key]))}">`}</label>`).join('')}<button hidden></button></form>`,
    { footer: `${r.id ? '<button type="button" class="btn" data-del style="margin-right:auto">삭제</button>' : ''}<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>` });
    const f = m.el.querySelector('[data-f]'), ok = m.el.querySelector('[data-ok]');
    f.querySelectorAll('[data-t]').forEach(bindAmount);
    if (kind === 'parcel') { // 세변합을 적으면 롯데 운임타입이 따라 들어감. 직접 고친 타입은 그대로 (12-24 사용자)
      const x = f.elements, type = () => {
        const size = Number(x.size.value.replace(/,/g, '')), { under, max } = meta.lotte_types;
        return size > 0 && /롯데(택배|글로벌로지스)/.test(x.courier.value.replace(/\s/g, '')) ? (under.find(([cm]) => size <= cm) || [0, max])[1] : '';
      };
      let was = type();
      if (x.deduct.value === '') x.deduct.value = comma(meta.parcel_deduct);
      // 부가합계와 공급가액은 어느 쪽을 적어도 다른 쪽이 채워지고, 수수료와 택배원가는 계산만 보여 줌
      const num = i => i.value.trim() === '' ? null : Number(i.value.replace(/,/g, ''));
      for (const i of [x.fee, x.cost]) { i.readOnly = true; i.tabIndex = -1; i.style.background = 'var(--bg)'; }
      f.addEventListener('input', e => {
        if (e.target === x.total) x.supply.value = num(x.total) == null ? '' : comma(Math.round(num(x.total) / 1.1));
        else if (e.target === x.supply) x.total.value = num(x.supply) == null ? '' : comma(Math.round(num(x.supply) * 1.1));
        else if (e.target !== x.rate && e.target !== x.deduct) return;
        const t = num(x.total), a = t == null ? null : parcelAmounts(t, num(x.deduct) ?? meta.parcel_deduct, num(x.rate) || 0);
        x.fee.value = a && num(x.rate) != null ? comma(a.fee) : ''; x.cost.value = a ? comma(a.cost) : '';
      });
      f.addEventListener('input', e => { if (e.target === x.type) return; const now = type(); if (x.type.value.trim() === was) x.type.value = now; was = now; });
    }
    f.onsubmit = e => { e.preventDefault(); ok.click(); };
    ok.onclick = async () => {
      if (ok.disabled) return;
      ok.disabled = true;
      try {
        await api(r.id ? `/quotes/presets/${r.id}` : '/quotes/presets', { method: r.id ? 'PUT' : 'POST', body: { preset: kind, data: plain(formData(f), f) } });
        m.close(); toast('저장했습니다.'); again();
      } catch (e) { toast(Object.values(e.fields || {}).join(' ') || e.message, true); ok.disabled = false; }
    };
    m.el.querySelector('[data-del]')?.addEventListener('click', async () => {
      if (!confirm('이 기준을 지울까요? 이미 만든 견적은 바뀌지 않습니다.')) return;
      try { await api(`/quotes/presets/${r.id}`, { method: 'DELETE' }); m.close(); toast('지웠습니다.'); again(); } catch (e) { fail(e); }
    });
  }
}


/** 나열 순서 창 (12-29 사용자): 손잡이를 끌거나, 번호를 적거나, ▲▼. items 는 [값, 화면에 보일 HTML] */
function reorder(title, note, items, body, done) {
  const m = modal(title, `<p class="sub" style="margin:0 0 8px">${note} 왼쪽 손잡이를 끌거나 번호를 적어 옮깁니다.</p><ol class="sorter">${items.map(([v, html], i) => `<li data-i="${i}"><span class="grip" title="끌어서 옮기기">⠿</span><input class="inp num" inputmode="numeric" aria-label="순서"><span class="tx">${html}</span><button type="button" class="btn sm" data-up aria-label="위로">▲</button><button type="button" class="btn sm" data-down aria-label="아래로">▼</button></li>`).join('')}</ol>`,
    { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
  const ol = m.el.querySelector('.sorter'), ok = m.el.querySelector('[data-ok]');
  const number = () => [...ol.children].forEach((li, i) => { li.querySelector('input').value = i + 1; li.querySelector('[data-up]').disabled = !i; li.querySelector('[data-down]').disabled = i === ol.children.length - 1; });
  const move = (li, to) => { const rest = [...ol.children].filter(x => x !== li); ol.insertBefore(li, rest[Math.max(0, to)] || null); number(); li.scrollIntoView({ block: 'nearest' }); };
  number();
  for (const li of ol.children) {
    const at = () => [...ol.children].indexOf(li), inp = li.querySelector('input');
    for (const [sel, d] of [['[data-up]', -1], ['[data-down]', 1]]) {
      const b = li.querySelector(sel);
      b.onclick = () => { move(li, at() + d); (b.disabled ? inp : b).focus(); };
    }
    inp.onfocus = () => inp.select();
    inp.onchange = () => { const to = parseInt(inp.value, 10); if (to > 0) move(li, to - 1); else number(); };
    inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); inp.onchange(); inp.select(); } };
    li.querySelector('.grip').onpointerdown = e => {
      if (e.button) return;
      e.preventDefault();
      let y = e.clientY, on = true;
      li.classList.add('drag');
      // 줄을 옮기면 pointer capture 가 풀리므로 window 에서 받음
      const go = ev => { y = ev.clientY; }, end = () => { on = false; li.classList.remove('drag'); number(); window.removeEventListener('pointermove', go); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end); };
      window.addEventListener('pointermove', go); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
      // 목록 끝 가까이에 대고 있으면 저절로 넘어감
      const step = () => {
        if (!on || !li.isConnected) return;
        const r = ol.getBoundingClientRect();
        if (y < r.top + 36) ol.scrollTop -= 10; else if (y > r.bottom - 36) ol.scrollTop += 10;
        const next = [...ol.children].find(x => { if (x === li) return false; const b = x.getBoundingClientRect(); return y < b.top + b.height / 2; }) || null;
        if (next !== li.nextElementSibling) { ol.insertBefore(li, next); number(); }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    };
  }
  ok.onclick = async () => {
    if (ok.disabled) return;
    ok.disabled = true;
    try { await api('/quotes/preset-order', { method: 'PUT', body: body([...ol.children].map(li => items[li.dataset.i][0])) }); m.close(); toast('순서를 저장했습니다.'); done(); } catch (e) { toast(Object.values(e.fields || {}).join(' ') || e.message, true); ok.disabled = false; }
  };
}

// 금액 칸: 적는 동안 회계 표시(1,250,000). 글자도 되는 칸(any)은 숫자일 때만. 청구율 칸은 숫자만, 옆에 % 표시
function bindAmount(inp) {
  inp.addEventListener('input', () => {
    if (inp.dataset.t === 'pct') { const c = inp.value.replace(/[^\d.]/g, ''); if (c !== inp.value) inp.value = c; return; }
    liveComma(inp);
  });
}
// 숫자 칸(금액·청구율, 글자도 되는 칸은 숫자일 때만)에서만 쉼표·% 뗌. 글자 칸은 적은 그대로
const plain = (d, f) => Object.fromEntries(Object.entries(d).map(([k, v]) => {
  const t = f.querySelector(`[name="${k}"]`)?.dataset.t;
  if (!t || typeof v !== 'string') return [k, v];
  const bare = v.trim().replace(/,/g, '').replace(/%$/, '');
  return [k, /^-?\d+(\.\d+)?$/.test(bare) ? bare : v];
}));

/** 회계 표시: 숫자면 천 단위 쉼표(1,250,000), 숫자가 아니면 그대로 */
function comma(v) {
  if (v == null || v === '') return '';
  const m = String(v).replace(/,/g, '').match(/^(-?)(\d+)(\.\d*)?$/);
  return m ? m[1] + m[2].replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (m[3] || '') : String(v);
}
/** 입력 중인 칸에 쉼표를 붙이고 커서는 같은 숫자 뒤에 둠 */
function liveComma(inp) {
  const v = inp.value, next = comma(v);
  if (next === v) return;
  const before = v.slice(0, inp.selectionStart ?? v.length).replace(/,/g, '').length;
  inp.value = next;
  let i = 0, n = 0;
  while (i < next.length && n < before) { if (next[i] !== ',') n++; i++; }
  inp.setSelectionRange(i, i);
}

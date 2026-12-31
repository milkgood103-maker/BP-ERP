// 현재 운영 단가 적기 (12-29 사용자): 직접 적거나 ERP에 있는 단가(택배 원가·계약·도급)를 골라 따라가게 함
import { api, esc, fail, modal, showErrors, toast, won } from './core.js';
import { comma, liveComma } from './pages/quotes.js';

/** x: 지금 값(고치기) 또는 미리 채울 값. done: 저장하거나 지운 뒤 */
export async function editCurrent(x, done) {
  let sources;
  try { sources = (await api('/vendor-currents/sources')).items; } catch (e) { fail(e); return; }
  let source = x.source || '';
  const inp = (name, label, list, more = '') => `<label class="field">${label}<input class="inp" name="${name}" value="${esc(x[name] ?? '')}" autocomplete="off" ${list ? `list="${list}"` : ''} ${more}></label>`;
  const m = modal(x.id ? '현재 운영 단가 고치기' : '현재 운영 단가 적기', `<form data-f onsubmit="return false" style="display:flex;flex-direction:column;gap:16px">
      <div class="grid g2">${inp('category', '분류', 'vq-category', 'maxlength="30"')}${inp('item', '품목', 'vq-item', 'maxlength="100"')}${inp('spec', '규격', 'vq-spec', 'maxlength="100"')}${inp('price_kind', '단가 카테고리 (있으면)', 'vq-kind', 'maxlength="50" placeholder="예: 구내용, 수송용"')}${inp('unit', '단위', 'vq-unit', 'maxlength="30"')}</div>
      <span class="sub">받은 견적과 분류·품목·규격·카테고리·단위가 같아야 비교됩니다.</span>
      <div class="box"><div class="bh"><span style="flex:1">ERP에 있는 단가에서 고르기 <span class="sub">그 화면에서 단가를 고치면 여기도 따라 바뀝니다</span></span></div>
        <div style="padding:12px 14px;display:flex;flex-direction:column;gap:8px"><div data-picked></div><input class="inp sm" data-find placeholder="협력사, 고객사, 품목으로 찾기" aria-label="ERP 단가 찾기"><div data-found style="max-height:190px;overflow:auto"></div></div></div>
      <div class="grid g2">${inp('vendor_name', '현재 협력사', 'vq-vendor', `maxlength="100" data-known="carrier" placeholder="이름을 적어 찾기" data-was="${esc(x.id ? x.vendor_name ?? '' : '')}"`)}<label class="field">현재 단가 (부가세 별도)<input class="inp num" name="price" inputmode="decimal" value="${esc(comma(x.price))}" autocomplete="off"></label>
        <label class="field">월 사용량 (선택)<input class="inp num" name="qty" inputmode="decimal" value="${esc(comma(x.qty))}" autocomplete="off" placeholder="적으면 월 비용으로도 비교"></label>${inp('place', '적용처 (선택)', '', 'maxlength="100" placeholder="센터·고객사마다 다르면"')}</div>
      ${inp('note', '조건 (선택)', '', 'maxlength="300"')}
      <span class="sub" data-who></span></form>`,
  { footer: `${x.id ? '<button type="button" class="btn" data-del style="margin-right:auto">지우기</button>' : ''}<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>` });
  const f = m.el.querySelector('[data-f]'), find = m.el.querySelector('[data-find]'), found = m.el.querySelector('[data-found]'), picked = m.el.querySelector('[data-picked]');
  const el = k => f.querySelector(`[name="${k}"]`); // f.elements.item 은 칸이 아니라 내장 함수라 이름으로 직접 찾음
  const draw = () => {
    const s = sources.find(y => y.key === source);
    for (const k of ['vendor_name', 'price']) el(k).disabled = !!source;
    if (s) { el('vendor_name').value = s.vendor; el('price').value = comma(s.price); if (!el('unit').value && s.unit) el('unit').value = s.unit; }
    const diff = s?.unit && el('unit').value && s.unit !== el('unit').value.trim();
    picked.innerHTML = source ? `<div class="notice navy" style="align-items:center"><span>${s ? `<b>${esc(s.from)}</b> ${esc(s.label)} · ${esc(s.vendor)} ${won(s.price)}원` : '이어진 단가를 ERP에서 찾을 수 없어 저장할 때 값을 쓰고 있습니다.'}${diff ? `<br><b>이 단가의 단위는 ${esc(s.unit)}입니다. 견적의 단위와 다르면 환산해서 직접 적어 주세요.</b>` : ''}</span><button type="button" class="btn sm" data-free style="margin-left:auto">직접 적기로</button></div>` : '';
    m.el.querySelector('[data-who]').textContent = source ? '원래 화면을 볼 수 없는 직원에게는 이 단가가 보이지 않습니다.' : '직접 적은 단가는 견적 원가를 볼 수 있는 직원 모두에게 보입니다.';
    const words = find.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const list = sources.filter(y => { const t = `${y.from} ${y.vendor} ${y.label}`.toLowerCase(); return words.every(w => t.includes(w)); });
    found.innerHTML = list.slice(0, 50).map(y => `<button type="button" class="vq-src" data-k="${esc(y.key)}" aria-pressed="${y.key === source}"><span class="tag">${esc(y.from)}</span><span><b>${esc(y.vendor)}</b> ${esc(y.label)}</span><b>${won(y.price)}${y.unit ? `<small> / ${esc(y.unit)}</small>` : ''}</b></button>`).join('') + (list.length > 50 ? `<p class="sub">${list.length - 50}개 더 있습니다. 찾을 글자를 더 적어 주세요.</p>` : '') || `<p class="sub">${sources.length ? '맞는 단가가 없습니다.' : 'ERP에 등록된 단가가 없습니다.'} 아래에 직접 적어 주세요.</p>`;
  };
  if (!x.id && x.category === '택배비') find.value = '택배';
  if (!x.id && x.category === '도급비' && sources.some(y => y.kind === 'outsource')) find.value = '도급 관리';
  draw();
  find.oninput = draw;
  el('unit').oninput = () => { if (source) draw(); };
  ['price', 'qty'].forEach(k => { el(k).oninput = e => liveComma(e.target); });
  m.el.addEventListener('click', e => {
    const k = e.target.closest('[data-k]');
    if (k) { source = k.dataset.k; draw(); } else if (e.target.closest('[data-free]')) { source = ''; draw(); }
  });
  const send = async (b, go, text) => { b.disabled = true; try { await go(); m.close(); toast(text); await done(); } catch (e) { b.disabled = false; e.fields ? showErrors(f, e) : fail(e); } };
  m.el.querySelector('[data-ok]').onclick = e => {
    const body = { source };
    for (const k of ['category', 'item', 'spec', 'price_kind', 'unit', 'place', 'vendor_name', 'price', 'qty', 'note']) body[k] = el(k).value;
    send(e.currentTarget, () => api(x.id ? `/vendor-currents/${x.id}` : '/vendor-currents', { method: x.id ? 'PUT' : 'POST', body }), '현재 운영 단가를 저장했습니다.');
  };
  m.el.querySelector('[data-del]')?.addEventListener('click', e => { if (confirm('이 현재 운영 단가를 지울까요? 받은 견적은 그대로 남습니다.')) send(e.currentTarget, () => api(`/vendor-currents/${x.id}`, { method: 'DELETE' }), '지웠습니다.'); });
}

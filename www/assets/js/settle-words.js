// 세트·배송·등급구분 규칙 (12-24 사용자): 고객명·배송메세지·기사메모에 적힌 말로 주문의 구분을 정함.
// 예) 다이나톤은 "단순배송"이나 "문앞배송"이 있으면 배송구분을 단순배송으로. 고객사와 카테고리마다 따로 두고, 정산 검증과 매칭 관리에서 함께 씀
import { api, esc, fail, modal, toast } from './core.js';

const FIRST = ['recipient', 'msg', 'memo'];

export async function editWords(customer, section, label, done) {
  let w;
  try { w = await api('/settlement-maps/words', { query: { customer, section } }); } catch (e) { fail(e); return; }
  if (!w.keys.length) { toast('계약에 세트·배송·등급구분으로 나뉜 단가가 없어 정할 규칙이 없습니다.', true); return; }
  const card = (k, v) => `<fieldset data-value="${esc(v.value)}" style="border:1px solid var(--line);border-radius:8px;padding:12px 14px;margin:0;display:flex;flex-direction:column;gap:10px"><legend style="padding:0 6px;font-weight:700">${esc(v.value)}</legend>
      <label class="field">찾을 말 (쉼표로 나눠 적기)<input class="inp" data-w maxlength="300" value="${esc(v.words.join(', '))}" placeholder="예) ${esc(v.value)}"></label>
      <div style="display:flex;gap:6px 14px;flex-wrap:wrap" role="group" aria-label="${esc(v.value)} 찾아볼 칸">${Object.entries(w.fields).map(([f, l]) => `<label style="display:inline-flex;gap:6px;align-items:center"><input type="checkbox" data-f="${f}"${(v.words.length ? v.in : FIRST).includes(f) ? ' checked' : ''}>${esc(l)}</label>`).join('')}</div></fieldset>`;
  const m = modal(`구분 규칙 · ${customer} ${label}`, `<div class="grid" style="grid-template-columns:1fr;gap:16px">${w.keys.map(k => `<div data-key="${k.key}" style="display:flex;flex-direction:column;gap:12px"><b>${esc(k.label)}</b>${k.values.map(v => card(k, v)).join('')}
      <label class="field">찾을 말이 하나도 없는 주문<select class="inp" data-none>${[['', '확인할 주문으로 표시'], ['-', '일반 단가로 계산'], ...k.values.map(v => [v.value, `${v.value} 단가로 계산`])].map(([v, l]) => `<option value="${esc(v)}"${(k.none ?? '') === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label></div>`).join('<hr style="border:0;border-top:1px solid var(--line);width:100%;margin:0">')}
      <span class="sub">고른 칸 가운데 하나라도 말이 들어 있으면 그 구분의 단가로 계산합니다. 띄어쓰기는 무시합니다. 다음 달 정산에도 적용되고, 확정한 정산의 금액은 바뀌지 않습니다.</span></div>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
  const ok = m.el.querySelector('[data-ok]');
  ok.onclick = async () => {
    const keys = [...m.el.querySelectorAll('[data-key]')].map(k => ({ key: k.dataset.key, none: k.querySelector('[data-none]').value,
      values: [...k.querySelectorAll('[data-value]')].map(v => ({ value: v.dataset.value, words: v.querySelector('[data-w]').value.split(/[,\n]/).map(x => x.trim()).filter(Boolean), in: [...v.querySelectorAll('[data-f]:checked')].map(x => x.dataset.f) })) }));
    ok.disabled = true;
    try { await api('/settlement-maps/words', { method: 'PUT', body: { customer, section, keys } }); m.close(); toast('저장했습니다.'); done(); }
    catch (e) { ok.disabled = false; toast(Object.values(e.fields || {}).join(' ') || e.message, true); }
  };
}

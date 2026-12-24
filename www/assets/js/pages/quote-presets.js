// 견적 기준 (엑셀 "마스터" 시트): 견적 작성에서 불러 쓰는 제목·운영 비고·기준 단가
import { api, can, esc, fail, formData, icon, modal, toast, won } from '../core.js';

const NOTE = {
  title: '견적 등록의 제목 목록에 먼저 나옵니다. 이미 쓴 제목도 목록에 함께 나옵니다.', remark: '항목별 운영 비고에서 체크해 넣습니다.',
  handling: '입출고비에서 [기준 불러오기]로 넣습니다.', delivery: '배송구분에 따른 청구율에서 [기준 불러오기]로 넣습니다.',
  extra: '양중비외 실비에서 [기준 불러오기]로 넣습니다.', as: 'AS 운영비에서 [기준 불러오기]로 넣습니다.',
  pallet: '보관비를 적을 때 직원이 보는 평수·보관료 환산표입니다.', parcel: '견적 택배비에 세변합을 적으면 그 크기까지의 원가(부가세 뺀 금액)가 자동으로 들어갑니다. 롯데의 운임타입은 구간(60 미만 S, 80 미만 A …)대로 채워지고, 다른 택배사는 직접 적습니다.',
};
const FREE = ['title', 'remark']; // 금액이 없는 기준은 견적 등록 권한만 있으면 고침

export async function render(page, actions) {
  const meta = await api('/quotes/meta');
  const canKind = k => can('quote.edit') && (FREE.includes(k) || can('quote.cost'));
  const label = Object.fromEntries(meta.sections.map(s => [s.key, s.label]));
  const again = () => render(page, actions);
  actions.innerHTML = can('quote.edit') && can('quote.cost') ? '<button type="button" class="btn" data-import>엑셀 정리 파일 넣기</button><input type="file" accept=".json,application/json" data-file hidden>' : '';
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
    return `<section class="card"><div class="card-h"><div style="flex:1"><h2>${esc(k.label)}</h2><span class="sub">${NOTE[k.key] || ''}</span></div>${ed ? `<button type="button" class="btn sm" data-new="${k.key}">${icon.plus}추가</button>` : ''}</div>
      ${list.length ? `<div class="scroll-x"><table class="t"><thead><tr>${k.cols.map(c => `<th class="${left(c) ? '' : 'r'}">${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${list.map(r => `<tr class="${ed ? 'click' : ''}" ${ed ? `data-e="${k.key}|${r.id}" tabindex="0"` : ''}>${k.cols.map(c => `<td class="${left(c) ? 'wrap' : 'r'}">${cell(c, r[c.key])}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<div class="empty">등록된 기준이 없습니다.</div>'}</section>`;
  }).join('');
  page.querySelectorAll('[data-new]').forEach(b => b.onclick = () => edit(b.dataset.new, {}));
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

// 고정비 파레트 > 센터 맞추기: 업체 파일의 상차지·하차지마다 등록 센터를 한 번 고름 (12-31 사용자). 계산은 fixed-places.js
import { api, can, esc, lookups, modal, toast } from '../core.js';
import { parseMoves } from '../fixed-pallet.js';
import { placeBook, placeList, suggest } from '../fixed-places.js';
import { readSheet } from '../xlsx.js';
import { editCenter } from './places.js';
import { comma } from './quotes.js';

/** 등록 센터명을 크게, 파일에 적힌 이름은 작게. 안 이어진 곳은 파일 이름 그대로. 상차지(strong: false)는 줄마다 같은 이름이 되풀이돼 마우스를 올리면 보임 */
export function placeHtml(find, code, name, { strong = true, none = '' } = {}) {
  const c = find(code, name), raw = name || none, b = t => strong ? `<b>${esc(t)}</b>` : esc(t);
  if (c && !strong) return `<span title="업체 파일에 적힌 이름: ${esc(raw)}">${esc(c.name)}</span>`;
  return c ? `${b(c.name)}${c.name.replace(/\s+/g, '') === raw.replace(/\s+/g, '') ? '' : ` <span class="sub" style="font-size:11px" title="업체 파일에 적힌 이름">${esc(raw)}</span>`}` : b(raw);
}

/**
 * @param o {partnerId, name, rows: 화면에 있는 출고 내역, files: [{name, blob()}], onSaved(places)}
 */
export async function openPlaces({ partnerId, name, rows, files, onSaved }) {
  let s = await api(`/fixed-cost-places/${partnerId}`);
  const read = []; // 코드와 주소는 파일에만 있음. 주소는 추천에만 쓰고 저장하지 않음
  for (const f of files.filter(x => /\.(xlsx|csv)$/i.test(x.name))) { try { const v = parseMoves(await readSheet(new File([await f.blob()], f.name))); if (v) read.push(...v.rows); } catch { /* 입고·출고 파일이 아니거나 못 읽은 것은 지나감 */ } }
  const list = placeList(read.length ? read : rows);
  if (!list.length) { toast('상차지·하차지가 없습니다. 출고 파일(엑셀)을 먼저 붙여 주세요.', true); return; }
  const edit = s.can_edit, first = new Map(), pick = new Map(); // 열쇠 → 센터 번호|null
  { const find = placeBook(s.places); for (const x of list) { const id = find(x.code, x.name)?.id ?? null; first.set(x.key, id); pick.set(x.key, id); } }
  list.sort((a, b) => (pick.get(a.key) !== null) - (pick.get(b.key) !== null));
  let only = false;
  const dirty = () => list.some(x => pick.get(x.key) !== first.get(x.key)), nameOf = id => s.centers.find(c => c.id === id)?.name ?? s.places.find(p => p.center_id === id)?.center ?? '';
  const m = modal(`${name} 센터 맞추기`, `<div class="sub">파일의 상차지·하차지마다 등록된 센터를 한 번 고르면 파레트의 모든 화면에 그 센터명으로 나오고 다음 달에도 기억합니다. 여러 이름을 한 센터로 골라도 됩니다.</div>
      <div style="display:flex;gap:12px;align-items:center;margin:10px 0 6px;flex-wrap:wrap"><b data-n></b><label class="ck"><input type="checkbox" data-only> 안 맞춘 곳만 보기</label></div><div data-t></div><datalist id="pl-centers"></datalist>`,
  { footer: `<button type="button" class="btn" data-close>닫기</button>${edit ? '<button type="button" class="btn primary" data-ok>저장</button>' : ''}`, canClose: () => !dirty() || confirm('저장하지 않은 내용이 있습니다. 닫을까요?') });
  m.el.classList.add('xwide');
  const $ = q => m.el.querySelector(q);
  const drawCenters = () => { $('#pl-centers').innerHTML = s.centers.filter(c => c.active).map(c => `<option value="${esc(c.name)}">${esc(c.address)}</option>`).join(''); };
  function draw() {
    const left = list.filter(x => pick.get(x.key) === null).length, keep = $('[data-t] .scroll-x')?.scrollTop || 0;
    $('[data-n]').innerHTML = `${list.length}곳 가운데 ${list.length - left}곳 맞춤${left ? `<span class="vq-o">, 안 맞춘 곳 ${left}곳</span>` : ''}`;
    const show = list.filter(x => !only || pick.get(x.key) === null);
    $('[data-t]').innerHTML = `<div class="scroll-x" style="max-height:58vh;overflow:auto"><table class="t tight"><thead><tr><th>파일에 적힌 이름</th><th>주소</th><th class="r">줄</th><th class="r">수량</th><th>등록 센터</th></tr></thead><tbody>${show.map(x => {
      const id = pick.get(x.key), hints = edit && id === null ? suggest(x, s.centers) : [], chip = 'style="height:24px;padding:0 8px;font-size:12px"';
      return `<tr data-k="${esc(x.key)}"><td class="wrap" style="min-width:180px"><b>${esc(x.name)}</b><div class="sub">${x.side.join('·')}${x.code ? ` · 코드 ${esc(x.code)}` : ''}</div></td><td class="wrap sub" style="min-width:180px">${esc(x.addr)}</td><td class="r">${comma(x.rows)}</td><td class="r">${x.qty ? comma(x.qty) : ''}</td>
        <td style="min-width:260px"><input class="inp sm" data-c list="pl-centers" autocomplete="off" value="${esc(id === null ? '' : nameOf(id))}" placeholder="등록 센터 고르기" aria-label="${esc(x.name)}의 등록 센터" ${edit ? '' : 'disabled'}>
        ${edit && id === null ? `<div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;margin-top:4px">${hints.map(h => `<button type="button" class="btn sm" data-h="${h.id}" title="${esc(h.why)}" ${chip}>${esc(h.name)} <span class="sub">${esc(h.why)}</span></button>`).join('')}${can('master.edit') ? `<button type="button" class="btn sm" data-new ${chip}>+ 센터 등록</button>` : hints.length ? '' : '<span class="sub">비슷한 센터가 없습니다. 센터 등록에서 먼저 등록해야 합니다.</span>'}</div>` : ''}</td></tr>`;
    }).join('') || '<tr><td colspan="5"><div class="empty">모두 맞췄습니다.</div></td></tr>'}</tbody></table></div>`;
    $('[data-t] .scroll-x').scrollTop = keep;
  }
  /** 등록된 센터가 없을 때: 등록 창을 열고, 저장하면 그 센터로 고름 */
  async function add(x) {
    editCenter({ active: 1, name: x.name.slice(0, 100), address: x.addr }, { L: await lookups(), onSaved: async () => {
      const had = new Set(s.centers.map(c => c.id));
      s = { ...s, centers: (await api(`/fixed-cost-places/${partnerId}`)).centers };
      const now = s.centers.filter(c => !had.has(c.id));
      if (now.length === 1) pick.set(x.key, now[0].id);
      drawCenters(); draw();
    } });
  }
  m.el.addEventListener('change', e => {
    const t = e.target;
    if (t.matches('[data-only]')) { only = t.checked; draw(); return; }
    if (!t.matches('[data-c]')) return;
    const k = t.closest('[data-k]').dataset.k, v = t.value.trim(), hit = s.centers.filter(c => c.name === v);
    if (v && !hit.length) toast('등록된 센터가 아닙니다. 목록에서 고르거나 [센터 등록]을 눌러 주세요.', true);
    else pick.set(k, v ? (hit.find(c => c.active) || hit[0]).id : null);
    draw();
  });
  m.el.addEventListener('click', async e => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.h) { pick.set(t.closest('[data-k]').dataset.k, Number(t.dataset.h)); draw(); }
    if (t.matches('[data-new]')) add(list.find(x => x.key === t.closest('[data-k]').dataset.k)).catch(err => toast(err.message, true));
    if (t.matches('[data-ok]')) {
      const items = list.filter(x => pick.get(x.key) !== first.get(x.key) || (x.code && pick.get(x.key) !== null)).map(x => ({ code: x.code, name: x.name, center_id: pick.get(x.key) }));
      t.disabled = true;
      try {
        const got = await api(`/fixed-cost-places/${partnerId}`, { method: 'PUT', body: { items } });
        list.forEach(x => first.set(x.key, pick.get(x.key)));
        onSaved?.(got.places); m.close(); toast('센터를 맞췄습니다. 다음 달에도 이 센터명으로 나옵니다.');
      } catch (err) { t.disabled = false; toast(Object.values(err.fields || {}).join(' ') || err.message, true); }
    }
  });
  drawCenters(); draw();
}

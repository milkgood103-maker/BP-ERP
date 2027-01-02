// 이미 올린 입출고비 정산에서 일자·내역이 빈 줄 채우기 (2027-01-02). 엑셀에서 여러 줄에 걸쳐 합친 칸은 첫 줄에만 값이 있음
// 보관한 원본이 있으면 정말 합쳐진 칸인지 보여 주고, 채울 줄과 바뀌는 금액을 직원이 확인한 뒤에만 저장
import { api, can, esc, fail, modal, toast, won } from '../core.js';
import { extract, fillMerged, fillOrders, setSection, squash } from '../settle-import.js';
import { readBook } from '../xlsx.js';

const LEVEL = l => l === 0 ? '고객사 청구' : `${l}차 협력사 지급`;
const signed = v => `${v > 0 ? '+' : ''}${won(Math.round(v))}원`;

/** 저장된 줄 번호 → 엑셀에서 합쳐진 줄이거나(1) 위 주문에 이어진 줄인지(2). 원본의 줄과 품목·수량이 차례로 모두 같을 때만 믿고, 아니면 null */
export function mergedRows(book, order) {
  const names = new Set(order.map(o => o[0])), sheets = book.filter(s => names.has(s.name)).map(s => setSection({ ...s }, 'handling')), out = {};
  for (const name of names) {
    const s = sheets.find(x => x.name === name), mine = order.filter(o => o[0] === name);
    if (!s) return null;
    const list = extract(s).rows, lines = fillMerged(s), cont = fillOrders(s).cont, same = list.length === mine.length && list.every((r, i) => (!squash(mine[i][2]) || squash(r.item) === squash(mine[i][2])) && (!squash(mine[i][1]) || squash(r.item_code) === squash(mine[i][1])) && Number(r.qty) === Number(mine[i][3]));
    if (!same) return null;
    list.forEach((r, i) => { out[mine[i][4]] = s.cols.date != null && s.merges?.some(m => m.col === s.cols.date && r.line > m.top + 1 && r.line <= m.end + 1) && lines[r.line - 1] !== s.rows[r.line - 1] ? 1 : cont.has(r.line - 1) ? 2 : 0; });
  }
  return out;
}

/** 확인 창. done = 저장한 뒤 */
export async function fillBlanks(id, done) {
  let r;
  try { r = await api(`/partner-settlements/${id}/blanks`); } catch (e) { return fail(e); }
  if (!r.rows.length) return toast('위 주문에 이어져 비어 있는 줄이 없습니다.');
  let merged = null, asked = 0;
  if (r.original && can('settle.original')) try {
    const blob = await (await api('/settlement-originals/download', { method: 'POST', body: { ids: [r.original], look: 1 }, raw: true })).blob();
    merged = mergedRows(await readBook(new File([blob], r.file || '원본.xlsx')), r.order);
  } catch { /* 원본을 읽지 못하면 위 줄의 값만 보여 줌 */ }
  const st = new Map(r.rows.map(x => [x.id, { on: !!x.from && (!merged || merged[x.id]), date: x.date || x.fill.date || '' }])), okAll = r.status !== 'confirmed' || (can('settle.confirm') && can('settle.unconfirm'));
  const m = modal('빈칸 채우기', `<div class="notice navy">일자나 주문 정보가 비어 있는 줄 ${won(r.rows.length)}건입니다. 바로 위의 주문 정보가 적힌 줄에서 값을 가져옵니다. ${merged ? '보관한 원본 엑셀에서 합쳐진 칸이거나 위 주문에 이어진 줄인지 확인해, 그 밖의 줄은 체크를 빼 두었습니다. 위 줄과 같은 건이 맞으면 체크해 주세요.' : '엑셀에서 같은 주문인지는 확인하지 못했으니 원래 파일과 맞는지 봐 주세요.'} 일자가 다르면 고치고, 채우지 않을 줄은 체크를 빼세요.</div>
    <div class="scroll-x" style="max-height:46vh"><table class="t"><thead><tr><th><input type="checkbox" data-all aria-label="모두 고르기"${r.rows.every(x => st.get(x.id).on) ? ' checked' : ''}></th><th>순번</th><th>품목명</th><th class="r">수량</th><th>일자</th><th>함께 채울 값</th><th>가져올 줄</th>${merged ? '<th>엑셀</th>' : ''}</tr></thead><tbody>
    ${r.rows.map(x => `<tr><td><input type="checkbox" data-on="${x.id}" aria-label="${x.no}번 줄 채우기"${st.get(x.id).on ? ' checked' : ''}></td><td>${x.no}</td><td class="wrap">${esc(x.item || x.item_code)}</td><td class="r">${won(x.qty)}</td><td>${x.date ? esc(x.date) : `<input class="inp sm" type="date" data-date="${x.id}" value="${esc(st.get(x.id).date)}" aria-label="${x.no}번 줄 일자">`}</td>
      <td class="wrap">${Object.entries(x.fill).filter(([k]) => k !== 'date' && k !== 'reg_date').map(([k, v]) => `<span class="sub">${esc(r.keys[k])}</span> ${esc(v)}`).join(', ') || '—'}</td><td>${x.from ? `${x.from}번` : '<span class="tag o">위 줄 없음</span>'}</td>${merged ? `<td>${merged[x.id] ? merged[x.id] === 2 ? '이어진 줄' : '합쳐진 칸' : '<span class="tag o">그냥 빈칸</span>'}</td>` : ''}</tr>`).join('')}</tbody></table></div>
    <div data-money style="margin-top:12px"></div>`, { wide: true, footer: `<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn" data-go="0">일자만 채우기</button>${okAll ? '<button type="button" class="btn primary" data-go="1">내역까지 모두 채우기</button>' : ''}` });
  const q = s => m.el.querySelector(s), all = s => [...m.el.querySelectorAll(s)];
  const rows = () => [...st].filter(([, v]) => v.on).map(([id, v]) => ({ id, date: v.date }));
  const lines = c => c.filter(x => x.before !== x.after).map(x => `${LEVEL(x.level)} ${esc(x.name)} ${won(x.before)}원 → <b>${won(x.after)}원</b> (${signed(x.after - x.before)})`);
  async function preview() {
    const turn = ++asked, list = rows(), box = q('[data-money]');
    all('[data-go]').forEach(b => { b.disabled = true; });
    if (!list.length) { box.innerHTML = '<div class="notice">채울 줄을 골라 주세요.</div>'; return; }
    let text = '', ok = true;
    if (okAll) try {
      const c = lines((await api(`/partner-settlements/${id}/blanks`, { method: 'POST', body: { rows: list, all: 1, version: r.version } })).change);
      text = c.length ? `<div class="notice" style="display:block"><b>내역까지 모두 채우면 정산 금액이 바뀝니다</b> (공급가액)${c.map(x => `<div>${x}</div>`).join('')}${r.status === 'confirmed' ? '<div class="sub">확정한 정산입니다. 누르면 채운 줄의 금액만 다시 계산해 바로 확정 금액에 들어갑니다. 정산서를 이미 보냈으면 다시 보내야 합니다.</div>' : ''}</div>` : '<div class="notice navy">내역까지 모두 채워도 정산 금액은 바뀌지 않습니다.</div>';
    } catch (e) { ok = false; text = `<div class="notice">내역까지 채울 수 없습니다: ${esc(Object.values(e.fields || {}).join(' ') || e.message)}</div>`; }
    else text = '<div class="notice">확정한 정산이라 내역까지 채우려면 정산 확정과 확정 해제 권한이 모두 있어야 합니다.</div>';
    if (turn !== asked) return;
    box.innerHTML = `${text}<div class="sub" style="margin-top:6px">[일자만 채우기]는 재고 계산에만 쓰여 정산 금액이 바뀌지 않습니다.</div>`;
    all('[data-go]').forEach(b => { b.disabled = b.dataset.go === '1' && !ok; });
  }
  all('[data-on]').forEach(el => { el.onchange = () => { st.get(Number(el.dataset.on)).on = el.checked; preview(); }; });
  all('[data-date]').forEach(el => { el.onchange = () => { const x = st.get(Number(el.dataset.date)); x.date = el.value; if (el.value && !x.on) { x.on = true; q(`[data-on="${el.dataset.date}"]`).checked = true; } preview(); }; });
  q('[data-all]').onchange = e => { st.forEach(v => { v.on = e.target.checked; }); all('[data-on]').forEach(el => { el.checked = e.target.checked; }); preview(); };
  all('[data-go]').forEach(b => { b.onclick = async () => {
    all('[data-go]').forEach(x => { x.disabled = true; });
    try {
      const got = await api(`/partner-settlements/${id}/blanks`, { method: 'POST', body: { rows: rows(), all: Number(b.dataset.go), version: r.version, apply: 1 } });
      m.close(); toast(`${won(got.count)}건을 채웠습니다.${got.change.some(x => x.before !== x.after) ? ' 정산 금액이 바뀌었습니다.' : ' 정산 금액은 그대로입니다.'}`);
      await done();
    } catch (e) { fail(e); preview(); }
  }; });
  preview();
}

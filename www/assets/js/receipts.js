// 추가 정산·기타 정산의 영수증 (2027-01-02 사용자 "영수증 첨부 여부도 선택하게 … 이미지로 첨부되는 경우도", "정산서와 같이 나가는게 맞어")
// 영수증은 건마다 묶음(box) 하나. 첫 파일을 올릴 때 묶음을 만듦. 정산서 출력이 그 묶음의 사진은 정산서 뒤 쪽과 엑셀 시트로, PDF 등은 메일 첨부로 내보냄
import { api, esc, fail, modal } from './core.js';
import { photoBox } from './photo-box.js';
import { photoUrl } from './supply-parts.js';
import { receiptModal } from './supply-receipt.js';
import { colName, unzipRaw } from './xlsx.js';

/**
 * 영수증 칸. target = {extra} 추가 정산 건 | {row} 기타 정산 줄 | {} 저장 전(onBox 로 받은 번호를 저장할 때 box 로 보냄)
 */
export function receiptBox(host, { name, box, target = {}, onBox = () => {}, lock = () => {} }) {
  host.classList.add('ct-files');
  return photoBox(host, { name, at: box ? `/settlement-receipts/${box}` : null, one: '/receipt-files', title: '영수증', tip: !box && !target.extra && !target.row ? '이 건을 저장해야 영수증도 이 건에 남습니다.' : '',
    begin: async () => { const { id } = await api('/settlement-receipts', { method: 'POST', body: target }); onBox(id); return `/settlement-receipts/${id}`; } }, lock);
}

/** 영수증 창. attach 가 있으면 정산서에 붙일지 고르고, supply 가 있으면 비품 구매의 사진과 간이 영수증을 가져옴. 닫을 때 done({box, count, attach}) */
export function receiptsModal({ name, box, target, attach = null, supply = null, done }) {
  let shots, busy = false, now = box;
  const m = modal(`영수증 · ${name}`, `<div style="display:grid;gap:14px">${attach === null ? '' : `<label class="ck"><input type="checkbox" data-attach${attach ? ' checked' : ''}> 이 영수증을 고객사 정산서와 함께 내보내기</label>`}
      ${supply ? '<div data-supply style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"></div>' : ''}<div data-box></div></div>`,
  { footer: '<button type="button" class="btn primary" data-close>닫기</button>', canClose: () => !busy || confirm('영수증을 올리는 중입니다. 그만두고 닫을까요?'),
    onClose: () => { const n = shots.count(); shots.stop(); done?.({ box: now, count: n, attach: m.el.querySelector('[data-attach]')?.checked ?? null }); } });
  shots = receiptBox(m.el.querySelector('[data-box]'), { name, box, target, onBox: id => { now = id; }, lock: on => { busy = on; } });
  if (supply) fromSupply(m.el.querySelector('[data-supply]'), supply, shots);
  return m;
}

async function fromSupply(host, id, shots) {
  let d;
  try { d = await api(`/supplies/${id}/receipt`); } catch (e) { host.innerHTML = `<span class="sub">비품 구매의 영수증을 가져오지 못했습니다: ${esc(e.message)}</span>`; return; }
  const x = d.items.find(i => i.id === id), pics = x?.buy_photos || [];
  host.innerHTML = `<button type="button" class="btn sm" data-pics${pics.length ? '' : ' disabled'}>구매 사진 ${pics.length}장 가져오기</button><button type="button" class="btn sm" data-simple${x?.price == null ? ' disabled' : ''}>간이 영수증 만들어 넣기</button>
    <span class="sub">${x?.price == null ? '구매 금액이 없어 간이 영수증을 만들 수 없습니다.' : '구매 사진과 간이 영수증에는 실제 구매 금액이 보입니다. 정산 금액과 다르면 확인하고 넣어 주세요.'}</span>`;
  host.querySelector('[data-pics]').onclick = async e => {
    e.target.disabled = true;
    try { await shots.add(await Promise.all(pics.map(async (p, i) => { const b = await (await fetch(await photoUrl(p.id))).blob(); return new File([b], `구매사진${i + 1}.${{ 'image/png': 'png', 'image/webp': 'webp' }[b.type] || 'jpg'}`, { type: b.type }); }))); } catch (err) { fail(err); }
  };
  host.querySelector('[data-simple]').onclick = () => receiptModal({ id }, f => shots.add([f]));
}

const MIME = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' };
/** 내보낼 영수증 파일을 한 번에 받음 (접속 한 번). 파일마다 { id, item, date, name, blob, url, w, h }. 사진이 아니면 name 이 있고 w 가 없음 */
export async function loadReceipts(list) {
  const want = list.flatMap(x => x.files.map(f => ({ id: f.id, item: x.item, date: x.date, name: f.name })));
  if (!want.length) return [];
  const files = unzipRaw(await (await api('/settlement-receipts/bundle', { raw: true, query: { files: want.map(f => f.id).join(',') } })).arrayBuffer()), at = Object.fromEntries(Object.keys(files).map(n => [n.split('.')[0], n])), out = [];
  const no = {};
  for (const f of want) {
    const ext = at[f.id].split('.').pop().toLowerCase(), blob = new Blob([files[at[f.id]]], { type: MIME[ext] || 'application/octet-stream' });
    if (f.name) { out.push({ ...f, blob }); continue; }
    const img = await createImageBitmap(blob), n = no[f.item] = (no[f.item] || 0) + 1;
    out.push({ ...f, blob, n, url: URL.createObjectURL(blob), w: img.width, h: img.height });
    img.close();
  }
  return out;
}
export const receiptTitle = f => `영수증 · ${f.item}${f.date ? ` (${f.date})` : ''}${f.n > 1 ? ` ${f.n}` : ''}`;
/** 정산서 뒤에 붙는 쪽: 사진 한 장에 한 쪽 */
export const receiptPages = files => files.filter(f => f.url).map(f => `<div class="sf-page sf-rc"><h3>${esc(receiptTitle(f))}</h3><img src="${f.url}" alt="${esc(receiptTitle(f))}"></div>`).join('');
/** 엑셀의 "영수증" 시트: 사진마다 인쇄 한 쪽. 그림은 칸 위에 얹음 */
export async function receiptSheet(files) {
  const pics = files.filter(f => f.url), COLS = 9, ROWS = 33, W = 600, H = 780;
  if (!pics.length) return null;
  const cells = [], merges = [], images = [];
  for (const [i, f] of pics.entries()) {
    const r = i * ROWS + 1, by = Math.min(1, W / f.w, H / f.h);
    cells[r] = [null, { v: receiptTitle(f), s: { b: 1, sz: 12 } }]; merges.push(`A${r}:${colName(COLS - 1)}${r}`);
    images.push({ row: r + 1, w: Math.round(f.w * by), h: Math.round(f.h * by), data: new Uint8Array(await f.blob.arrayBuffer()), ext: f.blob.type === 'image/png' ? 'png' : 'jpeg', name: receiptTitle(f) });
  }
  cells.length = pics.length * ROWS + 1;
  return { name: '영수증', widths: Array(COLS).fill(9), heights: {}, merges, cells, scale: 90, images, rowBreaks: pics.slice(1).map((_, i) => (i + 1) * ROWS) };
}

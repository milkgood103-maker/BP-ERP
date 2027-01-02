// 추가 정산·기타 정산의 영수증 (2027-01-02 사용자 "영수증 첨부 여부도 선택하게 … 이미지로 첨부되는 경우도", "정산서와 같이 나가는게 맞어")
// 영수증은 건마다 묶음(box) 하나. 첫 파일을 올릴 때 묶음을 만듦. 정산서 출력이 그 묶음의 사진은 정산서 뒤 쪽과 엑셀 시트로, PDF 등은 메일 첨부로 내보냄
import { api, esc, fail, modal } from './core.js';
import { photoBox } from './photo-box.js';
import { photoUrl, zoom } from './supply-parts.js';
import { receiptModal } from './supply-receipt.js';
import { colName, unzipRaw } from './xlsx.js';

/**
 * 영수증 칸. target = {extra} 추가 정산 건 | {row} 기타 정산 줄 | {} 저장 전(onBox 로 받은 번호를 저장할 때 box 로 보냄)
 */
export function receiptBox(host, { name, box, target = {}, onBox = () => {}, lock = () => {}, view = null, onList = null }) {
  host.classList.add('ct-files');
  return photoBox(host, { view, onList, name, at: box ? `/settlement-receipts/${box}` : null, one: '/receipt-files', title: '영수증', tip: !box && !target.extra && !target.row ? '이 건을 저장해야 영수증도 이 건에 남습니다.' : '',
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

/**
 * 기타 정산 창 안의 영수증 검수 칸 (2027-01-02 사용자 "영수증도 검수 할 수 있게"): 적은 내용 옆에서 사진과 PDF 를 크게 보고, 붙이고, 정산서와 함께 보낼지 고름.
 * 비품 구매 건은 붙이기 전에도 구매 사진을 볼 수 있음. state() = {box, count, attach}, count 가 null 이면 아직 못 읽음
 */
export function receiptPane(host, { name, box, target, attach, supply = null, lock }) {
  let now = box, turn = 0, seen = null, bought = [];
  host.innerHTML = `<div class="rv" data-rv></div>${supply ? '<div data-supply style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"></div>' : ''}<label class="ck"><input type="checkbox" data-attach${attach ? ' checked' : ''}> 이 영수증을 고객사 정산서와 함께 내보내기</label><div data-box></div>`;
  const rv = host.querySelector('[data-rv]'), none = () => { turn++; seen = null; rv.innerHTML = '<span class="sub">붙인 영수증이 없습니다.</span>'; };
  const see = async (key, title, url, pdf = false) => {
    const mine = ++turn;
    seen = key; rv.innerHTML = '<span class="sub">불러오는 중</span>';
    try {
      const u = await url();
      if (mine !== turn) return;
      rv.innerHTML = `<span class="sub">${esc(title)}${pdf ? ` · <a href="${u}" target="_blank" rel="noopener">새 창에서 크게 보기</a>` : ' · 누르면 더 크게 보입니다'}</span>${pdf ? `<iframe src="${u}" title="${esc(title)}"></iframe>` : `<button type="button"><img src="${u}" alt="${esc(title)}"></button>`}`;
      const b = rv.querySelector('button'); if (b) b.onclick = () => zoom(u);
    } catch (e) { if (mine === turn) { seen = null; rv.innerHTML = `<span class="sub o">${esc(e.message)}</span>`; } }
  };
  const open = (p, url, list = []) => see(`r${p.id}`, p.name || `영수증 사진 ${list.filter(x => !x.name).indexOf(p) + 1}`, url, !!p.name);
  const purchase = i => see(`b${i}`, `구매 사진 ${i + 1} (정산서에 붙이기 전)`, () => photoUrl(bought[i].id));
  let all = [];
  none();
  const shots = receiptBox(host.querySelector('[data-box]'), { name, box, target, onBox: id => { now = id; }, lock, view: (p, url) => open(p, url, all),
    onList: (list, src) => {
      all = list;
      if (seen && (seen[0] === 'b' ? !list.length : list.some(p => `r${p.id}` === seen))) return;
      const p = list.find(x => !x.name) || list.find(x => /\.pdf$/i.test(x.name));
      if (p) open(p, () => src(p.id), list); else if (bought.length) purchase(0); else none();
    } });
  if (supply) fromSupply(host.querySelector('[data-supply]'), supply, shots, { got: pics => { bought = pics; if (!seen && pics.length) purchase(0); }, see: purchase });
  return { shots, stop: shots.stop, state: () => ({ box: now, count: shots.ready() ? shots.count() : null, attach: host.querySelector('[data-attach]').checked }) };
}

async function fromSupply(host, id, shots, look = null) {
  let d;
  try { d = await api(`/supplies/${id}/receipt`); } catch (e) { host.innerHTML = `<span class="sub">비품 구매의 영수증을 가져오지 못했습니다: ${esc(e.message)}</span>`; return; }
  const x = d.items.find(i => i.id === id), pics = x?.buy_photos || [];
  if (!host.isConnected) return;
  host.innerHTML = `${look ? pics.map((p, i) => `<button type="button" class="btn sm" data-look="${i}">구매 사진 ${i + 1} 보기</button>`).join('') : ''}<button type="button" class="btn sm" data-pics${pics.length ? '' : ' disabled'}>구매 사진 ${pics.length}장 가져오기</button><button type="button" class="btn sm" data-simple${x?.price == null ? ' disabled' : ''}>간이 영수증 만들어 넣기</button>
    <span class="sub">${x?.price == null ? '구매 금액이 없어 간이 영수증을 만들 수 없습니다.' : '구매 사진과 간이 영수증에는 실제 구매 금액이 보입니다. 정산 금액과 다르면 확인하고 넣어 주세요.'}</span>`;
  host.querySelectorAll('[data-look]').forEach(b => { b.onclick = () => look.see(Number(b.dataset.look)); });
  look?.got(pics);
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
/** 엑셀의 "영수증" 시트: 앞 영수증이 끝난 행 + 3 에서 다음 것이 시작 (2027-01-02 사용자 "12행에 마감하면 15행부터"). 쪽에 다 안 들어가는 영수증은 다음 쪽으로 넘겨 인쇄할 때 잘리지 않게 함 */
export async function receiptSheet(files) {
  const pics = files.filter(f => f.url), COLS = 9, PAGE = 41, W = 600, H = 780, ROW = 20.1 * 4 / 3; // PAGE = 90%로 A4 한 쪽에 드는 행 수
  if (!pics.length) return null;
  const cells = [], merges = [], images = [], rowBreaks = [];
  let r = 1, top = 1, end = 1;
  for (const f of pics) {
    const by = Math.min(1, W / f.w, H / f.h), w = Math.round(f.w * by), h = Math.round(f.h * by);
    if (images.length) r = end + 3;
    end = r + Math.ceil(h / ROW);
    if (end >= top + PAGE) { const cut = Math.min(r - 1, top + PAGE - 1); rowBreaks.push(cut); top = cut + 1; }
    cells[r] = [null, { v: receiptTitle(f), s: { b: 1, sz: 12 } }]; merges.push(`A${r}:${colName(COLS - 1)}${r}`);
    images.push({ row: r + 1, w, h, data: new Uint8Array(await f.blob.arrayBuffer()), ext: f.blob.type === 'image/png' ? 'png' : 'jpeg', name: receiptTitle(f) });
  }
  cells.length = end + 1;
  return { name: '영수증', widths: Array(COLS).fill(9), heights: {}, merges, cells, scale: 90, images, rowBreaks };
}

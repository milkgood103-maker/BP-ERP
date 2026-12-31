// 올린 정산서 원본 보관 (12-31 사용자 "정산서를 전체 저장"): 정산을 만든 뒤 원본 파일을 뒤에서 이어 보냄
import { api, esc, toast } from './core.js';
import { turn } from './photo-box.js';

/** 올리는 화면의 안내 */
export const KEEP_NOTE = '올린 원본 파일은 암호화해서 그대로 보관하고, 권한이 있는 직원(대표·수석매니저)만 [정산서 원본]에서 내려받을 수 있습니다.';
export const isBook = name => /\.(xlsx|csv)$/i.test(name || '');
const left = new Map(); // 아직 다 보내지 못한 것: 주소 → 보낸 정도(%)
const failed = [];
/** 이 정산의 원본을 보내는 중인지 */
export const keeping = to => left.has(to);
const warn = e => { e.preventDefault(); };

function show() {
  let el = document.querySelector('[data-keeping]');
  if (!left.size && !failed.length) { el?.remove(); removeEventListener('beforeunload', warn); return; }
  if (!el) {
    el = Object.assign(document.createElement('div'), { className: 'keeping' });
    el.dataset.keeping = ''; el.setAttribute('role', 'status');
    document.body.append(el);
  }
  addEventListener('beforeunload', warn);
  el.innerHTML = left.size ? `정산서 원본을 보관하는 중 ${Math.min(...left.values())}%<span class="sub">접속이 몰리지 않게 천천히 보내, 큰 파일은 1~2분 걸립니다. 다른 화면으로 옮겨도 되지만 브라우저 창은 닫지 마세요</span>`
    : `원본을 보관하지 못했습니다<span class="sub">${esc(failed[0].why)} 정산은 그대로 만들어져 있습니다</span><span><button type="button" class="btn sm primary" data-again>다시 보내기</button> <button type="button" class="btn sm" data-shut>닫기</button></span>`;
  el.querySelector('[data-again]')?.addEventListener('click', () => { failed.splice(0).forEach(x => keep(x.file, x.to)); show(); });
  el.querySelector('[data-shut]')?.addEventListener('click', () => { failed.length = 0; show(); });
}

/** to = { settlements: [번호…] } 또는 { bill: 번호 }. 기다리지 않고 불러도 됨. 끝나면 창에 original-kept 를 알림 */
export async function keep(file, to) {
  const at = to.bill ? `carrier-bills/${to.bill}` : `partner-settlements/${to.settlements[0]}`, body = new FormData();
  body.append('file', file, file.name.normalize('NFC'));
  body.append(to.bill ? 'bill' : 'settlements', String(to.bill || to.settlements.join(',')));
  left.set(at, 0); show();
  try {
    const pace = async (n, all) => { await turn(() => true, () => {}); left.set(at, Math.floor((n - 1) / all * 100)); show(); };
    const r = await api('/settlement-originals', { method: 'POST', body, pace });
    if (r.twins.length) toast(`원본을 보관했습니다. 내용이 똑같은 파일로 만든 정산이 이미 있으니 두 번 정산되지 않는지 확인해 주세요: ${r.twins.join(', ')}`, true);
    else toast('정산서 원본을 보관했습니다.');
  } catch (e) { failed.push({ file, to, why: Object.values(e.fields || {}).join(' ') || (e instanceof TypeError ? '인터넷 연결이 끊겼습니다.' : e.message) }); }
  left.delete(at); show();
  dispatchEvent(new CustomEvent('original-kept', { detail: at }));
}

/** 정산 한 건 화면의 원본 칸. s = { original, file_name }. 원본이 없는 예전 정산에는 [원본 넣기] */
export function originalSlot(s, at, { see, edit }) {
  if (keeping(at)) return '<span class="sub">원본 보관하는 중</span>';
  if (s.original) return see ? `<a class="ct-link" href="#/settlement-originals/${s.original}">원본 보기</a>` : '<span class="sub">원본 보관됨</span>';
  return edit && isBook(s.file_name) ? '<label class="ct-link" title="이 정산을 만들 때 올린 엑셀 파일을 골라 주세요. 정산 내용은 바뀌지 않습니다">원본 넣기<input type="file" data-original accept=".xlsx,.csv" hidden></label>' : '';
}
export function bindOriginal(box, s, to, done) {
  const input = box.querySelector('[data-original]');
  if (!input) return;
  input.onchange = () => {
    const f = input.files[0];
    if (!f) return;
    if (f.name.normalize('NFC') !== s.file_name.normalize('NFC') && !confirm(`이 정산을 만들 때 올린 파일은 "${s.file_name}"인데, 고른 파일은 "${f.name}"입니다. 같은 파일이 맞나요?`)) { input.value = ''; return; }
    keep(f, to); done();
  };
}
/** 이 화면을 보는 동안 원본 보관이 끝나면 다시 그림 */
export function watchOriginal(page, at, redraw) {
  const on = e => { if (!page.isConnected || !location.hash.startsWith(`#/${at}`)) { removeEventListener('original-kept', on); return; } if (e.detail === at) redraw(); };
  addEventListener('original-kept', on);
}

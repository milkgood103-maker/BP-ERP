// 계약의 업체마다 정산서를 보낼지 체크 (2027-01-02 사용자). 계약 조회의 계약서 첨부 옆과 목록의 창에서 같이 씀. 바꾸면 바로 저장
import { api, esc, fail, toast } from './core.js';

const TITLE = { 계약사: '고객사에 보내는 정산서라 끌 수 없음' };
/** 목록 한 칸: 안 보내는 곳만 눈에 띄게 */
export const sendCount = c => {
  const list = c.doc_send || [], off = list.filter(x => !x.send);
  return list.length ? `<button type="button" class="ct-link" data-send-open="${c.id}" title="${esc(off.length ? `발송 안 함: ${off.map(x => x.name).join(', ')}` : '모든 업체에 발송')}">${off.length ? `<span class="pill red">${off.length}곳 안 함</span>` : '발송'}</button>` : '<span class="sub">—</span>';
};
/** box 에 업체 목록을 그림. c.doc_send 를 고침 */
export function sendBox(box, c, done = () => {}) {
  const draw = () => {
    box.innerHTML = `<h3>정산서 발송</h3>${c.doc_send.length ? `<div class="ct-send-list">${c.doc_send.map((x, i) => `<label title="${esc(x.roles.map(r => TITLE[r] || `${r} 협력사 정산서`).join(', '))}"><input type="checkbox" data-send="${i}"${x.send ? ' checked' : ''}${x.locked ? ' disabled' : ''}><span><b>${esc(x.name)}</b><span class="sub">${esc(x.roles.join('·'))}</span></span><span class="pill ${x.send ? 'green' : 'red'}">${x.send ? '발송' : '발송 안 함'}</span></label>`).join('')}</div>` : '<span class="sub">계약 구조에 업체가 없습니다.</span>'}`;
    box.querySelectorAll('[data-send]').forEach(b => { b.onchange = async () => {
      const x = c.doc_send[b.dataset.send], all = box.querySelectorAll('[data-send]');
      all.forEach(y => { y.disabled = true; });
      try {
        c.doc_send = (await api(`/contracts/${c.id}/doc-send`, { method: 'PUT', body: { party: x.name, send: b.checked } })).items;
        toast(`${x.name} 정산서를 ${b.checked ? '발송합니다.' : '발송하지 않습니다.'}`);
        done();
      } catch (e) { fail(e); }
      draw();
    }; });
  };
  draw();
}

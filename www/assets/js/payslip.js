// 급여명세서 한 장: 관리 화면과 직원 본인 화면이 같은 것을 씀. 근로기준법 시행령 제27조의2의 기재사항(항목별 금액·계산방법·연장·야간·휴일 시간·공제 내역)을 모두 넣음
import { esc, toast, won } from './core.js';
import { loadHtml2pdf } from './pages/quotes.js';

const day = s => s.replace(/-/g, '. ');
const h = v => `${Number(v || 0).toLocaleString('ko-KR', { maximumFractionDigits: 2 })}시간`;
export const slipName = s => `${s.paid_on.slice(0, 7)}_급여명세서_${s.name}`.replace(/[\\/:*?"<>|]/g, ' ');

export function slipHtml(s, { draft = false } = {}) {
  const rows = (list, none) => list.map(x => `<tr><td>${esc(x.name)}</td><td class="amt">${won(x.amount)}</td><td class="how">${esc(x.how)}</td></tr>`).join('') || `<tr><td colspan="3">${none}</td></tr>`;
  const table = (title, list, sum, none) => `<div class="qd-block"><h3>${title}</h3><table class="slip-t"><thead><tr><th>항목</th><th>금액(원)</th><th>계산 방법</th></tr></thead><tbody>${rows(list, none)}</tbody><tfoot><tr><th>${title.slice(0, 2)} 합계</th><th class="amt">${won(sum)}</th><th></th></tr></tfoot></table></div>`;
  return `<div class="quote-paper"><article class="quote-doc slip-doc">
    <h1>급여명세서</h1>${draft ? '<p class="slip-draft">확정 전 미리보기</p>' : ''}
    <div class="qd-block"><table><tbody>
      <tr><th>성명</th><td>${esc(s.name)}</td><th>사원번호</th><td>${esc(s.emp_no)}</td></tr>
      <tr><th>지급처</th><td>${esc(s.employer)}</td><th>지급일</th><td>${day(s.paid_on)}</td></tr>
      <tr><th>정산기간</th><td colspan="3">${day(s.from)} ~ ${day(s.to)}${s.left_on ? ' (퇴사 정산)' : ''}</td></tr></tbody></table></div>
    ${table('지급 내역', s.pay, s.gross, '지급할 금액이 없습니다.')}
    ${table('공제 내역', s.deduct, s.off, '공제가 없습니다.')}
    <div class="slip-net"><span>차인지급액</span><b>${won(s.net)}원</b></div>
    <div class="qd-block"><h3>근로 내역</h3><table><tbody>
      <tr><th>출근일수</th><td>${s.work.days}일</td><th>유급휴가</th><td>${s.work.leave}일</td></tr>
      <tr><th>총 근로시간</th><td>${h(s.work.total)}</td><th>통상시급</th><td>${won(s.hourly)}원</td></tr>
      <tr><th>평일 연장</th><td>${h(s.qty.ot)}</td><th>야간</th><td>${h(s.qty.night)}</td></tr>
      <tr><th>토요일</th><td>${h(s.qty.sat)}</td><th>휴일</th><td>${h(s.qty.hol + s.qty.hol_over)}</td></tr></tbody></table></div>
  </article></div>`;
}

export function printSlip(s) {
  const old = document.title;
  document.title = slipName(s);
  document.body.classList.add('print-quote');
  window.addEventListener('afterprint', () => { document.title = old; document.body.classList.remove('print-quote'); }, { once: true });
  window.print();
}

export async function slipPdf(root) {
  const doc = root.querySelector('.slip-doc');
  const html2pdf = await loadHtml2pdf();
  doc.classList.add('pdf-out');
  try {
    return await html2pdf().set({
      margin: 10, image: { type: 'jpeg', quality: 0.96 }, html2canvas: { scale: 2, backgroundColor: '#ffffff' },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }, pagebreak: { mode: ['css', 'legacy'], avoid: ['tr', '.slip-net'] },
    }).from(doc).outputPdf('blob');
  } finally { doc.classList.remove('pdf-out'); }
}

/** 누르는 동안 단추를 잠금 */
export function once(b, fn) {
  b.onclick = async () => {
    if (b.disabled) return;
    b.disabled = true;
    try { await fn(); } catch (e) { toast(Object.values(e.fields || {}).join(' ') || e.message, true); } finally { b.disabled = false; }
  };
}

// 날마다 출근·퇴근·연장 시간 고치기 (12-28 사용자). 급여 관리, 근태 관리, 도급 관리가 함께 씀
import { esc, today, toast } from './core.js';

const md = s => `${Number(s.slice(5, 7))}/${Number(s.slice(8))}`;
const wd = s => '일월화수목금토'[new Date(`${s}T00:00:00`).getDay()];
const n = m => String(Math.round(m / 60 * 100) / 100);

/**
 * 기간의 지난 날을 모두 펼쳐 칸으로 바꿈. 기록이 없는 날도 적을 수 있음
 * @param box 폼을 그릴 곳
 * @param days [{date, in, out, auto(자동 계산한 연장·토휴일 분), check, fix}]
 * @param offNote 토·휴일 시간 칸의 설명
 * @param save async ({ reason, items }) 실패하면 던질 것
 */
export function dayForm(box, { from, to, days, cancel, save, offNote = '토·휴일은 그날 일한 시간 전체를 적습니다.' }) {
  const by = Object.fromEntries(days.map(x => [x.date, x])), last = to < today() ? to : today(), list = [];
  for (const x = new Date(`${from}T00:00:00Z`); x.toISOString().slice(0, 10) <= last; x.setUTCDate(x.getUTCDate() + 1)) list.push(x.toISOString().slice(0, 10));
  const cell = (k, label, v, ph, w) => `<input class="inp sm num" data-k="${k}" value="${esc(v)}" data-was="${esc(v)}" placeholder="${esc(ph)}" aria-label="${label}" style="width:${w}px" autocomplete="off"${k === 'ot' ? ' inputmode="decimal"' : ''}>`;
  box.innerHTML = `<form><div class="card-h"><h2>일자별 현황 고치기</h2></div><div class="card-b"><span class="sub">시각은 08:00처럼, 자정을 넘긴 퇴근은 익일 02:00처럼 적습니다. 시간 칸은 1시간 30분이면 1.5이고, 비워 두면 출퇴근으로 자동 계산합니다(흐린 숫자). ${offNote} 찍힌 원래 기록은 지워지지 않고, 고친 날은 [원래대로]를 골라 저장하면 되돌아갑니다.</span></div>
    <div class="scroll-x"><table class="t"><thead><tr><th>날짜</th><th>출근</th><th>퇴근</th><th>연장·토휴일 (시간)</th><th></th></tr></thead><tbody>${list.map(d => { const x = by[d]; return `<tr data-d="${d}"><td>${md(d)}(${wd(d)})</td><td>${cell('in', `${md(d)} 출근`, x?.in || '', '없음', 76)}</td><td>${cell('out', `${md(d)} 퇴근`, x?.out || '', '없음', 76)}</td><td>${cell('ot', `${md(d)} 연장·토휴일 시간`, x?.fix && x.fix.ot !== null ? n(x.fix.ot) : '', x ? n(x.auto || 0) : '자동', 64)}</td><td>${x?.check ? '<span class="pill orange">확인 필요</span>' : ''}${x?.fix ? '<label class="sub" style="white-space:nowrap"><input type="checkbox" data-reset> 원래대로</label>' : ''}</td></tr>`; }).join('')}</tbody></table></div>
    <div class="card-b"><label class="field">고친 이유 (선택)<input class="inp" name="reason" maxlength="200" placeholder="예: 퇴근을 찍지 않음, 본인 확인"></label><div style="display:flex;gap:8px"><button type="button" class="btn" data-cancel>취소</button><button class="btn primary">저장하고 다시 계산</button></div></div></form>`;
  const f = box.querySelector('form');
  f.querySelector('[data-cancel]').onclick = cancel;
  f.onsubmit = async ev => {
    ev.preventDefault();
    const items = [...f.querySelectorAll('[data-d]')].map(tr => {
      const cells = [...tr.querySelectorAll('[data-k]')], reset = tr.querySelector('[data-reset]')?.checked;
      return reset || cells.some(i => i.value.trim() !== i.dataset.was) ? { date: tr.dataset.d, reset, ...Object.fromEntries(cells.map(i => [i.dataset.k, i.value.trim()])) } : null;
    }).filter(Boolean);
    if (!items.length) return toast('고친 날이 없습니다.', true);
    const b = f.querySelector('.primary');
    b.disabled = true;
    try { await save({ reason: f.reason.value, items }); } catch (err) { toast(err.message, true); b.disabled = false; }
  };
}

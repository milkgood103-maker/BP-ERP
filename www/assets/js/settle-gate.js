// "시작 전" 항목이 남은 고객사는 정산 확정과 정산서 출력을 막음 (2027-01-02 사용자 "정산없음 처리가 안되면 정산서 출력안되게도 해줘 확정도 안되고")
// 남은 항목을 알려 주고, 그 자리에서 정산없음으로 처리하거나 정산을 만들러 감. 모두 처리하면 하던 일을 이어서 함
import { api, can, esc, fail, modal } from './core.js';

const ymText = ym => `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`;

/** 정산없음으로 처리하거나 되돌림. 올려 둔 청구데이터가 있으면 한 번 더 묻고, 그만두면 false */
export async function saveNone(body) {
  const post = more => api('/partner-settlements/none', { method: 'POST', body: { ...body, ...more } });
  try { await post(); } catch (x) { if (!x.fields?.has_data) throw x; if (!confirm(`${x.message}\n그래도 정산없음으로 할까요?`)) return false; await post({ force: 1 }); }
  return true;
}

/** use = confirm(정산 확정) | output(정산서 출력·발송 확정). 해도 되면 true, 창을 닫으면 false */
export async function gate(ym, customers, use) {
  const look = async () => (await Promise.all(customers.map(c => api('/partner-settlements/none', { query: { ym, customer: c, use } })))).flatMap((r, i) => r.waiting.map(w => ({ ...w, customer: customers[i] })));
  let list = await look();
  if (!list.length) return true;
  return new Promise(resolve => {
    let ok = false;
    const many = customers.length > 1, what = use === 'confirm' ? '정산을 확정' : '정산서를 출력';
    const m = modal(`${ymText(ym)} 시작 전인 항목`, '<div data-left></div>', { footer: '<button type="button" class="btn" data-close>닫기</button>', onClose: () => resolve(ok) });
    const draw = () => {
      const box = m.el.querySelector('[data-left]');
      box.innerHTML = `<div class="notice">${esc(list.map(x => `${many ? `${x.customer} ` : ''}${x.label}`).join(', '))} 시작 전입니다. 정산을 만들거나 정산없음으로 처리해야 ${what}할 수 있습니다.</div>
        <table class="t"><tbody>${list.map((x, i) => `<tr><td>${many ? `<span class="sub">${esc(x.customer)}</span><br>` : ''}<b>${esc(x.label)}</b></td><td class="r">${can('settle.edit') ? `<button type="button" class="btn sm" data-gate-none="${i}">정산없음 처리</button> <a class="btn sm" data-gate-go href="#/partner-settlements/new/${encodeURIComponent(x.customer)}/${x.section}" style="text-decoration:none">정산 만들기</a>` : '<span class="sub">정산 담당자에게 요청하세요</span>'}</td></tr>`).join('')}</tbody></table>`;
      box.querySelectorAll('[data-gate-go]').forEach(a => { a.addEventListener('click', () => m.close()); });
      box.querySelectorAll('[data-gate-none]').forEach(b => { b.onclick = async () => {
        const x = list[b.dataset.gateNone];
        box.querySelectorAll('button').forEach(y => { y.disabled = true; });
        try { await saveNone({ ym, customer: x.customer, section: x.section, none: true }); list = await look(); } catch (e) { fail(e); }
        if (list.length) draw(); else { ok = true; m.close(); }
      }; });
    };
    draw();
  });
}

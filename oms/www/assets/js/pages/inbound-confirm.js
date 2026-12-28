// 입고 확정: 받은 수량을 적고 품목마다 확정·취소
import { api, ask, can, card, day, esc, fail, look, md, mdhm, modal, num, opts, pill, run, select, signed, table, toast, values } from '../core.js';
import { filesBox } from '../files.js';
import { confirmSheets } from '../print-inbound.js';
import { download, makeXlsx } from '../xlsx.js';

export const filterForm = (l, f) => `<form class="filter"><label class="field">입고일부터<input type="date" name="from" value="${f.from}"></label><label class="field">까지<input type="date" name="to" value="${f.to}"></label>
  ${select('고객사', 'company_id', opts(l.companies.filter(c => c.kind === 'customer'), f.company_id, '전체'))}${select('입고 센터', 'center_id', opts(l.centers.filter(c => c.type !== 'external'), f.center_id, '전체'))}
  ${'status' in f ? select('확정 여부', 'status', opts([{ id: 'pending', name: '확정 전' }, { id: 'confirmed', name: '확정' }], f.status, '전체')) : ''}<label class="field grow">품목명·전표번호<input name="q"></label><button class="btn">조회</button></form>`;

export async function render({ page, acts }) {
  const l = await look(), f = { from: day(-7), to: day(7), status: '' }, edit = can('inbound.confirm'), undo = can('inbound.cancel');
  acts.innerHTML = '<button type="button" class="btn" data-print>입고 확인서 인쇄</button>';
  page.innerHTML = filterForm(l, f) + '<div data-list></div>';
  const box = page.querySelector('[data-list]');
  let rows = [];
  const typed = {}; // 조회를 다시 해도 적던 수량을 잃지 않게
  const load = async () => { const r = await api('/inbound-lines', { query: f }); rows = r.rows; draw(); if (r.more) toast('1,000줄까지만 보입니다. 기간이나 고객사를 좁혀 주세요.', true); };
  const picked = () => rows.filter(r => box.querySelector(`[data-p="${r.id}"]`)?.checked);
  const got = r => [typed[r.id]?.good ?? r.good_qty ?? r.qty, typed[r.id]?.bad ?? r.bad_qty ?? 0];
  const gap = r => { const [g, b] = got(r).map(Number); return g + b - r.qty; };

  function draw() {
    let prev = null;
    box.innerHTML = card(`입고 ${num(rows.length)}줄`, table([['<input type="checkbox" data-all aria-label="모두 고르기">'], ['확정'], ['입고 전표'], ['예정일'], ['사진', 'n'], ['품목'], ['재고 구분'], ['방법·단위'], ['입고 수량', 'n'], ['확정 수량', 'n'], ['불량', 'n'], ['차이', 'n'], ['추가비', 'n']], rows.map(r => {
      const first = r.inbound_id !== prev, done = r.confirmed_at, d = done ? r.good_qty + r.bad_qty - r.qty : gap(r); prev = r.inbound_id;
      return `<tr><td><input type="checkbox" data-p="${r.id}" data-s="${r.inbound_id}" ${first ? 'data-first' : ''} aria-label="${esc(r.name)} 고르기"></td><td>${done ? pill('확정', 'green') + `<small class="nw">${esc(mdhm(done))} ${esc(r.confirmed_by_name)}</small>` : pill('확정 전')}</td>
        <td class="nw">${first ? (can('inbound.edit') ? `<a class="link" href="#/inbound-form/${r.inbound_id}">${esc(r.slip_no)}</a>` : esc(r.slip_no)) + `<small>${esc(r.company_name)}, ${esc(r.center_name)}</small>` : ''}</td><td class="nw">${first ? md(r.due_date) : ''}</td>
        <td class="n">${first && Number(r.file_count) ? `<button type="button" class="link" data-f="${r.inbound_id}">${r.file_count}장</button>` : ''}</td><td class="item">${esc(r.name)}<small>${esc(r.code)}</small></td><td>${esc(r.stock_kind)}</td><td>${esc(r.method)}<small>${esc(r.unit)}</small></td><td class="n">${num(r.qty)}</td>
        ${done || !edit ? `<td class="n">${num(r.good_qty)}</td><td class="n">${num(r.bad_qty)}</td>` : `<td class="n"><input class="q" inputmode="numeric" data-g="${r.id}" aria-label="확정 수량" value="${got(r)[0]}"></td><td class="n"><input class="q" inputmode="numeric" data-b="${r.id}" aria-label="불량 수량" value="${got(r)[1]}"></td>`}
        <td class="n${d ? ' bad' : ''}" data-d="${r.id}">${d ? signed(d) : 0}</td><td class="n">${first && Number(r.charge_count) ? r.charge_count + '건' : ''}</td></tr>`;
    }), '조건에 맞는 입고가 없습니다.'), { note: '첫 줄을 고르면 같은 전표가 모두 선택됩니다. 차이 = 확정 수량 + 불량 - 입고 수량',
      acts: `<button type="button" class="btn" data-xlsx>엑셀 받기</button>${undo ? '<button type="button" class="btn" data-undo>확정 취소</button>' : ''}${edit ? '<button type="button" class="btn go" data-ok>선택한 품목 확정</button>' : ''}` });
    box.querySelector('[data-all]')?.addEventListener('change', e => box.querySelectorAll('[data-p]').forEach(x => { x.checked = e.target.checked; }));
    box.querySelectorAll('[data-first]').forEach(x => { x.onchange = () => box.querySelectorAll(`[data-s="${x.dataset.s}"]`).forEach(y => { y.checked = x.checked; }); });
    box.querySelectorAll('[data-g], [data-b]').forEach(x => { x.oninput = () => {
      const id = x.dataset.g || x.dataset.b, r = rows.find(y => y.id == id); (typed[id] ||= {})[x.dataset.g ? 'good' : 'bad'] = x.value;
      const d = gap(r), c = box.querySelector(`[data-d="${id}"]`); c.textContent = Number.isNaN(d) ? '숫자 확인' : signed(d); c.classList.toggle('bad', d !== 0);
    }; });
    box.querySelectorAll('[data-f]').forEach(x => { x.onclick = () => { const m = modal('입고 사진', '<div data-x></div>', { wide: true }); filesBox(m.el.querySelector('[data-x]'), 'inbound', x.dataset.f); }; });
    box.querySelector('[data-xlsx]').onclick = () => download(makeXlsx([['확정여부', '전표', '고객사명', '입고센터명', '입고등록일', '입고예정일', '재고구분', '품목코드', '품목명', '입고방법', '입고단위', '입고수량', '확정수량', '불량', '고객사용 비고', '내부 공유용 비고', '추가비 비고', '확정일시'],
      ...rows.map(r => [r.confirmed_at ? '확정' : '확정 전', r.slip_no, r.company_name, r.center_name, r.reg_date, r.due_date, r.stock_kind, r.code, r.name, r.method, r.unit, r.qty, r.good_qty, r.bad_qty, r.note_customer, r.note_internal, r.note_charge, r.confirmed_at])], { sheet: '입고' }), `입고_${f.from}_${f.to}.xlsx`);
    box.querySelector('[data-ok]')?.addEventListener('click', async e => {
      const list = picked().filter(r => !r.confirmed_at), diff = list.filter(r => gap(r) !== 0);
      if (!list.length) return toast('확정할 품목을 골라 주세요.', true);
      if (diff.length && !await ask('수량 차이 확인', `${diff.length}개 품목이 입고 수량과 다릅니다. 적은 수량 그대로 재고에 넣을까요?`, '그대로 확정')) return;
      run(e.target, async () => { const r = await api('/inbound-lines/confirm', { method: 'POST', body: { lines: list.map(x => ({ id: x.id, good_qty: got(x)[0], bad_qty: got(x)[1] })) } }); list.forEach(x => delete typed[x.id]); toast(`${r.count}줄을 확정해 재고에 넣었습니다.`); await load(); });
    });
    box.querySelector('[data-undo]')?.addEventListener('click', async e => {
      const list = picked().filter(r => r.confirmed_at);
      if (!list.length) return toast('확정한 품목을 골라 주세요.', true);
      if (await ask('확정 취소', `${list.length}줄의 확정을 취소하고 재고에서 다시 뺍니다.`, '확정 취소', true)) run(e.target, async () => { await api('/inbound-lines/cancel', { method: 'POST', body: { ids: list.map(x => x.id) } }); toast('확정을 취소했습니다.'); await load(); });
    });
  }
  acts.querySelector('[data-print]').onclick = () => { const list = picked().filter(r => r.confirmed_at); list.length ? confirmSheets(list) : toast('확정한 품목을 골라 주세요.', true); };
  page.querySelector('form').onsubmit = e => { e.preventDefault(); Object.assign(f, values(e.target)); run(e.submitter, load); };
  await load().catch(fail);
}

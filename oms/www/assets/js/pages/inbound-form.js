// 입고 등록·수정 (#/inbound-form 새 전표, #/inbound-form/12 고치기)
import { api, ask, can, card, day, esc, fail, field, look, modal, nameOpts, num, opts, run, select, state, table, toast, values } from '../core.js';
import { choicesModal } from '../choices.js';
import { filesBox } from '../files.js';
import { slipSheet } from '../print-inbound.js';
import { SAMPLE } from './items.js';
import { download, makeXlsx, readSheet } from '../xlsx.js';

export async function render({ page, acts }, [id]) {
  const l = await look(true), b = id ? (await api('/inbounds/' + id)).inbound : null;
  const customers = l.companies.filter(c => c.kind === 'customer' && (Number(c.active) || c.id == b?.company_id)), partners = l.companies.filter(c => c.kind === 'partner' && (Number(c.active) || c.id == b?.pallet_supplier_id));
  const centers = l.centers.filter(c => c.type !== 'external' && (Number(c.active) || c.id == b?.center_id)), kinds = l.choices.stock_kind;
  const locked = b?.lines.some(x => x.confirmed_at);
  let lines = b ? b.lines.map(x => ({ item_id: x.item_id, code: x.code, name: x.name, stock_kind: x.stock_kind, qty: x.qty, expires_on: x.expires_on })) : [];
  let pallets = b?.pallets.length ? b.pallets : [{ type: '', qty: '' }], charges = b ? b.charges.map(x => ({ ...x, qty: Number(x.qty) })) : [];
  const only = centers.length === 1 ? centers[0].id : '';

  acts.innerHTML = `<button type="button" class="btn" data-print>입고 명세서 인쇄</button>${b && !locked ? '<button type="button" class="btn warn" data-del>삭제</button>' : ''}${locked ? '' : `<button type="button" class="btn go" data-save>${b ? '저장' : '등록'}</button>`}`;
  page.innerHTML = `${locked ? '<div class="note orange">확정한 품목이 있어 고칠 수 없습니다. 고치려면 입고 확정에서 먼저 확정을 취소하세요.</div>' : ''}
  ${card(b ? `${b.slip_no}` : '입고 정보', `<div class="in" data-head><div class="form">
    ${field('입고 등록일', '', b?.reg_date || day(), { attr: 'disabled' })}${field('입고 예정일', 'due_date', b?.due_date || day(), { type: 'date' })}${select('고객사', 'company_id', opts(customers, b?.company_id, '고르세요'))}${select('입고 센터', 'center_id', opts(centers, b?.center_id ?? only, '고르세요'))}
    ${field('입고 담당자', '', '', { attr: 'disabled data-contact' })}${field('등록자', '', b ? b.created_by_name : state.user.name, { attr: 'disabled' })}
    ${select('입고 방법', 'method', nameOpts(l.choices.in_method, b?.method, '고르세요'))}${select('입고 단위', 'unit', nameOpts(l.choices.in_unit, b?.unit, '고르세요'))}${select('파레트 공급사', 'pallet_supplier_id', opts(partners, b?.pallet_supplier_id, '없음'))}</div>
    <div data-pallets></div><div class="form" style="grid-template-columns:repeat(auto-fit,minmax(240px,1fr))">${field('고객사용 비고', 'note_customer', b?.note_customer)}${field('내부 공유용 비고', 'note_internal', b?.note_internal)}${field('추가비 비고', 'note_charge', b?.note_charge)}</div></div>`,
    { note: '담당자는 센터 관리에서 자동으로 가져옵니다. 파레트 수량은 품목과 따로 적습니다.', acts: can('choice.edit') ? '<button type="button" class="btn sm" data-choice>항목 관리</button>' : '' })}
  <div data-lines></div><div data-charges></div>${card('사진·파일', `<div class="in">${b ? '<div data-files></div>' : '<p class="sub">입고를 등록하면 사진을 올릴 수 있습니다.</p>'}</div>`)}`;
  if (locked) page.querySelectorAll('[data-head] input, [data-head] select').forEach(x => { x.disabled = true; });

  const company = page.querySelector('[name=company_id]'), center = page.querySelector('[name=center_id]');
  const contact = () => { page.querySelector('[data-contact]').value = centers.find(c => c.id == center.value)?.contact_name || ''; };
  center.onchange = contact; contact();
  let before = company.value;
  company.onchange = async () => {
    if (lines.length && !await ask('고객사 바꾸기', '고객사를 바꾸면 넣어 둔 품목을 비웁니다.', '바꾸기')) { company.value = before; return; }
    before = company.value; lines = []; drawLines();
  };

  function drawPallets() {
    const el = page.querySelector('[data-pallets]');
    el.innerHTML = pallets.map((p, i) => `<div class="filter" style="margin-bottom:8px"><label class="field">파레트 종류<select data-pt="${i}"${locked ? ' disabled' : ''}>${nameOpts(l.choices.pallet_type, p.type, '없음')}</select></label><label class="field" style="flex-basis:110px">파레트 수량<input data-pq="${i}" inputmode="numeric" value="${esc(p.qty)}"${locked ? ' disabled' : ''}></label>${!locked && i === pallets.length - 1 ? '<button type="button" class="btn" data-padd>종류 추가</button>' : ''}</div>`).join('');
    el.querySelectorAll('[data-pt]').forEach(x => { x.onchange = () => { pallets[x.dataset.pt].type = x.value; }; });
    el.querySelectorAll('[data-pq]').forEach(x => { x.oninput = () => { pallets[x.dataset.pq].qty = x.value; }; });
    el.querySelector('[data-padd]')?.addEventListener('click', () => { pallets.push({ type: '', qty: '' }); drawPallets(); });
  }
  function drawLines() {
    const el = page.querySelector('[data-lines]'), total = () => lines.reduce((a, x) => a + (Number(String(x.qty).replace(/,/g, '')) || 0), 0), off = locked ? ' disabled' : '';
    el.innerHTML = card('입고 품목', table([['순번', 'n'], ['품목코드'], ['품목명'], ['재고 구분'], ['수량', 'n'], ['유통기한'], ['']], [...lines.map((x, i) => `<tr><td class="n">${i + 1}</td><td>${esc(x.code)}</td><td>${esc(x.name)}</td>
      <td><select data-k="${i}" aria-label="재고 구분"${off}>${nameOpts(kinds, x.stock_kind)}</select></td><td class="n"><input class="q" inputmode="numeric" data-q="${i}" aria-label="수량" value="${esc(x.qty)}"${off}></td><td><input type="date" data-e="${i}" aria-label="유통기한" value="${esc(x.expires_on)}"${off}></td><td>${locked ? '' : `<button type="button" class="btn sm" data-x="${i}">빼기</button>`}</td></tr>`),
      ...(lines.length ? [`<tr><td></td><td colspan="3"><b>합계 ${lines.length}줄</b></td><td class="n"><b data-total>${num(total())}</b></td><td colspan="2"></td></tr>`] : [])], '[품목 추가]나 엑셀로 품목을 넣으세요.'),
      { acts: locked ? '' : '<button type="button" class="btn" data-bulk>엑셀로 올리기</button><button type="button" class="btn" data-add>품목 추가</button>' });
    el.querySelectorAll('[data-k]').forEach(x => { x.onchange = () => { lines[x.dataset.k].stock_kind = x.value; }; });
    el.querySelectorAll('[data-q]').forEach(x => { x.oninput = () => { lines[x.dataset.q].qty = x.value; el.querySelector('[data-total]').textContent = num(total()); }; });
    el.querySelectorAll('[data-e]').forEach(x => { x.onchange = () => { lines[x.dataset.e].expires_on = x.value; }; });
    el.querySelectorAll('[data-x]').forEach(x => { x.onclick = () => { lines.splice(x.dataset.x, 1); drawLines(); }; });
    el.querySelector('[data-add]')?.addEventListener('click', () => company.value ? pick() : toast('고객사를 먼저 고르세요.', true));
    el.querySelector('[data-bulk]')?.addEventListener('click', () => company.value ? bulk() : toast('고객사를 먼저 고르세요.', true));
  }
  function drawCharges() {
    const el = page.querySelector('[data-charges]'), off = locked ? ' disabled' : '';
    el.innerHTML = card('추가비', table([['항목'], ['정산 등급'], ['수량', 'n'], ['']], charges.map((x, i) => `<tr><td><select data-c="name" data-i="${i}" aria-label="항목"${off}>${nameOpts(l.choices.charge, x.name, '고르세요')}</select></td><td><select data-c="grade" data-i="${i}" aria-label="정산 등급"${off}>${nameOpts(l.choices.grade, x.grade, '없음')}</select></td>
      <td class="n"><input class="q" data-c="qty" data-i="${i}" inputmode="decimal" aria-label="수량" value="${esc(x.qty)}"${off}></td><td>${locked ? '' : `<button type="button" class="btn sm" data-x="${i}">빼기</button>`}</td></tr>`), '추가비가 없습니다.'),
      { note: '항목과 수량만 적습니다. 단가와 정산은 ERP에서 계산합니다.', acts: locked ? '' : '<button type="button" class="btn" data-add>추가비 등록</button>' });
    el.querySelectorAll('[data-c]').forEach(x => { x.oninput = () => { charges[x.dataset.i][x.dataset.c] = x.value; }; });
    el.querySelectorAll('[data-x]').forEach(x => { x.onclick = () => { charges.splice(x.dataset.x, 1); drawCharges(); }; });
    el.querySelector('[data-add]')?.addEventListener('click', () => { charges.push({ name: '', grade: '', qty: 1 }); drawCharges(); });
  }
  drawPallets(); drawLines(); drawCharges();
  if (b) filesBox(page.querySelector('[data-files]'), 'inbound', b.id, { edit: true, rows: b.files });
  page.querySelector('[data-choice]')?.addEventListener('click', () => choicesModal(['in_method', 'in_unit', 'pallet_type', 'stock_kind', 'charge', 'grade'], () => { Object.assign(l.choices, state.look.choices); kinds.splice(0, 99, ...state.look.choices.stock_kind); drawPallets(); drawLines(); drawCharges(); for (const [n, k] of [['method', 'in_method'], ['unit', 'in_unit']]) { const s = page.querySelector(`[name=${n}]`); s.innerHTML = nameOpts(l.choices[k], s.value, '고르세요'); } }).catch(fail));

  const add = (i, more = {}) => lines.push({ item_id: i.id, code: i.code, name: i.name, stock_kind: kinds[0] || '', qty: '', expires_on: '', ...more });
  function pick() {
    const m = modal('품목 추가', '<form class="filter"><label class="field grow">품목명·품목코드·바코드<input name="q"></label><button class="btn">조회</button></form><div data-out></div>', { foot: '<button type="button" class="btn go" data-close>다 골랐습니다</button>' });
    const search = async () => {
      const r = await api('/items', { query: { company_id: company.value, active: 1, q: m.el.querySelector('[name=q]').value } });
      const out = m.el.querySelector('[data-out]');
      out.innerHTML = table([['품목'], ['']], r.rows.map(i => `<tr><td>${esc(i.name)}<small>${esc(i.code)}</small></td><td class="n"><button type="button" class="btn sm" data-id="${i.id}">넣기</button></td></tr>`), '조건에 맞는 품목이 없습니다. 품목 관리에서 먼저 등록하세요.') + (r.total > r.rows.length ? `<p class="sub">${num(r.total)}개 가운데 ${r.rows.length}개만 보입니다. 이름으로 찾아 주세요.</p>` : '');
      out.querySelectorAll('[data-id]').forEach(x => { x.onclick = () => { add(r.rows.find(i => i.id == x.dataset.id)); x.textContent = '넣음'; drawLines(); }; });
    };
    m.el.querySelector('form').onsubmit = e => { e.preventDefault(); run(e.submitter, search); };
    search().catch(fail);
  }
  function bulk() {
    const m = modal('엑셀로 품목 넣기', `<label class="field">엑셀 파일 (.xlsx, .csv)<input type="file" accept=".xlsx,.csv" style="padding:8px 0"></label><div class="note">첫 줄 제목: 품목코드, 재고구분, 수량, 유통기한. 재고구분이 비면 ${esc(kinds[0])}으로 넣습니다.</div><div data-out></div>`, { foot: '<button type="button" class="btn" data-form>양식 받기</button>' });
    m.el.querySelector('[data-form]').onclick = () => download(makeXlsx([['품목코드', '재고구분', '수량', '유통기한'], [SAMPLE, kinds[0], 100, '2027-12-31']], { widths: [18, 12, 10, 14] }), '입고_품목양식.xlsx');
    m.el.querySelector('input').onchange = async e => {
      try {
        if (!e.target.files[0]) return;
        const [head = [], ...rows] = await readSheet(e.target.files[0]), at = (...n) => head.findIndex(h => n.includes(String(h).replace(/\s/g, '')));
        const [c, k, q, x] = [at('품목코드', '상품코드'), at('재고구분'), at('수량', '입고수량'), at('유통기한')];
        if (c < 0 || q < 0) throw new Error('첫 줄에 품목코드와 수량 제목이 있어야 합니다.');
        const r = await api('/items', { query: { company_id: company.value, active: 1, all: 1 } }), by = new Map(r.rows.map(i => [i.code.toLowerCase(), i])), bad = [], found = [];
        rows.forEach((v, n) => {
          const code = String(v[c] ?? '').trim(), qty = Number(String(v[q] ?? '').replace(/,/g, '')), kind = String((k >= 0 && v[k]) || kinds[0]).trim(), exp = x >= 0 ? excelDay(v[x]) : '';
          if (!v.some(z => String(z ?? '').trim()) || code === SAMPLE) return;
          const why = !by.has(code.toLowerCase()) ? `품목코드 ${code || '(빈칸)'} 가 등록되어 있지 않습니다.` : !Number.isInteger(qty) || qty < 1 ? '수량을 1 이상으로 적어 주세요.' : !kinds.includes(kind) ? `재고구분 ${kind} 이 목록에 없습니다.` : exp === null ? '유통기한을 2027-12-31 처럼 적어 주세요.' : '';
          why ? bad.push([n + 2, why]) : found.push([by.get(code.toLowerCase()), { qty, stock_kind: kind, expires_on: exp }]);
        });
        if (bad.length) { m.el.querySelector('[data-out]').innerHTML = '<div class="note orange">고칠 줄이 있어 아직 넣지 않았습니다.</div>' + table([['엑셀 줄', 'n'], ['고칠 것']], bad.map(([n, t]) => `<tr><td class="n">${n}</td><td>${esc(t)}</td></tr>`)); return; }
        found.forEach(([i, more]) => add(i, more)); drawLines(); m.close(); toast(`${found.length}줄을 넣었습니다.`);
      } catch (err) { fail(err); }
    };
  }

  const body = () => ({ ...values(page.querySelector('[data-head]')), lines, charges, pallets: pallets.filter(p => p.type || p.qty) });
  acts.querySelector('[data-print]').onclick = () => {
    const pickName = s => s.selectedOptions[0]?.value ? s.selectedOptions[0].textContent : '', v = body();
    if (!lines.length) return toast('품목을 먼저 넣어 주세요.', true);
    slipSheet({ slip_no: b?.slip_no || '등록 전', company: pickName(company), center: pickName(center), ...v, lines });
  };
  acts.querySelector('[data-save]')?.addEventListener('click', e => run(e.target, async () => {
    const r = await api(b ? `/inbounds/${b.id}` : '/inbounds', { method: b ? 'PUT' : 'POST', body: body() });
    toast(`${r.slip_no} ${b ? '저장했습니다' : '등록했습니다'}.`);
    if (!b) location.hash = `#/inbound-form/${r.id}`;
  }, page));
  acts.querySelector('[data-del]')?.addEventListener('click', async e => {
    if (await ask('입고 삭제', `${b.slip_no} 전표와 올린 사진을 지웁니다. 되돌릴 수 없습니다.`, '삭제', true)) run(e.target, async () => { await api(`/inbounds/${b.id}`, { method: 'DELETE' }); toast('지웠습니다.'); location.hash = '#/inbound-confirm'; });
  });
}

/** 엑셀 날짜 숫자(46000 …)나 글자 → YYYY-MM-DD. 빈칸 '', 못 읽으면 null */
export function excelDay(v) {
  const s = String(v ?? '').trim();
  if (!s) return '';
  if (/^\d{5}(\.\d+)?$/.test(s)) return new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 864e5).toISOString().slice(0, 10);
  const m = s.match(/^(\d{4})[-./ ]+(\d{1,2})[-./ ]+(\d{1,2})\.?$/) || s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return null;
  const d = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`, x = new Date(d + 'T00:00:00Z');
  return !isNaN(x) && x.toISOString().slice(0, 10) === d ? d : null;
}

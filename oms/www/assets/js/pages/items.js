// 품목 관리: 조회, 등록, 엑셀 일괄 등록
import { api, can, card, esc, fail, field, look, modal, nameOpts, num, opts, pill, printPages, run, select, state, table, toast, values } from '../core.js';
import { choicesModal } from '../choices.js';
import { code128 } from '../barcode.js';
import { filesBox } from '../files.js';
import { download, makeXlsx, readSheet } from '../xlsx.js';

const COLS = [['code', '품목코드'], ['name', '품목명'], ['brand', '브랜드'], ['category', '카테고리'], ['is_package', '패키지여부'], ['barcode', '바코드'], ['serial', '시리얼'], ['box_qty', '박스입수'], ['inner_qty', '내품수량'], ['pallet_qty', '파레트입수'],
  ['width', '가로'], ['depth', '세로'], ['height', '높이'], ['weight', '무게'], ['grade', '정산등급'], ['active', '사용여부']];
export const SAMPLE = 'SAMPLE-001'; // 양식의 예시 줄. 지우지 않고 올려도 저장하지 않음
const plain = s => String(s ?? '').replace(/\(.*?\)|\s/g, '').replace('팔레트', '파레트').toLowerCase();
const ALIAS = { 정산코드: 'grade', 상품코드: 'code', 상품명: 'name', 바코드번호: 'barcode' };

/** 엑셀 줄 → 서버로 보낼 줄. 첫 줄 제목으로 칸을 찾고, 파일에 없는 칸은 보내지 않음 */
export function toRows(sheet) {
  const head = (sheet[0] || []).map(t => COLS.find(([, n]) => plain(n) === plain(t))?.[0] || ALIAS[plain(t)] || null);
  const missing = ['code', 'name'].filter(k => !head.includes(k)).map(k => COLS.find(c => c[0] === k)[1]);
  if (missing.length) throw new Error(`첫 줄에 ${missing.join(', ')} 제목이 없습니다. 양식을 받아 맞춰 주세요.`);
  return sheet.slice(1).map((r, i) => {
    const o = { line: i + 2 };
    head.forEach((k, c) => { if (k && !(k in o)) o[k] = String(r[c] ?? '').trim(); });
    if ('is_package' in o) o.is_package = /^(1|y|yes|예|o|세트|패키지|true)$/i.test(o.is_package) ? 1 : 0;
    if ('active' in o) o.active = /^(0|n|no|미사용|중지|false)$/i.test(o.active) ? 0 : 1;
    return o;
  }).filter(o => o.code !== SAMPLE && COLS.some(([k]) => !['is_package', 'active'].includes(k) && o[k]));
}

export async function render({ page, acts }) {
  const l = await look(), edit = can('item.edit'), staff = !!l.companies.length, f = { active: '1', page: 1 };
  const customers = l.companies.filter(c => c.kind === 'customer' && Number(c.active));
  acts.innerHTML = `<button type="button" class="btn" data-xlsx>엑셀 받기</button>${can('choice.edit') ? '<button type="button" class="btn" data-choice>항목 관리</button>' : ''}${edit ? '<button type="button" class="btn" data-bulk>엑셀로 올리기</button><button type="button" class="btn go" data-new>품목 등록</button>' : ''}`;
  page.innerHTML = `<form class="filter">${staff ? select('고객사', 'company_id', opts(customers, '', '전체')) : ''}<label class="field grow">품목명·품목코드·바코드<input name="q"></label>${field('브랜드', 'brand')}
    ${staff ? select('정산 등급', 'grade', opts(l.choices.grade, '', '전체')) : ''}${select('패키지', 'is_package', opts([{ id: 1, name: '패키지만' }, { id: 0, name: '낱개만' }], '', '전체'))}${select('사용 여부', 'active', opts([{ id: 1, name: '사용' }, { id: 0, name: '미사용' }], '1', '전체'))}<button class="btn">조회</button></form><div data-list></div>`;
  const box = page.querySelector('[data-list]');
  const load = async () => {
    const r = await api('/items', { query: f }), last = Math.max(1, Math.ceil(r.total / r.size));
    box.innerHTML = card(`품목 ${num(r.total)}개`, table([['품목'], ...(staff ? [['고객사']] : []), ['브랜드'], ['카테고리'], ['패키지'], ['박스 입수', 'n'], ['내품 수량', 'n'], ['파레트 입수', 'n'], ['세변합 cm', 'n'], ['무게 kg', 'n'], ['CBM', 'n'], ['정산 등급'], ['상태']], r.rows.map(i => `<tr class="${i.active ? '' : 'off'}">
      <td class="item">${edit ? `<button type="button" class="link" data-id="${i.id}">${esc(i.name)}</button>` : esc(i.name)}<small>${esc(i.code)}${Number(i.file_count) ? `, 매뉴얼 ${i.file_count}개` : ''}</small></td>${staff ? `<td>${esc(i.company_name)}</td>` : ''}<td>${esc(i.brand)}</td><td>${esc(i.category)}</td><td>${i.is_package ? '패키지' : ''}</td>
      <td class="n">${num(i.box_qty)}</td><td class="n">${num(i.inner_qty)}</td><td class="n">${num(i.pallet_qty)}</td><td class="n">${i.girth == null ? '' : num(i.girth, 1)}</td><td class="n">${i.weight == null ? '' : num(i.weight, 1)}</td><td class="n">${i.cbm == null ? '' : num(i.cbm, 3)}</td><td>${esc(i.grade)}</td><td>${i.active ? pill('사용', 'green') : pill('미사용')}</td></tr>`), '조건에 맞는 품목이 없습니다.'),
      { acts: last > 1 ? `<button type="button" class="btn sm" data-go="${f.page - 1}"${f.page <= 1 ? ' disabled' : ''}>이전</button><span style="align-self:center">${f.page} / ${last}</span><button type="button" class="btn sm" data-go="${f.page + 1}"${f.page >= last ? ' disabled' : ''}>다음</button>` : '' });
    box.querySelectorAll('[data-go]').forEach(b => { b.onclick = () => { f.page = Number(b.dataset.go); load().catch(fail); }; });
    box.querySelectorAll('[data-id]').forEach(b => { b.onclick = () => form(r.rows.find(x => x.id == b.dataset.id)); });
  };
  page.querySelector('form').onsubmit = e => { e.preventDefault(); Object.assign(f, values(e.target), { page: 1 }); run(e.submitter, load); };
  acts.querySelector('[data-choice]')?.addEventListener('click', () => choicesModal(['grade', 'category']).catch(fail));
  acts.querySelector('[data-new]')?.addEventListener('click', () => form(null));
  acts.querySelector('[data-bulk]')?.addEventListener('click', bulk);
  acts.querySelector('[data-xlsx]').onclick = e => run(e.target, async () => {
    const r = await api('/items', { query: { ...f, all: 1, page: 1 } });
    download(makeXlsx([['고객사', ...COLS.map(c => c[1]), '세변합', 'CBM'], ...r.rows.map(i => [i.company_name, ...COLS.map(([k]) => k === 'is_package' ? (i[k] ? '예' : '') : k === 'active' ? (i[k] ? '사용' : '미사용') : i[k]), i.girth, i.cbm])], { sheet: '품목' }), '품목.xlsx');
    if (r.total > r.rows.length) toast(`5,000줄까지만 받았습니다. (전체 ${num(r.total)}개) 고객사를 골라 나눠 받으세요.`, true);
  });
  await load();

  function form(i) {
    const c = state.look.choices;
    const m = modal(i ? i.name : '품목 등록', `<div class="form">
      ${i ? field('고객사', '', i.company_name, { attr: 'disabled' }) : select('고객사', 'company_id', opts(customers, f.company_id, '고르세요'))}${field('품목명', 'name', i?.name, { cls: 'w2' })}
      <div class="field"><label for="code">품목코드</label><div style="display:flex;gap:6px"><input id="code" name="code" value="${esc(i?.code)}"><button type="button" class="btn" data-code title="영문·숫자 10자리">자동</button></div></div>
      ${field('브랜드', 'brand', i?.brand)}${select('카테고리', 'category', nameOpts(c.category, i?.category, '없음'))}${select('정산 등급', 'grade', nameOpts(c.grade, i?.grade, '없음'))}${select('패키지 여부', 'is_package', opts([{ id: 0, name: '아니요' }, { id: 1, name: '예' }], i?.is_package ?? 0))}
      ${field('바코드', 'barcode', i?.barcode)}${field('시리얼', 'serial', i?.serial)}</div>
      <div class="form" style="grid-template-columns:repeat(auto-fill,minmax(110px,1fr))">${[['박스 입수', 'box_qty'], ['내품 수량', 'inner_qty'], ['파레트 입수', 'pallet_qty'], ['가로 cm', 'width'], ['세로 cm', 'depth'], ['높이 cm', 'height'], ['무게 kg', 'weight']].map(([t, k]) => field(t, k, i?.[k], { attr: 'inputmode="decimal"' })).join('')}
      ${i ? select('사용 여부', 'active', opts([{ id: 1, name: '사용' }, { id: 0, name: '미사용' }], i.active)) : ''}</div>
      <div class="note" data-calc></div>${i ? '<div><h2 style="margin-bottom:10px">조립 매뉴얼</h2><div data-files></div></div>' : '<p class="sub">조립 매뉴얼 사진과 파일은 저장한 뒤 품목을 다시 열어 올립니다.</p>'}`,
      { wide: true, foot: `${i ? '<button type="button" class="btn" data-label>바코드 라벨 인쇄</button>' : ''}<button type="button" class="btn go" data-save>저장</button>` });
    const calc = () => { const v = values(m.el), [w, d, h] = ['width', 'depth', 'height'].map(k => Number(v[k])); m.el.querySelector('[data-calc]').innerHTML = w && d && h ? `세변합 <b>${num(w + d + h, 1)} cm</b>, CBM <b>${num(w * d * h / 1e6, 3)}</b>` : '가로, 세로, 높이를 적으면 세변합과 CBM을 계산합니다.'; };
    m.el.addEventListener('input', calc); calc();
    m.el.querySelector('[data-code]').onclick = e => run(e.target, async () => { m.el.querySelector('[name=code]').value = (await api('/items/new-code')).code; });
    if (i) filesBox(m.el.querySelector('[data-files]'), 'item', i.id, { edit: true, onChange: () => load().catch(fail) });
    m.el.querySelector('[data-label]')?.addEventListener('click', () => {
      const v = values(m.el), code = v.barcode || v.code, svg = code128(code);
      if (!svg) return toast('바코드는 영문, 숫자, 기호로만 만들 수 있습니다.', true);
      printPages([`<div class="label"><table><tr><th>품목명</th><td>${esc(v.name)}</td></tr><tr><th>품목코드</th><td>${esc(v.code)}</td></tr>${v.serial ? `<tr><th>시리얼</th><td>${esc(v.serial)}</td></tr>` : ''}</table>${svg}<div class="code">${esc(code)}</div></div>`], '127mm 80mm', '3mm');
    });
    m.el.querySelector('[data-save]').onclick = e => run(e.target, async () => {
      const v = values(m.el); v.is_package = Number(v.is_package); if (i) v.active = Number(v.active);
      await api(i ? `/items/${i.id}` : '/items', { method: i ? 'PUT' : 'POST', body: v });
      m.close(); toast('저장했습니다.'); await load();
    }, m.el);
  }

  function bulk() {
    const m = modal('엑셀로 품목 올리기', `<div class="form">${select('고객사', 'company_id', opts(customers, f.company_id, '고르세요'))}<label class="field w2">엑셀 파일 (.xlsx, .csv)<input type="file" accept=".xlsx,.csv" data-file style="padding:8px 0"></label></div>
      <div class="note">품목코드가 같으면 새 내용으로 바뀌고, 파일에 없는 칸은 그대로 둡니다. 틀린 줄이 하나라도 있으면 아무것도 저장하지 않고 알려 드립니다.</div><div data-out></div>`,
      { wide: true, foot: '<button type="button" class="btn" data-form>양식 받기</button><button type="button" class="btn go" data-save disabled>올리기</button>' });
    let rows = [];
    const out = m.el.querySelector('[data-out]'), save = m.el.querySelector('[data-save]');
    m.el.querySelector('[data-form]').onclick = () => download(makeXlsx([COLS.map(c => c[1]), [SAMPLE, '예시 품목 (올릴 때 빠집니다)', '브랜드', '', '', '8800000000011', '', 1, 1, 40, 65, 45, 10, 7.8, '', '사용']], { sheet: '품목', widths: COLS.map((c, i) => i === 1 ? 30 : 13) }), '품목_등록양식.xlsx');
    m.el.querySelector('[data-file]').onchange = async e => {
      rows = []; save.disabled = true; out.innerHTML = '';
      if (!e.target.files[0]) return;
      try { rows = toRows(await readSheet(e.target.files[0])); } catch (x) { return fail(x); }
      save.disabled = !rows.length;
      out.innerHTML = `<h2 style="margin-bottom:8px">${num(rows.length)}줄을 읽었습니다${rows.length > 5 ? ' (앞 5줄)' : ''}</h2>` + table(COLS.filter(([k]) => rows.some(r => k in r)).map(c => [c[1]]), rows.slice(0, 5).map(r => `<tr>${COLS.filter(([k]) => rows.some(x => k in x)).map(([k]) => `<td>${esc(k === 'is_package' ? (r[k] ? '예' : '') : k === 'active' ? (r[k] ? '사용' : '미사용') : r[k])}</td>`).join('')}</tr>`), '읽을 줄이 없습니다.');
    };
    save.onclick = () => run(save, async () => {
      try {
        const r = await api('/items/bulk', { method: 'POST', body: { company_id: m.el.querySelector('[name=company_id]').value, rows } });
        m.close(); toast(`새로 ${num(r.new)}개, 바뀐 것 ${num(r.changed)}개, 그대로 ${num(r.same)}개입니다.`); await load();
      } catch (e) {
        if (!Array.isArray(e.fields?.rows)) throw e;
        out.innerHTML = `<div class="note orange">${esc(e.message)}</div>` + table([['엑셀 줄', 'n'], ['고칠 것']], e.fields.rows.map(x => `<tr><td class="n">${x.line}</td><td>${esc(x.message)}</td></tr>`));
      }
    }, m.el);
  }
}

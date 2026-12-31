// 센터 등록 (우리 센터, 고객사 물류센터·DC·공장·항만 등). 배차의 센터·상차지·하차지, 직원 소속에 같이 씀
import { api, bindPhone, can, esc, fail, formData, icon, lookups, modal, options, phoneNo, showErrors, state, toast } from '../core.js';
import { joinAddress, openOnClick, regionLabel, roadFirst, searchAddress, searchText } from '../address.js';
import { download, makeXlsx, readSheet } from '../xlsx.js';
import { editPartner } from './partners.js';
import { photoBox, photoCount } from '../photo-box.js';

const filter = { q: '', op: '', sido: '', active: '' }; // 다른 메뉴에 갔다 와도 검색 조건 유지

export async function render(page, actions) {
  const editable = can('master.edit');
  const L = editable ? await lookups(true) : {}; // 조회만 되면 고를 목록이 필요 없음 (배차 권한이 없어도 열리게)
  if (editable) {
    actions.innerHTML = `<button type="button" class="btn" data-import>엑셀 일괄 등록</button><button type="button" class="btn primary" data-new>${icon.plus}센터 등록</button>`;
    actions.querySelector('[data-new]').onclick = () => edit(null);
    actions.querySelector('[data-import]').onclick = () => importCenters({ onDone: () => load() });
  }
  // 센터 조회: 센터명·센터코드(메모)·주소·담당자 글자 검색 + 운영사·시도·상태 거르기 (화면 안에서 바로 걸러 보여 줌)
  let items = [];
  page.innerHTML = `<section class="card">
      <div style="padding:14px 16px;border-bottom:1px solid var(--line);display:flex;flex-wrap:wrap;gap:10px;align-items:center">
        <input class="inp" data-q placeholder="센터명, 센터코드, 주소, 담당자 검색" aria-label="센터 검색" value="${esc(filter.q)}" style="flex:1 1 260px;max-width:420px">
        <select class="inp" data-op aria-label="운영사" style="width:auto"></select>
        <select class="inp" data-sido aria-label="시도" style="width:auto"></select>
        <select class="inp" data-active aria-label="상태" style="width:auto">${[['', '모든 상태'], ['1', '사용'], ['0', '중지']].map(([k, l]) => `<option value="${k}"${filter.active === k ? ' selected' : ''}>${l}</option>`).join('')}</select>
        <span class="sub" data-count style="margin-left:auto"></span>
      </div>
      <div class="scroll-x" data-list></div>
    </section>`;
  const $ = k => page.querySelector(k);
  const opName = c => c.operator_name || '운영사 없음';
  const pick = (sel, list, all, cur) => { sel.innerHTML = `<option value="">${all}</option>` + list.map(x => `<option${x === cur ? ' selected' : ''}>${esc(x)}</option>`).join(''); };
  function draw() {
    const words = searchText(filter.q).split(/\s+/).filter(Boolean);
    const rows = items.filter(c => (!filter.op || opName(c) === filter.op) && (!filter.sido || c.sido === filter.sido) && (filter.active === '' || String(c.active) === filter.active)
      && words.every(w => [c.name, c.memo, c.address, c.address_alt, c.address_detail, c.contact_name, c.contact_phone, opName(c), regionLabel(c.sido, c.sigungu, c.dong)].map(searchText).join('|').replace(/\s+/g, '').includes(w)));
    $('[data-count]').textContent = (rows.length === items.length ? `${items.length}곳` : `${rows.length}곳 / 전체 ${items.length}곳`) + ` · 사진 등록 ${rows.filter(c => c.photos || c.files).length}곳`;
    $('[data-list]').innerHTML = rows.length ? `<table class="t mid"><thead><tr><th class="r">순번</th><th>센터명</th><th>운영사</th><th>주소</th><th>주소구분</th><th>담당자</th><th>연락처</th><th>메모</th><th>상태</th><th>사진 수량</th></tr></thead><tbody>
      ${rows.map((c, i) => `<tr class="click" data-c="${c.id}"><td class="r sub">${i + 1}</td><td><b style="${c.active == 1 ? '' : 'color:var(--muted)'}">${esc(c.name)}</b></td><td>${c.operator_name ? esc(c.operator_name) : '<span class="pill orange">운영사 없음</span>'}</td><td class="wrap">${addrCell(c)}</td><td>${esc(regionLabel(c.sido, c.sigungu, c.dong) || '—')}</td><td>${esc(c.contact_name || '—')}</td><td>${esc(c.contact_phone || '—')}</td><td class="wrap sub">${esc(c.memo || '')}</td><td>${c.active == 1 ? '<span class="pill green">사용</span>' : '<span class="pill">중지</span>'}</td><td style="text-align:center">${photoCount(c)}</td></tr>`).join('')}
      </tbody></table>` : `<div class="empty">${items.length ? '조건에 맞는 센터가 없습니다.' : '등록된 센터가 없습니다.'}</div>`;
    $('[data-list]').querySelectorAll('[data-c]').forEach(tr => { tr.onclick = () => edit(items.find(x => String(x.id) === tr.dataset.c)); });
  }
  async function load() {
    ({ items } = await api('/centers'));
    if (!page.isConnected) return;
    const uniq = a => [...new Set(a.filter(Boolean))].sort((x, y) => x.localeCompare(y, 'ko'));
    pick($('[data-op]'), uniq(items.map(opName)), '모든 운영사', filter.op);
    pick($('[data-sido]'), uniq(items.map(c => c.sido)), '모든 시도', filter.sido);
    draw();
  }
  let t;
  $('[data-q]').oninput = e => { clearTimeout(t); t = setTimeout(() => { filter.q = e.target.value.trim(); draw(); }, 150); };
  $('[data-op]').onchange = e => { filter.op = e.target.value; draw(); };
  $('[data-sido]').onchange = e => { filter.sido = e.target.value; draw(); };
  $('[data-active]').onchange = e => { filter.active = e.target.value; draw(); };
  const edit = x => editCenter(x, { L, onSaved: load });
  await load().catch(fail);
}

/** 센터 등록·수정 팝업. 배차 등록 팝업에서도 바로 띄움 (L: 기준정보, onSaved: 저장 뒤 할 일) */
/** 운영사로 고를 수 있는 거래처 = 고객사·운영사·협력사 모두 (12-26 사용자). 이름 옆에 구분을 함께 */
const opList = ops => (ops || []).map(o => ({ ...o, name: `${o.name} · ${[o.is_customer == 1 && '고객사', o.is_operator == 1 && '운영사', o.is_carrier == 1 && '협력사'].filter(Boolean).join('·')}` }));
export function editCenter(x, { L, onSaved } = {}) {
  x = x || { active: 1 };
  const editable = can('master.edit'); // 조회만 되면 내용과 사진만 봄
  let shots = null, done = false;
  const m = modal(`센터 ${!editable ? '정보' : x.id ? '수정' : '등록'}`, `<div class="crew-cols"><form class="grid g2" data-f>
    <label class="field">센터명<input class="inp" name="name" value="${esc(x.name || '')}" placeholder="예: 이천센터, 다온 부산 사상 DC"></label>
    <label class="field">운영사 (필수)<select class="inp" name="operator_id">${options(editable ? opList(L.operators) : [{ id: x.operator_id, name: x.operator_name || '' }], x.operator_id, { empty: '선택' })}</select><span class="sub">거래처 관리의 고객사·운영사·협력사</span></label>
    <div class="field" style="grid-column:1/-1"><span>주소</span><div style="display:flex;gap:6px"><input class="inp" name="address" value="${esc(x.address || '')}" style="flex:1"><button type="button" class="btn" data-search>주소 검색</button></div>
      <input type="hidden" name="sido" value="${esc(x.sido || '')}"><input type="hidden" name="sigungu" value="${esc(x.sigungu || '')}"><input type="hidden" name="dong" value="${esc(x.dong || '')}"><input type="hidden" name="address_alt" value="${esc(x.address_alt || '')}">
      <span class="sub" data-region>${x.sido ? '주소구분: ' + esc(regionLabel(x.sido, x.sigungu, x.dong)) : '주소 검색으로 고르세요. 주소구분이 읍면동까지 잡혀야 등록됩니다'}</span></div>
    <label class="field" style="grid-column:1/-1">상세 주소<input class="inp" name="address_detail" maxlength="100" value="${esc(x.address_detail || '')}" placeholder="동·층·호수 등 (예: B동 2층 3번 도크)"></label>
    <label class="field">담당자<input class="inp" name="contact_name" value="${esc(x.contact_name || '')}"></label>
    <label class="field">연락처<input class="inp" name="contact_phone" value="${esc(x.contact_phone || '')}"></label>
    <label class="field" style="grid-column:1/-1">메모<input class="inp" name="memo" value="${esc(x.memo || '')}" placeholder="예: 하차 07~16시, 도크 3번"></label>
    <label style="display:flex;gap:8px;align-items:center;font-size:13px"><input type="checkbox" name="active" ${x.active == 1 ? 'checked' : ''}>사용</label>
  </form><aside class="crew-photos" data-photos aria-label="사진·파일"></aside></div>`, {
    wide: true, footer: editable ? '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' : '<button type="button" class="btn" data-close>닫기</button>',
    canClose: () => shots?.busy ? confirm('사진이나 파일을 올리는 중입니다. 그만두고 닫을까요?') : done || !shots?.waiting() || confirm('고른 사진·파일이 저장되지 않았습니다. 닫을까요?'),
    onClose: () => { shots?.stop(); if (shots?.changed && !done) Promise.resolve(onSaved?.()).catch(fail); },
  });
  m.el.classList.add('center-pop');
  const form = m.el.querySelector('[data-f]'), ok = m.el.querySelector('[data-ok]'), hold = on => { if (ok) ok.disabled = on; };
  shots = photoBox(m.el.querySelector('[data-photos]'), { name: x.name || '센터', at: x.id ? `/centers/${x.id}/photos` : null, one: '/center-photos' }, hold);
  if (!editable) { form.querySelectorAll('input, select, button').forEach(i => { i.disabled = true; i.placeholder = ''; }); return; }
  bindPhone(form.contact_phone);
  openOnClick(form.address, m.el.querySelector('[data-search]'));
  form.address.oninput = () => { form.address_alt.value = ''; form.sido.value = ''; form.sigungu.value = ''; form.dong.value = ''; m.el.querySelector('[data-region]').textContent = '저장할 때 주소에서 지역을 읽습니다'; };
  m.el.querySelector('[data-search]').onclick = async () => {
    try {
      const a = await searchAddress(form.address.value.replace(/\s*\([^)]*\)/g, '').trim()); form.address.focus(); if (!a) return;
      form.address.value = a.address; form.address_alt.value = a.alt || ''; form.sido.value = a.sido; form.sigungu.value = a.sigungu; form.dong.value = a.dong; form.address_detail.focus();
      m.el.querySelector('[data-region]').textContent = '주소구분: ' + regionLabel(a.sido, a.sigungu, a.dong);
    } catch (e) { fail(e); }
  };
  ok.onclick = async () => {
    hold(true);
    let made;
    try {
      if (x.id) await api(`/centers/${x.id}`, { method: 'PUT', body: formData(form) });
      else made = await api('/centers', { method: 'POST', body: formData(form) });
    } catch (e) { hold(false); showErrors(form, e); return; }
    done = true;
    const left = made ? await shots.flush(`/centers/${made.id}/photos`) : 0;
    m.close();
    if (left) toast(`센터는 등록했지만 사진·파일 ${left}개를 올리지 못했습니다. 센터를 열어 다시 올려 주세요.`, true);
    else toast('저장했습니다.');
    try { await lookups(true); await onSaved?.(); } catch (e) { fail(e); }
  };
}

// 목록 주소: 도로명(신주소)을 위, 지번(구주소)을 아래 작게 (12-21 사용자 요청)
function addrCell(c) {
  if (!c.address) return '—';
  const [top, below] = roadFirst(c);
  const noRoad = !/[가-힣0-9](로|길)\s*\d+(?:-\d+)?(?![\d가])/.test(`${c.address} ${c.address_alt || ''}`.replace(/\([^)]*\)/g, ''));
  return esc(joinAddress(top, c.address_detail)) + (noRoad ? ' <span class="pill orange" title="센터를 열어 [주소 검색]으로 도로명 주소를 골라 저장하세요">도로명 없음</span>' : '') + (below ? `<br><span class="sub">${esc(below)}</span>` : '');
}

// ---- 엑셀 일괄 등록 (12-21 사용자 요청) ----
// 한 줄 등록과 같은 검사(운영사·주소·읍면동 필수, 같은 이름·같은 주소 막기)를 서버가 줄마다 함. 먼저 확인만 하고, 통과한 줄만 등록
const IMPORT_COLS = [
  ['name', '센터명(필수)', 18], ['operator', '운영사(필수)', 14], ['address', '주소(필수)', 40], ['address_detail', '상세 주소', 18],
  ['contact_name', '담당자', 10], ['contact_phone', '연락처', 15], ['memo', '메모', 30],
]; // 사용 여부 칸은 없음: 엑셀로 올린 센터는 모두 '사용' (12-21 사용자)
const HEAD_KEY = { 센터명: 'name', 센터: 'name', 운영사: 'operator', 주소: 'address', 상세주소: 'address_detail', 세부주소: 'address_detail', 담당자: 'contact_name', 연락처: 'contact_phone', 전화번호: 'contact_phone', 메모: 'memo', 비고: 'memo' };
const headKey = h => HEAD_KEY[String(h || '').replace(/\(.*?\)|\s|\*/g, '')];

/** 시트 → [{row(엑셀 줄 번호), name, operator, ...}] */
function sheetRows(sheet) {
  const hi = sheet.findIndex(r => r.some(c => headKey(c) === 'name'));
  if (hi < 0) throw new Error('첫 줄에 "센터명" 제목이 있는 양식을 써 주세요. [양식 내려받기]로 받은 파일에 적으면 됩니다.');
  const keys = sheet[hi].map(headKey);
  for (const need of ['name', 'operator', 'address']) if (!keys.includes(need)) throw new Error(`"${IMPORT_COLS.find(c => c[0] === need)[1].replace('(필수)', '')}" 열이 없습니다.`);
  const out = [];
  sheet.slice(hi + 1).forEach((r, i) => {
    const o = { row: hi + i + 2 };
    keys.forEach((k, j) => { if (k) o[k] = String(r[j] ?? '').trim(); });
    // 엑셀이 숫자로 바꿔 맨 앞 0이 빠진 전화번호 되살림 (예: 1012345678 → 01012345678)
    if (/^[1-9]\d{8,9}$/.test(o.contact_phone || '')) o.contact_phone = '0' + o.contact_phone;
    if (/^0\d{8,10}$/.test(o.contact_phone || '')) o.contact_phone = phoneNo(o.contact_phone);
    if (Object.entries(o).some(([k, v]) => k !== 'row' && v)) out.push(o);
  });
  return out;
}

/** 파일 안 중복: 같은 센터명, 같은 주소+상세 주소 → Map(엑셀 줄 → 이유). 먼저 나온 줄은 그대로 두고 뒤 줄을 뺌 */
function fileDuplicates(rows) {
  const SIDO = { 서울특별시: '서울', 부산광역시: '부산', 대구광역시: '대구', 인천광역시: '인천', 광주광역시: '광주', 대전광역시: '대전', 울산광역시: '울산', 세종특별자치시: '세종', 경기도: '경기', 강원도: '강원', 강원특별자치도: '강원', 충청북도: '충북', 충청남도: '충남', 전라북도: '전북', 전북특별자치도: '전북', 전라남도: '전남', 경상북도: '경북', 경상남도: '경남', 제주특별자치도: '제주' };
  const addrKey = (a, d) => { const t = `${a || ''} ${d || ''}`.replace(/\([^)]*\)/g, ' ').trim().split(/\s+/); if (SIDO[t[0]]) t[0] = SIDO[t[0]]; return t.join('').replace(/,/g, ''); };
  const names = new Map(), addrs = new Map(), out = new Map();
  for (const x of rows) {
    // 센터명이 같아도 운영사가 다르면 다른 센터
    const n = (x.name || '').trim() ? `${(x.name || '').trim()}|${(x.operator || '').replace(/\s+/g, '')}` : '', a = x.address ? addrKey(x.address, x.address_detail) : '';
    if (n && names.has(n)) out.set(x.row, `파일 안 ${names.get(n)}번 줄과 센터명·운영사가 같습니다.`);
    else if (a && addrs.has(a)) out.set(x.row, `파일 안 ${addrs.get(a)}번 줄과 주소·상세 주소가 같습니다. 같은 건물의 다른 센터면 상세 주소(동·층)를 다르게 적어 주세요.`);
    if (n && !names.has(n)) names.set(n, x.row);
    if (a && !addrs.has(a)) addrs.set(a, x.row);
  }
  return out;
}

/** 서버 시간 제한에 안 걸리게 50줄씩 나눠 보내고 결과를 합침 */
async function sendChunks(rows, commit, progress) {
  const all = { ok: 0, failed: 0, rows: [] };
  for (let i = 0; i < rows.length; i += 50) {
    progress?.(i);
    const r = await api('/centers/import', { method: 'POST', body: { rows: rows.slice(i, i + 50), commit } });
    all.ok += r.ok; all.failed += r.failed; all.rows.push(...r.rows);
  }
  return all;
}

export function importCenters({ onDone } = {}) {
  const m = modal('센터 엑셀 일괄 등록', `<div style="display:flex;flex-direction:column;gap:12px">
      <div class="sub" style="line-height:1.7">1. [양식 내려받기]로 받은 엑셀에 한 줄에 센터 하나씩 적어 주세요.<br>
        2. 운영사는 거래처 관리에 고객사·운영사·협력사로 등록된 이름(약칭)을 그대로 적어야 합니다.<br>
        3. 주소구분이 읍면동까지 잡히지 않거나, 같은 운영사에 같은 이름의 센터 또는 같은 주소(상세 주소까지)의 센터가 있으면 그 줄은 등록되지 않습니다.<br>
        4. 주소마다 읍면동을 찾느라 시간이 걸려, 한 파일에 100줄 이하로 나눠 올리는 것을 권합니다(최대 300줄).</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <button type="button" class="btn" data-tpl>양식 내려받기</button>
        <label class="btn primary">엑셀 파일 고르기<input type="file" accept=".xlsx,.csv" data-file hidden></label>
        <span class="sub" data-fname></span>
        <span style="flex:1"></span>
        <button type="button" class="btn" data-partner title="운영사가 거래처에 없으면 여기서 등록">+ 거래처 등록</button>
      </div>
      <div data-result></div>
    </div>`, { wide: true, footer: '<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-commit hidden>등록</button>' });
  const $ = k => m.el.querySelector(k);
  m.el.classList.add('xwide'); // 주소가 한 줄로 보이게 넓게 (12-21 사용자 요청)
  let okRows = [], allRows = [], last = null;
  // 검사 결과에서 바로 고치고(수정·주소 검색) 빼고(삭제) 다시 검사 → 엑셀을 다시 올리지 않아도 됨 (12-21 사용자 요청)
  async function recheck(src) {
    const r = await api('/centers/import', { method: 'POST', body: { rows: [src], commit: false } });
    const y = r.rows[0];
    const i = last.rows.findIndex(z => z.row === src.row);
    const was = last.rows[i]?.ok;
    last.rows[i] = y;
    okRows = okRows.filter(x => x.row !== src.row);
    if (y.ok) okRows.push({ ...src, sido: y.sido, sigungu: y.sigungu, dong: y.dong, address_alt: y.address_alt || '' });
    okRows.sort((p, q) => p.row - q.row);
    if (was !== y.ok) { last.ok += y.ok ? 1 : -1; last.failed += y.ok ? -1 : 1; }
    show(last, false); setCommit();
    return y;
  }
  async function editRow(src) {
    const L = await lookups().catch(() => state.lookups || {});
    // 엑셀에 약칭이나 상호명 어느 쪽을 적어도 같은 운영사로 고름 (값은 상호명: 약칭이 겹쳐 "약칭 (상호명)"으로 보일 때도 서버가 찾게)
    const ops = L.operators || [], same = n => ops.filter(o => o.full_name === n), opHit = ops.find(o => o.name === src.operator) || (same(src.operator).length === 1 ? same(src.operator)[0] : null);
    // 상호명이 같은 거래처가 여럿이면 약칭으로 구분
    const value = o => same(o.full_name).length > 1 ? o.name.replace(` (${o.full_name})`, '') : o.full_name || o.name;
    const fail0 = last?.rows.find(z => z.row === src.row);
    const em = modal(`엑셀 ${src.row}번 줄 고치기`, `<form class="grid g2" data-rf>
      <label class="field">센터명<input class="inp" name="name" value="${esc(src.name || '')}"></label>
      <label class="field">운영사<select class="inp" name="operator">${opHit || !src.operator ? '' : `<option value="${esc(src.operator)}" selected>${esc(src.operator)} (${same(src.operator).length > 1 ? '여러 곳, 약칭으로 고르기' : '거래처에 없음'})</option>`}${options(ops.map(o => ({ id: value(o), name: o.name })), opHit ? value(opHit) : src.operator, { empty: '선택' })}</select></label>
      <div class="field" style="grid-column:1/-1"><span>주소</span><div style="display:flex;gap:6px"><input class="inp" name="address" value="${esc(src.address || '')}" style="flex:1"><button type="button" class="btn" data-as>주소 검색</button></div></div>
      <label class="field" style="grid-column:1/-1">상세 주소<input class="inp" name="address_detail" value="${esc(src.address_detail || '')}"></label>
      <label class="field">담당자<input class="inp" name="contact_name" value="${esc(src.contact_name || '')}"></label>
      <label class="field">연락처<input class="inp" name="contact_phone" value="${esc(src.contact_phone || '')}"></label>
      <label class="field" style="grid-column:1/-1">메모<input class="inp" name="memo" value="${esc(src.memo || '')}"></label>
    </form>`, { wide: true, footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-rok>고치고 다시 검사</button>' });
    const f = em.el.querySelector('[data-rf]');
    bindPhone(f.contact_phone);
    let picked = null; // 주소 검색으로 고른 주소구분
    f.address.oninput = () => { picked = null; };
    em.el.querySelector('[data-as]').onclick = async () => {
      const a = await searchAddress(f.address.value.replace(/\s*\([^)]*\)/g, '').trim()); if (!a) return;
      f.address.value = a.address; picked = a; f.address_detail.focus();
    };
    em.el.querySelector('[data-rok]').onclick = async e => {
      const v = Object.fromEntries(['name', 'operator', 'address', 'address_detail', 'contact_name', 'contact_phone', 'memo'].map(k => [k, f[k].value.trim()]));
      const changedAddr = v.address !== src.address;
      Object.assign(src, v);
      if (picked) Object.assign(src, { sido: picked.sido, sigungu: picked.sigungu, dong: picked.dong, address_alt: picked.alt || '' });
      else if (changedAddr) Object.assign(src, { sido: '', sigungu: '', dong: '', address_alt: '' });
      e.target.disabled = true;
      try { const y = await recheck(src); em.close(); toast(y.ok ? `${src.row}번 줄이 통과했습니다.` : y.error, !y.ok); }
      catch (err) { fail(err); e.target.disabled = false; }
    };
  }
  $('[data-result]').addEventListener('click', async e => {
    const b = e.target.closest('[data-fix],[data-edit-row],[data-del-row]'); if (!b) return;
    const row = Number(b.dataset.fix || b.dataset.editRow || b.dataset.delRow);
    const src = allRows.find(x => x.row === row); if (!src) return;
    if (b.dataset.delRow) {
      allRows = allRows.filter(x => x.row !== row);
      const y = last.rows.find(z => z.row === row);
      last.rows = last.rows.filter(z => z.row !== row);
      if (y?.ok) last.ok--; else last.failed--;
      okRows = okRows.filter(x => x.row !== row);
      show(last, false); setCommit(); return;
    }
    if (b.dataset.editRow) { editRow(src); return; }
    const a = await searchAddress(src.address || ''); if (!a) return;
    Object.assign(src, { address: a.address, address_alt: a.alt || '', sido: a.sido, sigungu: a.sigungu, dong: a.dong });
    b.disabled = true; b.textContent = '확인 중…';
    try { const y = await recheck(src); if (!y.ok) toast(y.error, true); }
    catch (err) { fail(err); b.disabled = false; b.textContent = '주소 검색'; }
  });
  // 운영사가 거래처에 없을 때: 위쪽 [거래처 등록] → 저장하면 운영사 때문에 걸린 줄을 다시 검사
  $('[data-partner]').onclick = () => editPartner({ status: 'active', is_customer: 0, is_operator: 1, is_carrier: 0, contacts: [], billed_for: [], centers: [] }, { onSaved: async () => {
    if (!last) return;
    for (const y of last.rows.filter(z => !z.ok && /운영사/.test(z.error || ''))) {
      const src = allRows.find(x => x.row === y.row); if (src) await recheck(src).catch(() => {});
    }
  } });
  const setCommit = () => {
    const btn = $('[data-commit]');
    btn.hidden = !okRows.length; btn.disabled = false;
    btn.textContent = last.failed ? `통과한 ${okRows.length}곳만 등록` : `${okRows.length}곳 등록`;
  };
  $('[data-tpl]').onclick = () => download(makeXlsx([IMPORT_COLS.map(c => c[1])], { sheet: '센터', widths: IMPORT_COLS.map(c => c[2]) }), 'BP_center_upload.xlsx');
  const show = (r, committed) => {
    const bad = r.rows.filter(x => !x.ok);
    $('[data-result]').innerHTML = `<div class="notice ${bad.length ? '' : 'navy'}" style="flex-direction:column;gap:4px">
        <b>${committed ? `${r.ok}곳을 등록했습니다.` : `${r.rows.length}줄 중 ${r.ok}줄 등록 가능${bad.length ? `, ${bad.length}줄은 고쳐야 합니다` : ''}`}</b>
        ${!committed && bad.length ? '<span>걸린 줄은 [수정]으로 바로 고치거나 [삭제]로 빼면 다시 검사합니다. 엑셀을 다시 올리지 않아도 됩니다. 운영사가 거래처에 없으면 위쪽 [+ 거래처 등록]을 쓰세요.</span>' : ''}
      </div>
      <div class="scroll-x" style="max-height:46vh;overflow-y:auto;margin-top:10px"><table class="t mid"><thead><tr><th class="r">엑셀 줄</th><th>센터명</th><th>운영사</th><th style="text-align:left">주소</th><th style="text-align:left">결과</th>${committed ? '' : '<th></th>'}</tr></thead><tbody>
        ${r.rows.map(x => { const src = allRows.find(z => z.row === x.row) || {}; return `<tr><td class="r sub">${x.row}</td><td>${esc(x.name || src.name || '—')}</td><td>${esc(src.operator || '—')}</td><td style="text-align:left;white-space:nowrap">${esc(joinAddress(src.address, src.address_detail) || '—')}</td><td class="wrap" style="text-align:left;white-space:normal">${x.ok ? `<span class="pill green">${committed ? '등록됨' : '통과'}</span> <span class="sub">${esc(regionLabel(x.sido, x.sigungu, x.dong))}</span>` : `<span class="pill orange">안 됨</span> <span style="color:var(--orange-d)">${esc(x.error)}</span>${!committed && /(주소를 입력|주소구분)/.test(x.error || '') ? ` <button type="button" class="btn sm" data-fix="${x.row}">주소 검색</button>` : ''}`}</td>${committed ? '' : `<td style="white-space:nowrap"><button type="button" class="btn sm" data-edit-row="${x.row}">수정</button> <button type="button" class="btn sm" data-del-row="${x.row}">삭제</button></td>`}</tr>`; }).join('')}
      </tbody></table></div>`;
  };
  $('[data-file]').onchange = async e => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    $('[data-fname]').textContent = f.name; $('[data-commit]').hidden = true;
    $('[data-result]').innerHTML = '<div class="sub">확인하는 중입니다. 주소마다 읍면동을 찾느라 몇십 초 걸릴 수 있습니다.</div>';
    try {
      const rows = sheetRows(await readSheet(f));
      if (!rows.length) throw new Error('적힌 줄이 없습니다.');
      if (rows.length > 300) throw new Error(`한 번에 300줄까지 올릴 수 있습니다. 지금 ${rows.length}줄입니다. 파일을 나눠 주세요.`);
      // 파일 안에서 겹치는 줄은 보내기 전에 걸러 표시 (50줄씩 나눠 보내면 서버가 묶음 사이 중복을 못 봄)
      const dupe = fileDuplicates(rows);
      const r = await sendChunks(rows.filter(x => !dupe.has(x.row)), false, n => { $('[data-result]').innerHTML = `<div class="sub">확인하는 중입니다 (${n}/${rows.length}줄). 주소마다 읍면동을 찾느라 시간이 걸립니다.</div>`; });
      // 확인 때 찾은 주소구분을 등록 때 그대로 보냄 (지도 검색을 다시 하지 않게)
      for (const [row, error] of dupe) { r.rows.push({ row, name: rows.find(x => x.row === row).name, ok: false, error }); r.failed++; }
      r.rows.sort((a, b) => a.row - b.row);
      okRows = rows.map(x => { const y = r.rows.find(z => z.row === x.row); return y?.ok ? { ...x, sido: y.sido, sigungu: y.sigungu, dong: y.dong, address_alt: y.address_alt || '' } : null; }).filter(Boolean);
      allRows = rows; last = r;
      show(r, false); setCommit();
    } catch (err) { $('[data-result]').innerHTML = `<div class="notice">${esc(err.message || '파일을 읽지 못했습니다.')}</div>`; }
  };
  $('[data-commit]').onclick = async () => {
    const btn = $('[data-commit]'); btn.disabled = true;
    try {
      const r = await sendChunks(okRows, true, n => { btn.textContent = `등록하는 중 (${n}/${okRows.length})`; });
      show(r, true); btn.hidden = true; okRows = [];
      toast(`센터 ${r.ok}곳을 등록했습니다.`); onDone?.();
    } catch (err) { fail(err); btn.disabled = false; }
  };
}

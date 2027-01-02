// 정산 검증 > 정산 만들기: 파일 없이 보관료 계산 (2027-01-02 사용자 "전월재고 수량에서 입고와 출고건을 계산해서 산출해야해 그래서 올릴파일이 없어")
// 전월재고 + 그 달 입출고비 정산의 입고 − 출고 = 날마다의 재고. 전월재고는 지난달 정산에서 이어받고, 처음 한 번만 재고확인증에서 가져오거나 적음
import { combo } from '../combo.js';
import { api, can, esc, nameOptions, toast, won } from '../core.js';
import { readBook } from '../xlsx.js';
import { plain, squash, stockList, stockStatus } from '../settle-import.js';
import { compareStock, dec, num } from '../stock-check.js';
import { fillBlanks } from './blank-fill.js';

const errText = e => Object.values(e.fields || {}).join(' ') || e.message;
const plt = (stock, per) => stock > 0 ? Math.ceil(Math.round(stock / per * 1e6) / 1e6) : 0;

/** 한 품목의 한 달: 날마다의 재고로 월말 재고, 처음 음수가 된 날, 파렛트 수 합계 */
export function month(x, ym, days) {
  let stock = num(x.open) ?? 0, into = 0, out = 0, sum = 0, minus = null;
  const per = num(x.per_plt);
  for (let i = 1; i <= days; i++) {
    const day = `${ym}-${String(i).padStart(2, '0')}`, [a, b] = x.by?.[day] || [0, 0];
    stock = Math.round((stock + a - b) * 100) / 100; into += a; out += b;
    if (stock < 0 && !minus) minus = { day, stock };
    if (per > 0) sum += plt(stock, per);
  }
  return { into, out, stock, minus, plt: per > 0 ? sum : null };
}

export function stockCard({ box, st, finish, note }) {
  let asked = 0, r = null, rows = [], center = '', from = '', check = null; // check = 맞춰 볼 일별재고현황 { key, file, from, rows, day }
  async function load() {
    const turn = ++asked;
    box.innerHTML = '';
    if (!st.cats.has('storage') || !st.customer || !st.ym) return;
    let x;
    try { x = await api('/partner-settlements/stock-moves', { query: { ym: st.ym, customer: st.customer } }); } catch (e) { if (turn === asked) toast(errText(e), true); return; }
    if (turn !== asked) return;
    r = x; center = r.center; from = ''; rows = r.items.map(i => ({ ...i }));
    if (r.method !== 'daily' && !r.sources.length && !r.made) return; // 월말 재고 파일을 올리는 고객사
    if (check && check.key !== `${st.ym}|${st.customer}`) check = null;
    note('입출고 자료로 계산하지 않고 재고 파일을 올릴 때');
    draw();
  }
  const keyOf = x => squash(x.item_code) || `n:${squash(x.item)}`;
  const multi = () => r.lines.length > 1, ymNo = ym => `${Number(ym.slice(5))}월`;
  const prevNo = () => `${Number(st.ym.slice(5)) - 1 || 12}월`;
  function draw() {
    const head = body => { box.innerHTML = `<section class="card"><div class="card-h"><h2>2. 입출고 자료로 보관료 계산</h2><span class="sub">올릴 파일이 없을 때 · ${r.method === 'daily' ? '날마다 (전일재고 + 입고 − 출고) ÷ 적재량(올림) × 하루 단가' : '전월재고 + 입고 − 출고 = 날마다의 재고'}</span></div><div class="card-b">${body}</div></section>`; };
    if (!r.days) return head('<div class="notice">아직 오지 않은 달입니다. 정산월을 확인해 주세요.</div>');
    if (!r.sources.length) return head(`<div class="notice">${esc(st.customer)} ${ymNo(st.ym)} 입출고비 정산이 아직 없습니다. 입고와 출고 파일로 입출고비 정산을 먼저 만든 뒤 여기로 돌아오면, 그 자료로 보관료를 계산합니다.</div>`);
    if (r.made?.status === 'confirmed') return head(`<div class="notice">입출고 자료로 만든 보관비 정산을 이미 확정했습니다. 다시 계산하려면 <a href="#/partner-settlements/${r.made.id}">그 정산</a>의 확정을 해제해 주세요.</div>`);
    if (multi()) for (const x of rows) if (!r.lines.some(l => l.price === Number(x.price))) x.price = null; // 계약에 없는 단가는 다시 고르게
    const into = r.sources.reduce((a, x) => a + x.in, 0), out = r.sources.reduce((a, x) => a + x.out, 0), b = r.bad;
    head(`${r.method === 'open' ? `<div class="notice" style="display:block"><b>계약의 보관비 정산방식을 먼저 골라 주세요.</b> 지금은 월말 재고로 한 번만 계산합니다. 날마다 계산하려면 "일별 파레트"를 고릅니다.${can('contract.edit') && r.contract ? ` <a class="btn sm" href="#/contracts/${r.contract}/storage" style="text-decoration:none">계약에서 고르기</a>` : ''}</div>` : ''}<div>입출고비 정산의 입고 <b>${won(into)}건</b>, 출고 <b>${won(out)}건</b>으로 계산합니다.</div>
      <div class="scroll-x"><table class="t"><thead><tr><th>입출고비 정산</th><th class="r">입고</th><th class="r">출고</th><th class="r">모름</th><th>입고·출고 정하기</th></tr></thead><tbody>${r.sources.map(x => `<tr><td class="wrap"><a href="#/partner-settlements/${x.id}">${esc(x.file || `정산 ${x.id}`)}</a>${x.by_file ? `<div class="sub">${won(x.by_file)}건은 파일 이름을 보고 정했습니다. 다르면 오른쪽에서 바꿔 주세요.</div>` : ''}${x.by_hand ? `<div class="sub">${won(x.by_hand)}건은 직원이 정했습니다.</div>` : ''}${x.held ? `<div class="sub">상태가 취소·보류인 ${won(x.held)}줄은 재고에서 뺐습니다.</div>` : ''}</td><td class="r">${won(x.in)}</td><td class="r">${won(x.out)}</td><td class="r">${x.none ? `<span class="tag o">${won(x.none)}</span>` : '0'}</td>
        <td><select class="inp sm" data-way="${x.id}" aria-label="${esc(x.file || `정산 ${x.id}`)} 입고·출고"><option value="">고르세요</option>${x.vague ? `<option value="입고|1">적혀 있지 않은 ${won(x.vague)}건을 입고로</option><option value="출고|1">적혀 있지 않은 ${won(x.vague)}건을 출고로</option>` : ''}<option value="입고|">모두 입고로</option><option value="출고|">모두 출고로</option>${x.by_hand ? '<option value="|">자료에 적힌 대로</option>' : ''}</select></td></tr>`).join('')}</tbody></table></div>
      <span class="sub">재고 계산에만 쓰는 구분입니다. 확정한 정산도 바꿀 수 있고 정산 금액은 바뀌지 않습니다.</span>
      ${!into || !out ? `<div class="notice">${!into ? '입고' : '출고'} 자료가 한 건도 없습니다. ${!into ? '입고' : '출고'} 시트를 빼고 올렸으면 그 시트도 입출고비 정산으로 올린 뒤 계산해 주세요.</div>` : ''}
      ${r.sources.length > 1 ? `<div class="notice">이 달 입출고비 정산이 ${r.sources.length}건이라 모두 더했습니다. 같은 파일을 두 번 올렸으면 하나를 지워 주세요.</div>` : ''}
      ${Object.keys(b).length ? `<div class="notice">재고 계산에 넣지 못한 줄이 있습니다: ${[['way', '<b>입고인지 출고인지 모르는 줄</b>'], ['date', `${r.days < r.month_days ? '오늘 뒤이거나 ' : ''}일자가 이 달이 아닌 줄`], ['blank', '<b>일자가 빈 줄</b>'], ['qty', '수량이 없는 줄'], ['item', '품목이 없는 줄']].filter(([k]) => b[k]).map(([k, l]) => `${l} ${won(b[k])}건`).join(', ')}.${b.way ? ' 위 표에서 입고·출고를 정해야 보관료를 계산할 수 있습니다.' : ''}${b.blank ? ` 일자를 채워야 보관료를 계산할 수 있습니다. ${r.sources.filter(x => x.blank).map(x => `<button type="button" class="btn sm" data-blanks="${x.id}">${esc(x.file || `정산 ${x.id}`)} ${won(x.blank)}건 채우기</button>`).join(' ')}` : ''}</div>` : ''}
      ${r.left.length ? `<details${b.way ? '' : ' open'}><summary>빠진 줄 보기 (${won(r.left.length)}건)</summary><div class="scroll-x"><table class="t"><thead><tr><th>까닭</th><th>구분</th><th>일자</th><th>품목명</th><th class="r">수량</th></tr></thead><tbody>${r.left.map(x => `<tr><td>${{ date: '일자가 이 달이 아님', blank: '일자가 없음', qty: '수량이 없음', item: '품목이 없음' }[x.why]}</td><td>${esc(x.way || '')}</td><td>${esc(x.date || '—')}</td><td class="wrap">${esc(x.item || '—')}</td><td class="r">${dec(x.qty)}</td></tr>`).join('')}</tbody></table></div><span class="sub">지난달 일자면 전월재고에 이미 들어 있는지, 이 달에 움직인 것인데 일자가 잘못 적혔는지 확인해 주세요. 일자가 틀렸으면 파일을 고쳐 다시 올려야 들어갑니다.</span></details>` : ''}
      ${r.days < r.month_days ? `<div class="notice">이 달이 끝나지 않아 ${r.days}일까지만 계산합니다. 달이 끝난 뒤 [다시 계산]을 누르면 말일까지 들어갑니다.</div>` : ''}
      ${r.method === null ? '<div class="notice">이 달에 쓸 계약의 보관비 단가가 없습니다. 정산을 만들 수는 있지만 금액은 계약을 적은 뒤에 나옵니다.</div>' : ''}
      ${r.other ? '<div class="notice">파일로 올린 같은 달 보관비 정산이 이미 있습니다. 여기서 하나 더 만들면 보관료가 두 번 청구됩니다.</div>' : ''}
      <div class="notice navy" style="display:block"><b>전월재고</b> ${r.made ? '지금 정산에 적힌 값입니다. 고치고 [다시 계산]을 누르면 바뀝니다.' : r.prev ? `${ymNo(r.prev)} 보관비 정산의 월말 재고를 이어받았습니다.` : `처음 한 번만 적습니다. ${prevNo()} 재고확인증의 재고를 가져오거나 아래 표에 적어 주세요. 다음 달부터는 이 정산의 월말 재고를 이어받습니다.`}
        <div style="margin-top:8px"><label class="btn sm">${prevNo()} 재고확인증 엑셀에서 가져오기<input type="file" accept=".xlsx,.csv" data-open-file hidden></label> <span class="sub" data-open-from>${esc(from)}</span></div></div>
      <label class="field" style="max-width:320px">센터<select class="inp" data-stock-center aria-label="센터">${nameOptions(r.centers, center, '센터명 입력')}</select></label>
      <div class="scroll-x"><table class="t ps"><thead><tr><th>품목코드</th><th>품목명</th><th class="r">전월재고</th><th class="r">입고</th><th class="r">출고</th><th class="r">${r.days < r.month_days ? `${r.days}일 재고` : '월말 재고'}</th><th class="r">1파렛트 적재량</th><th${multi() ? '' : ' class="r"'}>${multi() ? '계약 단가 (1파렛트 하루)' : '청구 배수'}</th><th class="r">파렛트 수 합계</th></tr></thead><tbody>
      ${rows.map((x, i) => `<tr data-row="${i}"><td>${x.added ? `<input class="inp sm" data-f="item_code" value="${esc(x.item_code)}" aria-label="품목코드" style="width:130px">` : esc(x.item_code || '—')}</td><td class="wrap" style="min-width:180px">${x.added ? `<input class="inp sm" data-f="item" value="${esc(x.item)}" aria-label="품목명"> <button type="button" class="ct-link" data-del-row>빼기</button>` : esc(x.item || '—')}</td>
        <td class="r">${inp('open', x.open, `${x.item} 전월재고`)}</td><td class="r" data-o="into"></td><td class="r" data-o="out"></td><td class="r" data-o="stock"></td><td class="r">${inp('per_plt', x.per_plt, `${x.item} 1파렛트 적재량`)}</td>
        <td${multi() ? '' : ' class="r"'}>${multi() ? `<select class="inp sm" data-f="price" aria-label="${esc(x.item)} 계약 단가"><option value="">고르세요</option>${r.lines.map(l => `<option value="${l.price}"${Number(x.price) === l.price ? ' selected' : ''}>${won(l.price)}원${l.name ? ` · ${esc(l.name)}` : ''}</option>`).join('')}</select>` : inp('factor', x.factor, `${x.item} 청구 배수`, 1)}</td><td class="r" data-o="plt"></td></tr>`).join('')}
      <tr><td colspan="2"><b>합계</b></td>${['open', 'into', 'out', 'stock'].map(k => `<td class="r"><b data-sum="${k}"></b></td>`).join('')}<td></td><td></td><td class="r"><b data-sum="plt"></b></td></tr></tbody></table></div>
      <div><button type="button" class="btn sm" data-add-row>재고만 있는 품목 추가</button></div>
      <div class="notice navy" style="display:block"><b>일별재고현황으로 검증</b> 전월재고 + 입고 − 출고로 계산한 재고가 창고 시스템의 재고와 맞는지 봅니다. 재고와 금액은 바뀌지 않습니다.
        <div style="margin-top:8px"><label class="btn sm">일별재고현황 엑셀 고르기<input type="file" accept=".xlsx,.csv" data-check-file hidden></label></div></div>
      <div data-stock-check></div>
      <div data-stock-warn></div>
      <div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap"><button type="button" class="btn primary" data-stock-go></button><span class="sub" data-stock-need></span></div>`);
    bind(); count();
  }
  const inp = (k, v, label, hint = '') => `<input class="inp sm" data-f="${k}" inputmode="decimal" value="${v ?? ''}" placeholder="${hint}" aria-label="${esc(label)}" style="width:90px;text-align:right">`;
  /** 적을 때마다 표 아래쪽만 다시 셈 (적던 칸의 커서를 잃지 않게) */
  function count() {
    const all = rows.map(x => month(x, st.ym, r.days)), name = i => rows[i].item || rows[i].item_code || `${i + 1}번째 줄`, pick = f => rows.map((x, i) => i).filter(f);
    all.forEach((m, i) => { const tr = box.querySelector(`[data-row="${i}"]`), put = (k, v) => { tr.querySelector(`[data-o="${k}"]`).innerHTML = v; };
      const open = num(rows[i].open) != null;
      put('into', dec(m.into)); put('out', dec(m.out)); put('stock', open ? m.stock < 0 ? `<span class="tag o">${dec(m.stock)}</span>` : `<b>${dec(m.stock)}</b>` : '—'); put('plt', open && m.plt != null ? dec(m.plt) : '—'); });
    const sum = f => all.reduce((a, m, i) => a + (f(m, i) || 0), 0), put = (k, v) => { box.querySelector(`[data-sum="${k}"]`).textContent = v; };
    const blank = pick(i => num(rows[i].open) == null), minus = pick(i => num(rows[i].open) != null && all[i].minus), lack = pick(i => !(num(rows[i].per_plt) > 0)), noLine = multi() ? pick(i => !rows[i].price) : [], moved = pick(i => rows[i].last != null && num(rows[i].open) != null && Math.abs(num(rows[i].open) - rows[i].last) > .005);
    put('open', dec(sum((m, i) => num(rows[i].open)))); put('into', dec(sum(m => m.into))); put('out', dec(sum(m => m.out))); put('stock', blank.length ? '—' : dec(sum(m => m.stock))); put('plt', dec(sum(m => m.plt)));
    const list = (l, f = name) => `${esc(l.slice(0, 6).map(f).join(', '))}${l.length > 6 ? ` 외 ${l.length - 6}개` : ''}`;
    box.querySelector('[data-stock-warn]').innerHTML = [
      minus.length && `<b>재고가 음수가 되는 품목 ${minus.length}개</b>: ${list(minus, i => `${name(i)} (${all[i].minus.day.slice(5).replace('-', '/')}에 ${dec(all[i].minus.stock)})`)}. 전월재고가 적게 적혔거나 입고 자료가 빠졌는지 확인해 주세요. 음수인 날은 0파렛트로 계산합니다.`,
      lack.length && `<b>1파렛트 적재량이 없는 품목 ${lack.length}개</b>: ${list(lack)}. 적지 않으면 그 품목의 보관료가 나오지 않습니다.`,
      noLine.length && `<b>계약 단가를 고르지 않은 품목 ${noLine.length}개</b>: ${list(noLine)}. 계약에 하루 단가가 ${r.lines.length}가지라 골라야 금액이 나옵니다.`,
      moved.length && `<b>${prevNo()} 정산의 월말 재고와 다른 품목 ${moved.length}개</b>: ${list(moved, i => `${name(i)} (${prevNo()} ${dec(rows[i].last)})`)}`,
    ].filter(Boolean).map(t => `<div class="notice" style="display:block;margin-bottom:8px">${t}</div>`).join('');
    drawCheck();
    const need = [st.customer ? '' : '고객사명', st.partner || r.made ? '' : '청구 협력사명', center || !r.centers.length ? '' : '센터'].filter(Boolean), go = box.querySelector('[data-stock-go]');
    go.textContent = r.made ? '다시 계산' : `품목 ${won(rows.length)}개로 보관비 정산 만들기`;
    go.disabled = !can('settle.edit') || !!r.bad.way || !!r.bad.blank || !rows.length || blank.length > 0 || need.length > 0;
    box.querySelector('[data-stock-need]').textContent = r.bad.way ? `입고인지 출고인지 모르는 줄 ${won(r.bad.way)}건을 먼저 정해 주세요` : r.bad.blank ? `일자가 빈 줄 ${won(r.bad.blank)}건을 먼저 채워 주세요` : need.length ? `위에서 적어 주세요: ${need.join(', ')}` : blank.length ? `전월재고를 적지 않은 품목이 ${blank.length}개 있습니다. 재고가 없었으면 0을 적습니다` : '정산 금액은 계약 단가로 계산합니다';
    go.onclick = () => send(minus, lack, noLine);
  }
  /** 파일에서 이 고객사·센터의 줄. 업체나 센터가 여럿일 때만 가름 */
  function checkRows() {
    const has = (a, b) => { const x = plain(a), y = plain(b); return x !== '' && y !== '' && (x.includes(y) || y.includes(x)); }, many = k => new Set(check.rows.map(x => plain(x[k])).filter(Boolean)).size > 1;
    let list = check.rows; const say = [];
    if (many('customer')) { list = list.filter(x => has(x.customer, st.customer)); if (!list.length) say.push(`파일에서 ${st.customer}의 줄을 찾지 못했습니다.`); }
    else if (list[0].customer && !has(list[0].customer, st.customer)) say.push(`파일의 업체명은 ${list[0].customer}입니다. ${st.customer} 파일이 맞는지 확인해 주세요.`);
    if (many('center')) { const mine = list.filter(x => has(x.center, center)); if (mine.length) list = mine; else if (list.length) say.push('파일에 센터가 여럿인데 고른 센터의 줄이 없어 모든 센터를 더했습니다.'); }
    return { list, say };
  }
  const checked = () => check ? compareStock(rows, checkRows().list, st.ym, check.day) : [];
  function drawCheck() {
    const el = box.querySelector('[data-stock-check]');
    if (!check) { el.innerHTML = ''; return; }
    const { list, say } = checkRows(), at = day => compareStock(rows, list, st.ym, day), all = at(check.day), good = l => l.filter(x => x.ok).length, off = all.length - good(all), sum = f => all.reduce((a, x) => a + (x[f] || 0), 0);
    // 파일에 날짜가 없어 다른 날의 파일일 수 있음
    const best = off ? Array.from({ length: r.days }, (_, i) => i + 1).map(d => [d, good(at(d))]).reduce((a, b) => b[1] > a[1] ? b : a, [check.day, good(all)]) : null;
    el.innerHTML = `<div style="display:flex;gap:12px;align-items:flex-end;flex-wrap:wrap;margin-bottom:10px"><label class="field" style="width:170px">파일의 기준일<select class="inp" data-check-day>${Array.from({ length: r.days }, (_, i) => `<option value="${i + 1}"${i + 1 === check.day ? ' selected' : ''}>${Number(st.ym.slice(5))}월 ${i + 1}일</option>`).join('')}</select></label>
        <div><b${off ? ' style="color:var(--orange)"' : ''}>${off ? `품목 ${all.length}개 가운데 ${off}개가 다릅니다` : `품목 ${all.length}개가 모두 일치합니다`}</b><div class="sub">${esc(check.file)} · ${check.day === r.month_days ? '월말 재고로 비교했습니다. 다른 날의 파일이면 기준일을 바꿔 주세요' : '고른 기준일의 재고로 비교했습니다'} <button type="button" class="ct-link" data-check-off>검증 지우기</button></div></div></div>
      ${say.map(t => `<div class="notice">${esc(t)}</div>`).join('')}
      ${best && best[0] !== check.day ? `<div class="notice">${Number(st.ym.slice(5))}월 ${best[0]}일 재고로 보면 일치하는 품목이 ${good(all)}개에서 ${best[1]}개로 늘어납니다. 파일을 받은 날짜를 확인해 주세요. <button type="button" class="btn sm" data-check-best="${best[0]}">${best[0]}일로 보기</button></div>` : ''}
      <div class="scroll-x"><table class="t ps"><thead><tr><th>품목코드</th><th>품목명</th><th class="r">계산한 재고</th><th class="r">파일 재고</th><th class="r">차이</th><th>일치 여부</th><th>확인할 것</th></tr></thead><tbody>
      ${all.map(x => `<tr><td>${esc(x.item_code || '—')}</td><td class="wrap" style="min-width:180px">${esc(x.item || '—')}</td><td class="r">${dec(x.calc)}</td><td class="r">${dec(x.file)}</td><td class="r">${x.calc == null ? '—' : x.ok ? '0' : `<b>${x.calc - (x.file || 0) > 0 ? '+' : ''}${dec(x.calc - (x.file || 0))}</b>`}</td><td><span class="pill ${x.ok ? 'green' : 'orange'}">${x.ok ? '일치' : '불일치'}</span></td><td class="wrap sub">${esc(x.why.join(' · '))}</td></tr>`).join('')}
      <tr><td colspan="2"><b>합계</b></td><td class="r"><b>${dec(sum('calc'))}</b></td><td class="r"><b>${dec(sum('file'))}</b></td><td class="r"><b>${dec(sum('calc') - sum('file'))}</b></td><td></td><td></td></tr></tbody></table></div>
      <span class="sub">차이 = 계산한 재고 − 파일 재고. 파일 재고는 양품과 불량을 더한 합계입니다. 파일은 하루치라 그 앞 날의 반품·조정·이동은 보이지 않습니다.</span>`;
    el.querySelector('[data-check-day]').onchange = e => { check.day = Number(e.target.value); count(); };
    el.querySelector('[data-check-best]')?.addEventListener('click', e => { check.day = Number(e.target.dataset.checkBest); count(); });
    el.querySelector('[data-check-off]').onclick = () => { check = null; count(); };
  }
  function bind() {
    box.querySelector('[data-check-file]').onchange = async e => {
      const f = e.target.files[0];
      if (!f) return;
      try {
        if (!/\.(xlsx|csv)$/i.test(f.name)) throw new Error('엑셀 통합 문서(.xlsx)만 읽을 수 있습니다. 엑셀에서 [다른 이름으로 저장] 후 다시 골라 주세요.');
        const got = stockStatus(await readBook(f));
        if (!got) throw new Error('이 파일에서 품목코드와 당일재고가 적힌 표를 찾지 못했습니다.');
        const m = new RegExp(`${st.ym.slice(0, 4)}[-._ ]?${st.ym.slice(5)}[-._ ]?(\\d\\d)(?!\\d)`).exec(f.name), day = m ? Number(m[1]) : 0; // 파일 이름에 날짜가 있으면 그 날, 없으면 계산한 마지막 날
        check = { key: `${st.ym}|${st.customer}`, file: f.name, ...got, day: day >= 1 && day <= r.days ? day : r.days };
        count();
      } catch (err) { toast(errText(err), true); }
      e.target.value = '';
    };
    /** 입출고비 자료를 고친 뒤 다시 읽음. 적던 전월재고·적재량은 그대로 */
    const again = async () => {
      const typed = new Map(rows.map(x => [keyOf(x), x])), added = rows.filter(x => x.added || !r.items.some(i => keyOf(i) === keyOf(x))), was = { center, from };
      await load();
      if (!r || !box.innerHTML) return;
      rows = rows.map(x => { const o = typed.get(keyOf(x)); return o ? { ...x, item: x.item || o.item, ...Object.fromEntries(['open', 'per_plt', 'factor', 'price'].filter(k => num(o[k]) != null).map(k => [k, o[k]])) } : x; }); // 적던 값은 그대로
      rows.push(...added.filter(x => !rows.some(y => keyOf(y) === keyOf(x)))); center = was.center; from = was.from; draw();
    };
    box.querySelectorAll('[data-blanks]').forEach(el => { el.onclick = () => fillBlanks(el.dataset.blanks, again); });
    box.querySelectorAll('[data-way]').forEach(s => { s.onchange = async () => {
      if (!s.value) return;
      const [way, only] = s.value.split('|');
      s.disabled = true;
      try { const got = await api(`/partner-settlements/${s.dataset.way}/stock-way`, { method: 'POST', body: { way, only } }); toast(`${won(got.count)}건을 바꿨습니다. 정산 금액은 그대로입니다.`); } catch (e) { toast(errText(e), true); s.disabled = false; return; }
      await again();
    }; });
    const c = box.querySelector('[data-stock-center]');
    combo(c); c.onchange = () => { center = c.value; count(); };
    box.querySelectorAll('[data-row]').forEach(tr => { const x = rows[tr.dataset.row];
      tr.querySelectorAll('[data-f]').forEach(el => { el[el.tagName === 'SELECT' ? 'onchange' : 'oninput'] = () => { x[el.dataset.f] = el.value; count(); }; });
      tr.querySelector('[data-del-row]')?.addEventListener('click', () => { rows.splice(rows.indexOf(x), 1); draw(); }); });
    box.querySelector('[data-add-row]').onclick = () => { rows.push({ added: 1, item_code: '', item: '', open: null, by: {} }); draw(); box.querySelector(`[data-row="${rows.length - 1}"] input`).focus(); };
    box.querySelector('[data-open-file]').onchange = async e => {
      const f = e.target.files[0];
      if (!f) return;
      try {
        if (!/\.(xlsx|csv)$/i.test(f.name)) throw new Error('엑셀 통합 문서(.xlsx)만 읽을 수 있습니다. 엑셀에서 [다른 이름으로 저장] 후 다시 골라 주세요.');
        const got = stockList(await readBook(f));
        if (!got) throw new Error('이 파일에서 품목명과 재고수량이 적힌 표를 찾지 못했습니다.');
        take(got, f.name);
      } catch (err) { toast(errText(err), true); }
      e.target.value = '';
    };
  }
  /** 재고확인증의 재고를 전월재고로. 이 달에 움직이지 않은 품목도 넣고, 확인증에 없는 품목은 0 */
  function take(got, file) {
    const same = (a, b) => squash(a) !== '' && squash(a) === squash(b), used = new Set();
    for (const g of got.items) {
      const x = rows.find(y => same(y.item_code, g.item_code)) || rows.find(y => (!squash(y.item_code) || !squash(g.item_code)) && same(y.item, g.item));
      if (!x && !g.stock) continue;
      const to = x || rows[rows.push({ item_code: g.item_code, item: g.item, by: {} }) - 1];
      if (!squash(to.item_code) && g.item_code) to.item_code = g.item_code;
      if (!squash(to.item) && g.item) to.item = g.item; // 입출고 파일에 품목명이 없던 품목
      to.open = used.has(to) ? num(to.open) + g.stock : g.stock; used.add(to);
      for (const k of ['per_plt', 'factor', 'price']) if (g[k] && !num(to[k])) to[k] = g[k];
    }
    const zero = rows.filter(x => !used.has(x)); zero.forEach(x => { x.open = 0; });
    from = `${file}의 ${got.from} 시트에서 ${won(got.items.length)}개 품목, 합계 ${dec(got.items.reduce((a, g) => a + g.stock, 0))}개${got.last ? ` (${got.last} 재고)` : ''}를 가져왔습니다${zero.length ? `. 여기에 없는 ${zero.length}개 품목은 0으로 적었습니다` : ''}`;
    draw();
  }
  async function send(minus, lack, noLine) {
    const none = ['in', 'out'].filter(k => !r.sources.some(x => x[k])).map(k => `${k === 'in' ? '입고' : '출고'} 자료가 한 건도 없음`);
    if (none.length && !confirm(`${none.join(', ')}. 빠진 자료가 있으면 재고와 보관료가 틀립니다.\n이대로 계산할까요?`)) return;
    const warn = [minus.length && `재고가 음수가 되는 품목 ${minus.length}개`, lack.length && `적재량이 없는 품목 ${lack.length}개`, noLine.length && `계약 단가를 고르지 않은 품목 ${noLine.length}개`].filter(Boolean);
    const off = checked().filter(x => !x.ok).length;
    if (off) warn.push(`일별재고현황과 재고가 다른 품목 ${off}개`);
    if (warn.length && !confirm(`${warn.join(', ')}가 있습니다.\n이대로 ${r.made ? '다시 계산할' : '정산을 만들'}까요? 만든 뒤에도 고칠 수 있습니다.`)) return;
    const body = { ym: st.ym, customer: st.customer, partner_name: st.partner, center, ...(r.made ? { replace: r.made.id } : {}), items: rows.map(x => ({ item_code: x.item_code, item: x.item, open: x.open, per_plt: x.per_plt, ...(multi() ? { price: x.price } : { factor: x.factor }) })) };
    const go = box.querySelector('[data-stock-go]'), post = more => api('/partner-settlements/stock-moves', { method: 'POST', body: { ...body, ...more } });
    go.disabled = true;
    try {
      let x;
      try { x = await post(); } catch (e) { if (e.status !== 409 || r.made || !confirm(`${e.message}\n그래도 만들까요?`)) throw e; x = await post({ force: 1 }); }
      finish(x);
    } catch (e) { go.disabled = false; toast(errText(e), true); }
  }
  load.partner = () => { if (box.querySelector('[data-stock-go]')) count(); };
  return load;
}

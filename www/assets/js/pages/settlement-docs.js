// 정산관리 > 정산서 출력 (12-22 사용자: 출력물이 나오고 메일로 보낼 수 있게)
// 확정한 정산 → 고객사용(계약사 이름) 거래명세서·정산서, 협력사용 정산서. 양식은 사용자 엑셀의 "거래명세서"·"정산서" 시트
import { api, can, esc, fail, icon, modal, nameOptions, pad, state, toast, today, won } from '../core.js';
import { download, makeFormBook } from '../xlsx.js';
import { billSheet, detailSheets, forExcel, pages, settleSheet, splitColumns, stockSheet, withVat, wrapMemo } from '../settlement-sheets.js';
import { loadReceipts, receiptPages, receiptSheet, receiptsModal, receiptTitle } from '../receipts.js';
import { bindSignature, signatureField } from '../signature.js';
import { gate } from '../settle-gate.js';
import { settleMonth } from '../settle-import.js';
import { eml } from './quotes.js';

const CATS = { install: '설치비', parcel: '택배비', return: '반품비', transport: '운송비', storage: '보관비', handling: '입출고비', etc: '기타 정산', labor: '도급비' };

const thisMonth = () => today().slice(0, 7);
const lastMonth = () => { const x = new Date(); x.setDate(0); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}`; };
const ymText = ym => `${ym.slice(0, 4)}년 ${Number(ym.slice(5))}월`;
const errText = e => Object.values(e.fields || {}).join(' ') || e.message;
const NO_SEND = '이 계약은 정산서를 보내지 않는 업체입니다.'; // 계약 조회에서 발송을 끈 업체 (2027-01-02 사용자), DocSend::SAY 와 같음
const LEVEL = l => l === 0 ? '계약사' : `${l}차 협력사`;
const sign = v => `${v > 0 ? '+' : ''}${won(v)}`;
const link = (ym, d) => `#/settlement-docs/${ym}/${d.role}/${encodeURIComponent(d.customer)}/${encodeURIComponent(d.party)}`;
let ym = '', cust = ''; // 목록에서 고른 정산월, 고객사(비우면 전체)

export async function render(page, actions, rest) {
  if (!can('contract.cost')) { page.innerHTML = '<section class="card"><div class="empty">정산서 출력을 보려면 "계약 하불 단가·손익 보기" 권한도 있어야 합니다. 대표에게 요청하세요.</div></section>'; return; }
  if (/^20\d\d-\d\d$/.test(rest[0] || '')) ym = rest[0];
  if (rest[3]) return detail(page, actions, { ym: rest[0], role: rest[1], customer: decodeURIComponent(rest[2]), party: decodeURIComponent(rest[3]) });
  return list(page, actions);
}

/* ---------- 목록 ---------- */
async function list(page, actions) {
  ym ||= settleMonth();
  let all = await api('/settlement-docs', { query: { ym } }), waiting = [], r, pending; // r, pending = 고른 고객사의 것만. 문서가 고객사마다 따로라 금액은 바뀌지 않음
  const names = d => [d.customer_list, ...String(d.customer_list || '').split(/,\s*/)];
  const choose = () => {
    const mine = x => !cust || x.customer === cust;
    r = { ...all, items: all.items.filter(mine), others: all.others.filter(mine), missing: Object.fromEntries(Object.entries(all.missing).filter(([c]) => mine({ customer: c }))), drafts: all.drafts.filter(d => !cust || names(d).includes(cust)), hidden: cust ? 0 : all.hidden };
    pending = waiting.filter(mine);
  };
  /** 청구데이터 가운데 아직 확정하지 않은 금액. 줄이 많으면 오래 걸려 표를 먼저 보이고 나중에 붙임 */
  const loadPending = async () => { const at = ym; try { const { items } = await api('/settlement-docs/pending', { query: { ym: at } }); if (at === ym) { waiting = items; if (items.length && page.isConnected && location.hash.startsWith('#/settlement-docs') && !location.hash.split('/')[3]) draw(); } } catch (e) { fail(e); } };
  const reload = async () => { all = await api('/settlement-docs', { query: { ym } }); draw(); };
  const months = [...new Set([ym, thisMonth(), lastMonth(), ...all.months])].sort().reverse();
  actions.innerHTML = `<select class="inp" data-ym aria-label="정산월" style="width:auto">${months.map(m => `<option value="${m}"${m === ym ? ' selected' : ''}>${ymText(m)}</option>`).join('')}</select>
    <select class="inp" data-cust aria-label="고객사" style="width:auto;max-width:220px"></select>
    ${can('settle.edit') ? `<button type="button" class="btn" data-new title="확정한 정산 없이 항목을 직접 적어 만듭니다">${icon.plus}직접 만들기</button>` : ''}`;
  actions.querySelector('[data-ym]').onchange = async e => { ym = e.target.value; waiting = []; try { await reload(); loadPending(); } catch (err) { fail(err); } };
  const pick = actions.querySelector('[data-cust]');
  pick.onchange = () => { cust = pick.value; draw(); };
  /** 그 정산월에 정산이나 청구데이터가 있는 고객사. 고른 고객사는 달을 바꿔도 남겨 둠 */
  const customers = () => {
    const list = [...new Set([...all.items, ...all.others, ...waiting].map(x => x.customer).concat(Object.keys(all.missing), all.drafts.flatMap(d => names(d).slice(1)), cust).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ko'));
    pick.innerHTML = `<option value="">고객사 전체</option>${list.map(n => `<option value="${esc(n)}"${n === cust ? ' selected' : ''}>${esc(n)}</option>`).join('')}`;
  };
  actions.querySelector('[data-new]')?.addEventListener('click', create);
  /** 카테고리별 금액 표 (12-22 사용자). 칸이 많아 그 달에 금액이 없는 카테고리는 빼고 아래에 이름만 적음 */
  function table() {
    const others = r.others.map((c, i) => ({ c, i }));
    const cats = Object.keys(CATS).filter(k => r.items.some(d => d.groups[k]) || r.others.some(c => c.groups[k])), none = Object.keys(CATS).filter(k => !cats.includes(k) && !pending.some(x => x.section === k));
    const dash = '<span class="sub">—</span>', off = c => c?.diff ? `<div class="sub o">오차 ${sign(c.diff)}</div>` : '';
    const cell = (v, c) => `<td class="r">${v ? won(v) : dash}${off(c)}</td>`;
    /** 협력사 정산(원자료) · 정산 확정 · 오차. 원자료를 준 업체의 줄에만 있음 */
    const compare = (c, at, supply) => !c ? `<td class="r cmp">${dash}</td><td class="r">${dash}</td><td class="r">${dash}</td>`
      : `<td class="r cmp">${won(c.claim)}<div class="sub">${c.bill ? '청구데이터' : '협력사 파일'}</div>${c.guess ? '<div class="sub o">청구 협력사명 미지정</div>' : ''}</td><td class="r">${won(c.amount)}${supply !== undefined && supply !== c.amount ? '<div class="sub">비교한 주문만</div>' : ''}</td>
        <td class="r"><button type="button" class="btn sm" data-cmp="${at}" aria-label="${esc(c.customer)} ${esc(c.party)} 오차 보기">${c.diff ? `<b class="o">${sign(c.diff)}</b>` : '0'}</button></td>`;
    // 고객사 청구와 단계별 지급은 서로 겹치는 돈이라 단계마다 따로 더함
    const sums = new Map();
    for (const d of r.items) {
      const name = d.role === 'customer' ? '고객사 청구' : d.levels.map(LEVEL).join(', ') || '직접 만든 협력사 정산', t = sums.get(name) || { n: 0, order: d.role === 'customer' ? -1 : d.levels[0] ?? 9, groups: {}, supply: 0, c: null };
      t.n++; cats.forEach(k => { t.groups[k] = (t.groups[k] || 0) + d.groups[k]; }); t.supply += d.supply;
      if (d.compare) { t.c ||= { claim: 0, amount: 0, diff: 0 }; ['claim', 'amount', 'diff'].forEach(k => { t.c[k] += d.compare[k]; }); }
      sums.set(name, t);
    }
    return `<section class="card"><div class="scroll-x"><table class="t sd-list"><thead><tr><th>순번</th><th>고객사 / 공급자</th>${cats.map(k => `<th class="r">${CATS[k]}</th>`).join('')}<th class="r">공급가액</th><th class="r cmp">협력사 정산</th><th class="r">정산 확정</th><th class="r">오차</th><th>메일 작성</th></tr></thead><tbody>
      ${r.items.map((d, i) => `<tr class="click" data-i="${i}" tabindex="0"><td>${i + 1}</td><td><span class="stack"><b>${esc(d.customer)}</b><span class="sub">${esc(d.party)} · ${esc(d.levels.map(LEVEL).join(', ') || '직접 만듦')}</span>${d.role === 'customer' ? '<span class="pill navy">거래명세서·정산서</span>' : '<span class="pill">협력사 거래명세서·정산서</span>'}</span></td>${cats.map(k => cell(d.groups[k], d.compare?.groups[k])).join('')}
        <td class="r"><b>${won(d.supply)}</b>${d.unknown ? `<div class="sub o">금액 모르는 ${won(d.unknown)}건 제외</div>` : ''}</td>${compare(d.compare, `d${i}`, d.supply)}<td>${d.no_send && (!d.mailed_at || d.mail_changed) ? '<span class="pill">발송 안 함</span>' : d.mailed_at ? `${esc(d.mailed_at.slice(5, 16))}${d.mail_changed ? '<div class="sub o">그 뒤 금액이 바뀜</div>' : ''}` : '<span class="sub">없음</span>'}</td></tr>`).join('')}
      ${others.map(({ c, i }) => `<tr><td></td><td><span class="stack"><b>${esc(c.customer)}</b><span class="sub">${esc(c.party)}${c.against.length ? ` · ${esc(c.against.map(l => `${LEVEL(l.level)} ${l.name}`).join(', '))} 금액과 비교` : ''}</span><span class="pill">${c.kind === 'carrier' ? '계약에 없는 업체 · 비교만' : '비교만'}</span></span></td>${cats.map(k => c.groups[k] ? `<td class="r">${dash}${off(c.groups[k])}</td>` : cell(0)).join('')}<td class="r">${dash}</td>${compare(c, `o${i}`)}<td></td></tr>`).join('')}</tbody>
      <tfoot>${[...sums].sort((x, y) => x[1].order - y[1].order).map(([name, t]) => `<tr><td></td><td><span class="stack"><b>${esc(name)} 합계</b><span class="sub">문서 ${t.n}건</span></span></td>${cats.map(k => cell(t.groups[k])).join('')}<td class="r"><b>${won(t.supply)}</b></td>${t.c ? `<td class="r cmp">${won(t.c.claim)}</td><td class="r">${won(t.c.amount)}</td><td class="r"><b class="${t.c.diff ? 'o' : ''}">${sign(t.c.diff)}</b></td>` : `<td class="r cmp">${dash}</td><td class="r">${dash}</td><td class="r">${dash}</td>`}<td></td></tr>`).join('')}</tfoot></table></div>
      <div class="sub" style="padding:10px 20px 0">협력사 정산은 협력사 파일이나 청구데이터에 적힌 금액이고, 정산 확정은 같은 주문을 계약 단가로 확정한 금액입니다. 다른 업체가 청구한 주문과 직접 추가한 항목은 비교에서 빠집니다. 둘 다 착불비를 뺀 공급가액이며, 오차가 +이면 협력사가 더 청구한 것입니다. 이 세 칸은 내부 확인용이라 합계와 정산서, 엑셀, 메일에는 들어가지 않습니다.${r.hidden ? ` 보기 권한이 없는 청구데이터 ${won(r.hidden)}건은 비교에서 뺐습니다.` : ''}</div>
      ${none.length ? `<div class="sub" style="padding:10px 20px 14px">${ymText(ym)}에 금액이 없는 카테고리: ${none.map(k => CATS[k]).join(', ')}</div>` : ''}</section>`;
  }
  /** 정산서를 만들 수 없는(확정 전) 청구데이터 금액 */
  function pendingCard() {
    if (!pending.length) return '';
    const STATE = { new: '정산 전', draft: '확정 전', unlinked: '고객사 매칭 전' };
    const go = x => x.state === 'unlinked' ? ['#/carrier-bills', '청구데이터 열기'] : x.state === 'draft' ? ['#/partner-settlements', '정산 검증 열기'] : [`#/partner-settlements/new/${encodeURIComponent(x.customer)}/${x.section}`, '정산 만들기'];
    return `<section class="card" data-pending><div class="card-h"><h2>아직 확정하지 않은 청구데이터</h2><span class="sub">위 표의 금액에 들어 있지 않습니다</span></div><div class="scroll-x"><table class="t"><thead><tr><th>고객사</th><th>카테고리</th><th>청구한 업체</th><th class="r">건수</th><th class="r">청구 금액 (공급가액)</th><th>상태</th><th></th></tr></thead><tbody>
      ${pending.map(x => `<tr><td>${x.customer ? `<b>${esc(x.customer)}</b>` : '<span class="sub">정하지 않음</span>'}</td><td>${CATS[x.section]}</td><td>${x.side === 'sell' ? '매출 청구데이터' : esc(x.carrier)}</td><td class="r">${won(x.cnt)}</td><td class="r"><b>${won(x.supply)}</b></td><td><span class="pill">${STATE[x.state]}</span></td><td>${x.state !== 'new' || can('settle.edit') ? `<a href="${go(x)[0]}">${go(x)[1]}</a>` : ''}</td></tr>`).join('')}</tbody></table></div></section>`;
  }
  /** 오차가 어떤 주문 때문인지. 내부 확인용 */
  async function causes(c) {
    try {
      const x = await api('/settlement-docs/compare', { query: { ym, customer: c.customer, party: c.party, kind: c.kind } });
      let only = '';
      const files = x.sources.map(s => `<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:6px"><a href="#/partner-settlements/${s.id}" data-close-go>${esc([CATS[s.category], s.file_name].filter(Boolean).join(' · ') || '정산 열기')}</a>${s.guess ? '<span class="sub o">청구 협력사명이 비어 있어 마지막 단계로 봤습니다</span>' : ''}${!s.bill && s.levels.length && can('settle.edit') ? `<label class="sub">청구데이터 작성 <select class="inp" data-sender="${s.id}" style="width:auto">${s.guess || !s.levels.some(l => l.name === s.partner_name) ? '<option value="">선택</option>' : ''}${s.levels.map(l => `<option value="${esc(l.name)}"${!s.guess && l.name === s.partner_name ? ' selected' : ''}>${LEVEL(l.level)} ${esc(l.name)}</option>`).join('')}</select></label>` : ''}</div>`).join('');
      const m = modal(`${c.customer} · ${c.party} 오차`, '<div data-body></div>', { wide: true });
      m.el.classList.add('xwide');
      const show = () => {
        const list = x.orders.filter(o => !only || only in o.why), names = Object.fromEntries(x.reasons.map(w => [w.key, w.name]));
        m.el.querySelector('[data-body]').innerHTML = `<div class="sub">${ymText(ym)} · 공급가액 기준${c.against.length ? ` · ${esc(c.against.map(l => `${LEVEL(l.level)} ${l.name}`).join(', '))}의 확정 금액과 비교` : ''}${x.no_claim ? ` · 원자료에 금액이 없는 ${won(x.no_claim)}건은 뺐습니다` : ''}</div>${files}
          <table class="t" style="margin-top:12px"><thead><tr><th>카테고리</th><th class="r">협력사 정산</th><th class="r">정산 확정</th><th class="r">오차</th></tr></thead><tbody>${Object.entries(x.groups).map(([k, g]) => `<tr><td>${CATS[k]}</td><td class="r">${won(g.claim)}</td><td class="r">${won(g.amount)}</td><td class="r">${sign(g.diff)}</td></tr>`).join('')}</tbody><tfoot><tr><td><b>합계</b></td><td class="r"><b>${won(x.claim)}</b></td><td class="r"><b>${won(x.amount)}</b></td><td class="r"><b>${sign(x.diff)}</b></td></tr></tfoot></table>
          ${x.reasons.length ? `<div class="chips" style="display:flex;flex-wrap:wrap;gap:6px;margin:14px 0 8px"><button type="button" class="btn sm${only ? '' : ' primary'}" data-why="">전체 주문 ${won(x.order_cnt)}건</button>${x.reasons.map(w => `<button type="button" class="btn sm${only === w.key ? ' primary' : ''}" data-why="${w.key}">${w.name} ${won(w.orders)}건 ${sign(w.amount)}</button>`).join('')}</div>
          <div class="scroll-x"><table class="t"><thead><tr><th>일자</th><th>주문번호 / 고객명</th><th>품목명</th><th class="r">협력사 정산</th><th class="r">정산 확정</th><th class="r">오차</th><th>까닭</th></tr></thead><tbody>${list.map(o => `<tr><td>${esc(o.date || '')}</td><td><span class="stack"><span>${esc(o.order_no || '')}</span><span class="sub">${esc(o.recipient || '')}</span></span></td><td class="wrap">${esc(o.items)}</td><td class="r">${won(o.claim)}</td><td class="r">${won(o.amount)}</td><td class="r"><b>${sign(o.diff)}</b></td><td class="wrap" style="min-width:210px">${Object.entries(o.why).map(([k, v]) => `<div>${names[k]} ${sign(v)}</div>`).join('')}${o.diff ? '' : '<div class="sub">합계는 같지만 항목끼리 상쇄된 주문</div>'}</td></tr>`).join('')}</tbody></table></div>${x.order_cnt > x.orders.length ? `<div class="sub" style="margin-top:8px">오차가 큰 ${won(x.orders.length)}건만 보입니다.</div>` : ''}` : '<div class="empty">오차가 있는 주문이 없습니다.</div>'}${x.rounding ? `<div class="sub" style="margin-top:8px">주문별 오차의 합과 전체 오차는 부가세를 나눈 끝수와 원 단위 반올림으로 ${won(Math.abs(x.rounding))}원 다릅니다.</div>` : ''}`;
        m.el.querySelectorAll('[data-why]').forEach(b => { b.onclick = () => { only = b.dataset.why; show(); }; });
        m.el.querySelectorAll('[data-close-go]').forEach(a => a.addEventListener('click', () => m.close()));
        m.el.querySelectorAll('[data-sender]').forEach(s => { s.onchange = async () => {
          if (!s.value) return;
          try { await api(`/settlement-docs/sender/${s.dataset.sender}`, { method: 'PUT', body: { partner_name: s.value } }); m.close(); toast('저장했습니다. 확정한 금액은 그대로이고 비교하는 업체만 바뀝니다.'); await reload(); } catch (e) { fail(e); }
        }; });
      };
      show();
    } catch (e) { fail(e); }
  }
  function draw() {
    choose(); customers();
    const missing = Object.entries(r.missing);
    page.innerHTML = `${r.drafts.length ? `<div class="notice">확정하지 않은 정산 ${r.drafts.length}건은 금액에 들어 있지 않습니다: ${r.drafts.map(d => `<a href="#/partner-settlements/${d.id}">${esc(d.customer_list)}${d.category ? ` ${esc(CATS[d.category])}` : ''}</a>`).join(', ')}. 정산 검증에서 확정하면 들어갑니다.</div>` : ''}
      ${missing.length ? `<div class="notice">고객사에 청구할 금액을 알 수 없는 주문이 있어 고객사 문서에서 빠졌습니다: ${missing.map(([c, n]) => `${esc(c)} ${won(n)}건`).join(', ')}. 문서를 열어 [항목 추가]로 넣어 주세요.</div>` : ''}
      ${r.items.length || r.others.length ? table()
      : `<section class="card"><div class="empty">${ymText(ym)}에 ${cust ? `${esc(cust)}의 ` : ''}확정한 정산이 없습니다. 정산 검증에서 정산을 확정하면 여기에 문서가 생깁니다.</div></section>`}${pendingCard()}`;
    page.querySelectorAll('[data-cmp]').forEach(b => { b.onclick = e => { e.stopPropagation(); const at = b.dataset.cmp, i = at.slice(1); causes(at[0] === 'd' ? r.items[i].compare : r.others[i]); }; b.onkeydown = e => e.stopPropagation(); });
    page.querySelectorAll('[data-i]').forEach(tr => {
      tr.onclick = () => { location.hash = link(ym, r.items[tr.dataset.i]); };
      tr.onkeydown = e => { if (e.key === 'Enter') tr.onclick(); };
    });
  }
  /** 정산본이 없는 달(보관료·도급비만 청구 등) */
  async function create() {
    try {
      const S = await api('/partner-settlements/setup');
      const m = modal('직접 만들기', `<div class="grid" style="grid-template-columns:1fr"><label class="field">고객사<select class="inp" data-c>${nameOptions(S.customers, cust, '선택')}</select></label>
        <label class="field">문서<select class="inp" data-r><option value="customer">고객사에 보낼 거래명세서·정산서</option><option value="partner">협력사에 보낼 정산서</option></select></label>
        <label class="field">공급자 (계약사 또는 협력사)<input class="inp" data-p list="sd-party" maxlength="100" data-known="carrier" placeholder="이름을 적어 찾기"><datalist id="sd-party">${[...new Set([...r.items.map(x => x.party), ...S.partners])].map(n => `<option value="${esc(n)}">`).join('')}</datalist></label></div>`,
      { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>만들기</button>' });
      m.el.querySelector('[data-ok]').onclick = () => {
        const d = { customer: m.el.querySelector('[data-c]').value, role: m.el.querySelector('[data-r]').value, party: m.el.querySelector('[data-p]').value.trim() };
        if (!d.customer || !d.party) { toast('고객사와 공급자를 고르세요.', true); return; }
        m.close(); location.hash = link(ym, d);
      };
    } catch (e) { fail(e); }
  }
  draw(); loadPending();
}

/* ---------- 문서 하나 ---------- */
async function detail(page, actions, key) {
  let d, date = today(), show = { bill: true, sheet: true, detail: true, stock: true, receipt: key.role === 'customer' }, off = new Set(), shots = [], got = ''; // 처음부터 모두 선택 (12-22 사용자)
  const load = async (first = false) => { d = await api('/settlement-docs/view', { query: key }); if (first) d.receipts.forEach(x => x.on || off.add(x.key)); draw(); await pull().catch(fail); };
  /** 정산서와 함께 내보낼 영수증 (2027-01-02 사용자). 고른 항목의 것만 */
  const chosen = () => show.receipt ? d.receipts.filter(x => x.files.length && !off.has(x.key)) : [];
  const pull = async () => {
    const want = chosen().flatMap(x => x.files.map(f => f.id)).join();
    if (want === got) return;
    const list = await loadReceipts(chosen());
    shots.forEach(f => f.url && URL.revokeObjectURL(f.url)); shots = list; got = want;
    const box = page.querySelector('[data-docs]');
    if (box) box.innerHTML = paperHtml(2);
  };
  /** 파일 이름 뒤의 정산 종류 (12-23 사용자): 같은 회사를 약칭별로 따로 뽑으면 상호명이 같아 파일 이름이 겹침 */
  const kinds = () => { const list = d.groups.filter(g => g.items.some(x => x.amount)).map(g => g.label); return list.length ? `_${list.length > 3 ? `${list[0]} 외 ${list.length - 1}` : list.join('·')}` : ''; };
  // 밖으로 나가는 문서·메일·파일 이름은 상호명 (12-23 사용자: 약칭은 내부에서만)
  const base = () => `${d.from.name}_${ymText(d.ym)} ${d.customer_info.name} ${d.role === 'customer' ? '물류비 정산 내역' : '정산서'}${kinds()}`.replace(/[\\/:*?"<>|]/g, ' ');
  const guardDocs = () => { if (!sheets().length) throw new Error('내보낼 문서를 하나 이상 고르세요.'); };

  function draw() {
    actions.innerHTML = `<a class="btn" href="#/settlement-docs/${d.ym}" style="text-decoration:none">목록</a><button type="button" class="btn" data-xlsx>${icon.down}엑셀</button><button type="button" class="btn" data-print>인쇄</button>${can('settle.edit') ? '<button type="button" class="btn" data-memo>정산비고</button>' : ''}<button type="button" class="btn primary" data-mail>메일 쓰기</button>`;
    const info = [['사업자번호', 'biz_no'], ['대표자명', 'ceo_name'], ['주소', 'address'], ['업태', 'biz_type'], ['종목', 'biz_item']].filter(([, k]) => !d.from[k]).map(x => x[0]);
    page.innerHTML = `<section class="card no-print"><div class="card-h" style="border-bottom:0"><h2>${esc(d.customer)} · ${ymText(d.ym)}</h2><span class="sub">${d.customer_info.name !== d.customer ? `문서에 적히는 상호명 ${esc(d.customer_info.name)} · ` : ''}공급자 ${esc(d.party)}${d.sources.length ? ` · 정산 ${d.sources.map(s => `<a href="#/partner-settlements/${s.id}">${esc(CATS[s.category] || s.file_name || '열기')}</a>`).join(', ')}` : ''}</span></div>
      <div style="padding:0 20px 16px;display:flex;flex-wrap:wrap;gap:16px;align-items:center"><label class="ck"><input type="checkbox" data-show="bill"${show.bill ? ' checked' : ''}> 거래명세서</label><label class="ck"><input type="checkbox" data-show="sheet"${show.sheet ? ' checked' : ''}> 정산서</label><label class="ck"><input type="checkbox" data-show="detail"${show.detail ? ' checked' : ''}> 세부 정산서${details().length ? ` (${esc(details().map(x => x.sheet).join(', '))})` : ''}</label><label class="ck"><input type="checkbox" data-show="stock"${show.stock && d.stock.items.length ? ' checked' : ''}${d.stock.items.length ? '' : ' disabled'}> 재고확인증${d.stock.items.length ? '' : ' <span class="sub">(재고 수량이 있는 보관비가 없음)</span>'}</label><label class="ck"><input type="checkbox" data-show="receipt"${show.receipt && d.receipts.some(x => x.files.length) ? ' checked' : ''}${d.receipts.some(x => x.files.length) ? '' : ' disabled'}> 영수증${d.receipts.some(x => x.files.length) ? '' : ' <span class="sub">(붙인 영수증이 없음)</span>'}</label><label class="ck">작성일 <input class="inp sm" type="date" data-date value="${date}" style="width:auto"></label><span class="sub">고른 문서가 엑셀·인쇄에 들어갑니다</span></div></section>
      ${d.no_send ? `<div class="notice no-print">${NO_SEND} 미리 보기와 엑셀은 그대로 쓸 수 있습니다.</div>` : ''}
      ${d.closed ? `<div class="notice navy no-print">마감한 정산입니다. 고치려면 <a href="#/settlement-progress">정산 진행</a>에서 마감을 먼저 해제해 주세요.</div>` : ''}
      ${d.unknown || d.missing ? `<div class="notice no-print">${[d.unknown && `계약에서 이 공급자의 금액을 알 수 없는 주문 ${won(d.unknown)}건이 빠졌습니다.`, d.missing && `계약 단가가 없어 고객사 금액을 알 수 없는 주문 ${won(d.missing)}건이 빠졌습니다.`].filter(Boolean).join(' ')} 아래 [항목 추가]로 넣거나 정산 검증에서 확정을 풀고 계약 단가를 이어 주세요.</div>` : ''}
      ${show.bill && (!d.from.id || info.length) ? `<div class="notice no-print">거래명세서의 공급자 칸이 비어 있습니다. ${d.from.id ? `거래처 관리에서 ${esc(d.party)}의 ${info.join(', ')} 칸을 채워 주세요.` : `거래처 관리에 ${esc(d.party)}이(가) 없습니다. 등록해 주세요.`} <a href="#/partners">거래처 관리</a></div>` : ''}
      ${d.customer_info.id ? '' : `<div class="notice no-print">거래처 관리에 ${esc(d.customer)}이(가) 없어 문서에 상호명 대신 이 이름이 나갑니다. <a href="#/partners">거래처 관리</a></div>`}
      ${show.stock && d.stock.excluded ? `<div class="notice no-print">정산에서 제외한 재고 ${won(d.stock.excluded)}건은 재고확인증에 들어 있지 않습니다.</div>` : ''}
      ${columnsCard()}
      ${linesCard()}
      ${receiptsCard()}
      <div class="sf-view" data-docs>${paperHtml(2)}</div>
      ${logCard()}`;
    bind();
  }

  /** 받는 곳: 고객사 문서는 고객사, 협력사 거래명세서는 돈을 주는 위 단계 업체 */
  const toName = () => d.to.map(x => x.name).join(', ');
  /** 거래명세서의 줄: 기타 정산에 도급비를 합침 (엑셀과 같음) */
  /** 거래명세서 보관비 줄의 비고: 센터 이름 (12-22 사용자) */
  const centers = () => [...new Set((d.details.storage || []).map(x => x.center).filter(Boolean))].join(', ');
  const billRows = () => {
    const g = k => d.groups.find(x => x.key === k);
    const list = ['install', 'parcel', 'return', 'transport', 'storage', 'handling', 'etc'].map(k => { const v = g(k).total + (k === 'etc' ? g('labor').total : 0); return [g(k).label, v, withVat(v), k === 'storage' ? centers() : '']; });
    // 줄마다 반올림한 합계의 합이 맨 아래 합계와 같도록, 1원 차이는 금액이 가장 큰 줄에서 맞춤
    const big = list.reduce((a, x) => Math.abs(x[1]) > Math.abs(a[1]) ? x : a);
    big[2] += d.total - list.reduce((a, x) => a + x[2], 0);
    return list;
  };
  /** 화면·인쇄·엑셀이 함께 쓰는 시트 목록 */
  const sheets = () => [
    ...(show.bill ? [billSheet({ from: d.from, to: toName(), ym: d.ym, date, supply: d.supply, vat: d.vat, total: d.total, rows: billRows(), linked: show.sheet })] : []),
    ...(show.sheet ? [settleSheet({ customer: d.customer_info.name, from: d.from.name, ym: d.ym, groups: d.groups.map(g => ({ ...g, items: splitColumns(g.key, g.items, detailList(g.key)).items })), cod: splitColumns('install', [], detailList('install'), d.cod).cod, supply: d.supply, vat: d.vat, total: d.total, notes: notes() })] : []),
    ...(show.detail ? details() : []),
    ...(show.stock && d.stock.items.length ? [stockSheet({ from: d.from, ym: d.ym, items: d.stock.items })] : []),
  ];
  const detailList = k => [...(d.details[k] || []), ...d.lines.filter(l => l.section === k).map(l => ({ manual: 1, form: l.item, item: l.item, note: l.note, qty: l.qty, date: l.date, recipient: l.recipient, goods: l.goods, remark: l.remark, amount: l.amount, items: { [l.item]: l.amount } }))];
  /** 카테고리별 세부 정산서. 직접 추가한 항목도 넣어 정산서의 소계와 맞음 */
  function details() {
    return Object.keys(d.form).flatMap(k => {
      const list = detailList(k);
      return list.length ? detailSheets(k, k === 'etc' ? '기타정산' : d.form[k].label, list, d.columns.on.map(c => [c, d.columns.all[c]])) : [];
    });
  }
  /** limit = 시트마다 보일 쪽 수 */
  const paperHtml = limit => sheets().map(sh => {
    const list = pages(sh, limit);
    return (sh.source ? `<div class="sub sf-more no-print"><b>${esc(sh.sheet)}</b> · 원자료: ${esc(sh.source)} (화면에만 보입니다)</div>` : '')
      + list.map(p => `<div class="sf-page${p.landscape ? ' land' : ''}"><div style="zoom:${p.scale.toFixed(4)}">${p.html}</div></div>`).join('')
      + (list.total > list.length ? `<div class="sub sf-more no-print">${esc(sh.sheet)} ${won(list.total)}쪽 가운데 ${list.length}쪽만 보입니다. 엑셀·인쇄에는 모두 들어갑니다.</div>` : '');
  }).join('') + receiptPages(shots) || '<section class="card no-print"><div class="empty">보여 줄 문서를 고르세요.</div></section>';
  /** 정산서 비고: 보관 센터(12-22 사용자)와 직접 추가한 항목의 비고, 그 아래에 직원이 적은 정산비고(12-26 사용자) */
  const notes = () => {
    const list = [...(centers() ? [`보관 센터: ${centers()}`] : []), ...d.lines.filter(l => l.note).map(l => `${l.item}: ${l.note}`)];
    return [...list, ...wrapMemo(d.memos.find(x => x.open).memo, 6 - list.length)];
  };

  /** 입출고비 시트에 더 넣을 주문 정보 칸 (2027-01-02 사용자). 고객사마다, 고객사 정산서와 협력사 정산서를 따로 기억 */
  const columnsCard = () => !d.details.handling?.length ? '' : `<section class="card no-print"><div class="card-h"><h2>입출고비 시트에 넣을 칸</h2><span class="sub">${esc(d.customer)}의 ${d.role === 'customer' ? '고객사 정산서' : '협력사 정산서 모두'}에 적용되고, 다음 달에도 그대로 씁니다.</span></div>
    <div style="padding:14px 20px 16px;display:flex;flex-wrap:wrap;gap:8px 16px">${Object.entries(d.columns.all).map(([k, l]) => `<label class="ck"><input type="checkbox" data-col="${k}"${d.columns.on.includes(k) ? ' checked' : ''}${can('settle.edit') ? '' : ' disabled'}> ${esc(l)}</label>`).join('')}</div></section>`;

  /** 기타 정산 항목마다 영수증과 붙일지 여부. 확정한 뒤에도 여기서 붙일 수 있음 */
  function receiptsCard() {
    if (!d.receipts.length) return '';
    const edit = can('settle.edit') && !d.closed, docs = chosen().flatMap(x => x.files).filter(f => f.name).length;
    return `<section class="card no-print"><div class="card-h"><h2>기타 정산 영수증</h2><span class="sub">고른 영수증이 정산서와 함께 나갑니다. 사진은 정산서 뒤 쪽과 엑셀의 "영수증" 시트에 들어가고, PDF 같은 파일은 메일에 따로 첨부됩니다${docs ? `. 파일 ${docs}개는 인쇄에 나오지 않습니다` : ''}</span></div>
      <div class="scroll-x"><table class="t"><thead><tr><th>함께 내보내기</th><th>등록일</th><th>내역</th><th>영수증</th></tr></thead><tbody>${d.receipts.map((x, i) => `<tr><td><input type="checkbox" data-rc-on="${i}" aria-label="${esc(x.item)} 영수증 함께 내보내기"${x.files.length && !off.has(x.key) ? ' checked' : ''}${x.files.length && show.receipt ? '' : ' disabled'}></td><td>${esc(x.date || '—')}</td><td class="wrap"><b>${esc(x.item)}</b></td>
        <td><button type="button" class="btn sm" data-rc="${i}"${edit || x.files.length ? '' : ' disabled'}>${x.files.length ? `영수증 ${x.files.length}개 보기` : edit ? '영수증 붙이기' : '없음'}</button></td></tr>`).join('')}</tbody></table></div></section>`;
  }

  function linesCard() {
    const edit = can('settle.edit') && !d.closed;
    if (!edit && !d.lines.length) return '';
    return `<section class="card no-print"><div class="card-h"><h2>직접 추가한 항목</h2><span class="sub">정산에 없는 관리비, 패널티, 도급비 등을 넣습니다. 이 문서에만 들어갑니다. 계약사와 협력사에 함께 넣으려면 <a href="#/settlement-extras">추가 정산 관리</a>에서 하불 구조를 정해 등록하세요</span></div>
      ${d.lines.length ? `<div class="scroll-x"><table class="t"><thead><tr><th>구분</th><th>내역</th><th class="r">공급가액</th><th>비고</th>${edit ? '<th></th>' : ''}</tr></thead><tbody>${d.lines.map(l => `<tr><td>${esc(d.form[l.section]?.label || l.section)}</td><td>${esc(l.item)}</td><td class="r">${won(l.amount)}</td><td class="wrap">${esc(l.note || '')}</td>${edit ? `<td><button type="button" class="btn sm warn" data-del="${l.id}" aria-label="${esc(l.item)} 삭제">삭제</button></td>` : ''}</tr>`).join('')}</tbody></table></div>` : ''}
      ${edit ? `<form data-add class="card-b" style="display:flex;flex-flow:row wrap;gap:10px;align-items:flex-end"><label class="field">구분<select class="inp sm" name="section">${Object.entries(d.form).map(([k, f]) => `<option value="${k}"${k === 'etc' ? ' selected' : ''}>${f.label}</option>`).join('')}</select></label>
        <label class="field">내역<input class="inp sm" name="item" list="sd-items" maxlength="50" required><datalist id="sd-items"></datalist></label><label class="field">공급가액 (빼는 금액은 -)<input class="inp sm" name="amount" inputmode="text" required style="text-align:right"></label>
        <label class="field" style="flex:1 1 200px">비고 (정산서에 나감)<input class="inp sm" name="note" maxlength="200"></label><button class="btn primary">항목 추가</button></form>` : ''}</section>`;
  }
  const logCard = () => !d.logs.length ? '' : `<section class="card no-print"><div class="card-h"><h2>메일 작성 기록</h2><span class="sub">메일 파일을 만든 기록입니다. 실제 발송은 아웃룩의 보낸 편지함에서 확인하세요</span></div><div class="scroll-x"><table class="t"><thead><tr><th>일시</th><th>직원</th><th>받는 사람</th><th>첨부</th><th class="r">공급가액</th></tr></thead><tbody>
    ${d.logs.map(l => `<tr><td>${esc(l.created_at.slice(0, 16))}</td><td>${esc(l.user_name || '')}</td><td class="wrap">${esc(l.mail_to || '(비움)')}</td><td>${esc(l.files)}</td><td class="r">${won(l.supply)}${Number(l.supply) !== d.supply ? '<div class="sub o">지금과 다름</div>' : ''}</td></tr>`).join('')}</tbody></table></div></section>`;

  function bind() {
    page.querySelectorAll('[data-show]').forEach(c => { c.onchange = () => { show[c.dataset.show] = c.checked; draw(); pull().catch(fail); }; });
    const cols = [...page.querySelectorAll('[data-col]')];
    cols.forEach(c => { c.onchange = async () => { const on = cols.filter(x => x.checked).map(x => x.dataset.col); cols.forEach(x => { x.disabled = true; }); try { await api('/settlement-docs/columns', { method: 'PUT', body: { ...key, cols: on } }); } catch (e) { fail(e); } await load().catch(fail); }; });
    page.querySelectorAll('[data-rc-on]').forEach(c => { c.onchange = () => { off[c.checked ? 'delete' : 'add'](d.receipts[c.dataset.rcOn].key); draw(); pull().catch(fail); }; });
    page.querySelectorAll('[data-rc]').forEach(b => { const x = d.receipts[b.dataset.rc]; b.onclick = () => receiptsModal({ name: x.item, box: x.box, target: x.row ? { row: x.row } : { extra: x.extra }, done: y => { if (y.count !== x.files.length || y.box !== x.box) { got = '-'; load().catch(fail); } } }); });
    page.querySelector('[data-date]').onchange = e => { if (e.target.value) { date = e.target.value; draw(); } };
    const run = async (b, f) => { if (b.disabled) return; b.disabled = true; try { guardDocs(); await pull(); await f(); } catch (e) { fail(e); } finally { b.disabled = false; } };
    const on = (q, f) => { const b = actions.querySelector(q); b.onclick = () => run(b, async () => { if (await gate(d.ym, [d.customer], 'output')) await f(); }); }; // 시작 전 항목이 남으면 막음 (2027-01-02 사용자)
    on('[data-xlsx]', async () => { download(await xlsxBlob(), `${base()}.xlsx`); for (const f of docFiles()) download(f.blob, f.name); });
    on('[data-print]', print);
    actions.querySelector('[data-mail]').onclick = e => run(e.currentTarget, async () => { if (d.no_send) throw new Error(NO_SEND); if (await gate(d.ym, [d.customer], 'output')) mail(); });
    const note = actions.querySelector('[data-memo]');
    if (note) note.onclick = memo;
    page.querySelectorAll('[data-del]').forEach(b => { b.onclick = async () => {
      if (!confirm('이 항목을 삭제할까요?')) return;
      try { await api(`/settlement-docs/lines/${b.dataset.del}`, { method: 'DELETE' }); await load(); } catch (e) { fail(e); }
    }; });
    const f = page.querySelector('[data-add]');
    if (!f) return;
    const items = () => { page.querySelector('#sd-items').innerHTML = d.form[f.section.value].items.map(n => `<option value="${esc(n)}">`).join(''); };
    items(); f.section.onchange = items;
    f.onsubmit = async e => {
      e.preventDefault();
      const b = f.querySelector('button'); b.disabled = true;
      try { await api('/settlement-docs/lines', { method: 'POST', body: { ...key, section: f.section.value, item: f.item.value, amount: f.amount.value, note: f.note.value } }); await load(); toast('항목을 추가했습니다.'); }
      catch (err) { b.disabled = false; toast(errText(err), true); }
    };
  }

  /** 정산비고 (12-26 사용자): 정산서 비고에 들어갈 문구를 적고, 고객사·1~5차 협력사 가운데 넣을 문서를 고름 */
  function memo() {
    const own = d.memos.find(x => x.open), at = l => d.memos.map((x, i) => ({ x, i })).filter(({ x }) => l === 0 ? x.role === 'customer' : x.role === 'partner' && (x.levels[0] ?? 9) === l);
    const row = (label, { x, i }) => `<div class="memo-to"><label class="ck"><input type="checkbox" data-to="${i}"${x.open ? ' checked' : ''}> <b>${label}</b> ${esc(x.role === 'customer' ? d.customer : x.party)}${x.role === 'customer' && at(0).length > 1 ? ` <span class="sub">공급자 ${esc(x.party)}</span>` : ''}${x.open ? ' <span class="pill navy">지금 연 문서</span>' : ''}</label>
        ${x.memo && !x.open ? `<div class="sub"><span class="was">${esc(x.memo)}</span> <button type="button" class="btn sm" data-load="${i}">이 문구 불러오기</button></div>` : ''}</div>`;
    const rows = [0, 1, 2, 3, 4, 5].filter(l => l < 5 || at(l).length).map(l => at(l).map(t => row(l ? t.x.levels.map(LEVEL).join(', ') : '고객사', t)).join('') || `<div class="memo-to"><label class="ck sub"><input type="checkbox" disabled> ${l ? LEVEL(l) : '고객사'} (이 정산에 없음)</label></div>`).join('') + at(9).map(t => row('직접 만든 협력사 정산서', t)).join('');
    const m = modal('정산비고', `<div style="display:grid;gap:12px"><label class="field">정산서 비고에 넣을 문구<textarea class="inp" data-text rows="6" maxlength="500">${esc(own.memo)}</textarea></label>
      <span class="sub">적은 대로 정산서의 비고 칸에 나갑니다. 비고 칸은 여섯 줄이고, 보관 센터와 추가한 항목의 비고가 먼저 들어갑니다. 비우고 저장하면 지워집니다.</span>
      <div><b>넣을 문서</b> <span class="sub">여러 곳을 고르면 같은 문구가 들어갑니다. 다르게 넣으려면 한 곳씩 저장하세요</span>${rows}</div><div class="notice" data-warn hidden></div></div>`,
    { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
    const $ = q => m.el.querySelector(q), text = $('[data-text]'), ok = $('[data-ok]');
    let loaded = false; // 다른 문서의 문구를 불러왔으면 지금 문서의 문구도 덮어쓰는 것
    const picked = () => [...m.el.querySelectorAll('[data-to]:checked')].map(c => d.memos[c.dataset.to]);
    const check = () => {
      const over = picked().filter(x => x.memo && x.memo !== text.value.trim() && (!x.open || loaded));
      $('[data-warn]').hidden = !over.length;
      $('[data-warn]').textContent = over.length ? `이미 문구가 있는 문서입니다: ${over.map(x => x.role === 'customer' ? `고객사 ${d.customer}` : x.party).join(', ')}. 저장하면 ${text.value.trim() ? '위에 적은 문구로 바뀝니다.' : '있던 문구가 지워집니다.'}` : '';
      ok.textContent = over.length ? (text.value.trim() ? '바꾸고 저장' : '지우고 저장') : '저장';
      ok.disabled = !picked().length;
    };
    m.el.querySelectorAll('[data-to]').forEach(c => { c.onchange = check; });
    m.el.querySelectorAll('[data-load]').forEach(b => { b.onclick = () => { text.value = d.memos[b.dataset.load].memo; loaded = true; check(); text.focus(); }; });
    text.oninput = check;
    ok.onclick = async () => {
      const to = picked();
      ok.disabled = true;
      try {
        await api('/settlement-docs/memos', { method: 'PUT', body: { ...key, memo: text.value, targets: to.map(x => ({ party: x.party, role: x.role, before: x.memo })) } });
        m.close(); await load();
        toast(`문서 ${to.length}곳의 정산비고를 ${text.value.trim() ? '저장했습니다.' : '비웠습니다.'}`);
      } catch (e) { toast(errText(e), true); ok.disabled = false; }
    };
  }

  async function print() {
    const old = document.title, box = page.querySelector('[data-docs]');
    box.innerHTML = paperHtml(Infinity);
    document.title = base(); // 인쇄 창에서 파일로 저장할 때 이름
    document.body.classList.add('print-quote');
    window.addEventListener('afterprint', () => { document.title = old; document.body.classList.remove('print-quote'); box.innerHTML = paperHtml(2); }, { once: true });
    await Promise.all([...box.querySelectorAll('.sf-rc img')].map(x => x.decode().catch(() => {}))); // 그림이 그려지기 전에 인쇄 창이 뜨면 빈 쪽이 나감
    window.print();
  }
  const xlsxBlob = async () => { const rc = await receiptSheet(shots); return makeFormBook([...sheets().map(forExcel), ...(rc ? [rc] : [])]); };
  /** 사진이 아닌 영수증(PDF 등): 엑셀에 넣을 수 없어 따로 보냄 */
  const docFiles = () => shots.filter(f => f.name).map(f => ({ name: `${receiptTitle(f).replace(/[\\/:*?"<>|]/g, ' ')}_${f.name}`, type: f.blob.type, blob: f.blob }));

  /** 견적서와 같은 방식(12-22 사용자): 받는 사람·제목·본문·첨부가 든 메일 파일(.eml)을 내려받아 아웃룩에서 보냄 */
  function mail() {
    const what = [show.bill && '거래명세서', show.sheet && '정산서', show.detail && details().length && '세부 정산서', show.stock && d.stock.items.length && '재고확인증', shots.length && '영수증'].filter(Boolean).join('·');
    const subject = d.role === 'customer' ? `${ymText(d.ym)} ${d.customer_info.name} 물류비 정산 내역 송부의 건` : `${ymText(d.ym)} ${d.customer_info.name} 정산서 송부의 건`;
    const m = modal('메일 쓰기', `<div style="display:grid;gap:12px"><div><b>받는 사람</b> <span class="sub">${esc(d.mail_name)} 담당자</span>
        ${d.contacts.length ? d.contacts.map(c => `<label class="ck" style="display:flex;gap:8px;margin-top:6px"><input type="checkbox" data-to value="${esc(c.email)}"${Number(c.recv_email) ? ' checked' : ''}> ${esc([c.name, c.duty].filter(Boolean).join(' · ') || '담당자')} <span class="sub">${esc(c.email)}</span></label>`).join('') : `<div class="notice" style="margin-top:6px">거래처 관리에 ${esc(d.mail_name)} 담당자 이메일이 없습니다. 아래에 직접 적어도 됩니다.</div>`}</div>
      <label class="field">다른 이메일 (여러 개는 쉼표로)<input class="inp" data-more></label>
      <label class="field">제목<input class="inp" data-subject value="${esc(subject)}"></label>
      <label class="field">본문<textarea class="inp" data-text rows="12" style="height:auto">안녕하세요. ${esc(state.user.name)}입니다.\n\n${ymText(d.ym)} ${esc(d.customer_info.name)} ${what}를 첨부와 같이 보내 드립니다.\n\n- 정산월 : ${ymText(d.ym)}\n- 공급가액 : ${won(d.supply)}원 (VAT 별도)\n- 합계금액 : ${won(d.total)}원 (VAT 포함)\n\n확인하시고 문의 사항이 있으시면 회신 부탁드립니다.\n감사합니다.</textarea></label>
      ${signatureField}
      <span class="sub">[메일 만들기]를 누르면 엑셀이 첨부된 메일 파일이 내려받아집니다. 열면 아웃룩에 새 메일이 열리고, [보내기]를 눌러야 나갑니다.</span></div>`,
    { wide: true, footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>메일 만들기</button>' });
    const signed = bindSignature(m.el);
    const $ = q => m.el.querySelector(q), ok = $('[data-ok]');
    ok.onclick = async () => {
      const more = $('[data-more]').value.split(/[,;\s]+/).filter(Boolean), bad = more.filter(x => !/^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+\.[^\s@<>,;:"()[\]\\]+$/.test(x));
      if (bad.length) { toast(`이메일 주소를 확인해 주세요: ${bad.join(', ')}`, true); return; }
      const to = [...new Set([...[...m.el.querySelectorAll('[data-to]:checked')].map(x => x.value), ...more])];
      if (!to.length && !confirm('받는 사람이 없습니다. 아웃룩에서 직접 적을까요?')) return;
      ok.disabled = true;
      try {
        if ((await api('/settlement-docs/view', { query: key })).no_send) throw new Error(NO_SEND); // 창을 연 뒤 계약에서 끈 경우
        // 거래명세서·정산서는 엑셀만 첨부, PDF 는 쓰지 않음 (12-22 사용자 "안써", "필요없어")
        const files = [{ name: `${base()}.xlsx`, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', blob: await xlsxBlob() }, ...docFiles()];
        download(await eml({ to, subject: $('[data-subject]').value.trim() || subject, ...await signed($('[data-text]').value), files }), `${base()}_메일.eml`);
        await api('/settlement-docs/logs', { method: 'POST', body: { ...key, to, files: `${what} 엑셀`, supply: d.supply } });
        m.close(); await load();
        toast('메일 파일을 내려받았습니다. 열면 아웃룩에 첨부된 새 메일이 열립니다.');
      } catch (e) { fail(e); ok.disabled = false; }
    };
  }
  await load(true);
}

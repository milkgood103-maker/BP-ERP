// 고객사 제출용 간이 영수증 (12-24 사용자): 주문번호가 같은 구매를 묶고 구매 사진을 옆에 붙여, 화면에서 캡처하거나 그림으로 복사해 보냄.
// 크기는 A4 의 6분의 1(105 x 99mm)이고 인쇄·PDF 는 쓰지 않음. 공급자는 그 고객사 계약의 계약사이고(12-24 사용자) 쇼핑몰은 구매처로만 적음
import { api, esc, fail, modal, num, options, toast, today, won } from './core.js';
import { combo } from './combo.js';
import { isMobile } from './mobile.js';
import { loadHtml2pdf } from './pages/quotes.js';
import { photoUrl } from './supply-parts.js';
import { download } from './xlsx.js';

const plain = s => String(s || '').replace(/\(주\)|㈜|주식회사|\s/g, '').toLowerCase();
const dots = s => s ? s.replace(/-/g, '.') : '';

/** use 가 있으면(기타 정산 영수증, 2027-01-02) 그림을 복사하지 않고 그 파일을 넘기고 닫음 */
export async function receiptModal(x, use = null) {
  let d;
  try { d = await api(`/supplies/${x.id}/receipt`); } catch (e) { fail(e); return; }
  const me = d.items.find(i => i.id === x.id);
  const same = i => i.price != null && i.customer_id === me.customer_id && i.bill_name === me.bill_name; // 다른 고객사 것은 처음에 빼 둠
  const shots = d.items.flatMap(i => i.buy_photos.map(p => ({ ...p, row: i.id })));
  const customer = d.partners.find(p => p.customer_id && p.customer_id === me.customer_id);
  const label = p => p.short === p.name ? p.name : `${p.name} (${p.short})`;
  const names = d.partners.map(p => ({ id: p.id, name: label(p) }));
  const other = !customer && !me.own_bill ? me.bill : ''; // 거래처에 없는 고객사 이름
  const m = modal('고객사 제출용 간이 영수증', `<div class="rc-wrap"><div class="rc" data-paper></div></div>
    <form class="rc-opt"><div class="grid g2"><label class="field">받는 고객사<select class="inp" name="to"><option value="">선택</option>${other ? `<option value="other" selected>${esc(other)} (거래처에 없음)</option>` : ''}${options(names, customer?.id)}</select></label>
      <label class="field">공급자 (계약사)<select class="inp" name="from">${options(names, '', { empty: '선택' })}</select></label></div>
      <div data-warn></div>
      ${d.items.length > 1 ? `<div class="field"><span>같은 주문번호의 품목</span>${d.items.map(i => `<label class="m-row" style="font-weight:400"><input type="checkbox" data-row="${i.id}"${same(i) || i.id === x.id ? ' checked' : ''}${i.price == null ? ' disabled' : ''}><span class="m-grow">${esc(i.item)} ${num(i.buy_qty)}개 <span class="sub">${esc(i.center)} · ${esc(i.bill)}${i.price == null ? ' · 금액 없음' : ''}</span></span></label>`).join('')}</div>` : ''}
      ${shots.length > 1 ? `<div class="field"><span>넣을 구매 사진</span><div class="m-row" style="flex-wrap:wrap">${shots.map((p, n) => `<label class="m-row" style="font-weight:400;flex:none"><input type="checkbox" data-shot="${p.id}"${same(d.items.find(i => i.id === p.row)) ? ' checked' : ''}>사진 ${n + 1}</label>`).join('')}</div></div>` : ''}
      <span class="sub">보내기 전에 사진에 비밀번호, 집 주소, 카드번호가 보이지 않는지 확인해 주세요. 세금계산서를 대신하는 문서는 아닙니다.</span></form>`,
  { footer: `<button type="button" class="btn" data-close>닫기</button>${isMobile() ? '' : '<button type="button" class="btn" data-save>이미지 저장</button>'}<button type="button" class="btn primary" data-copy>${use ? '이 영수증 넣기' : isMobile() ? '이미지 저장' : '이미지 복사'}</button>` });
  m.el.classList.add('rc-modal');
  const $ = q => m.el.querySelector(q), paper = $('[data-paper]'), el = $('form').elements;
  const chosen = (key, list) => { const boxes = [...m.el.querySelectorAll(`[data-${key}]`)]; return boxes.length ? list.filter(v => boxes.some(b => b.checked && Number(b.dataset[key]) === v.id)) : list; };
  const partner = k => d.partners.find(p => p.id === Number(el[k].value));
  const called = (p, name) => [p.short, p.name].some(n => plain(n) === plain(name));
  let ready = Promise.resolve(), firms = [];
  const digits = p => String(p.biz_no || '').replace(/\D/g, '');
  /** 받는 고객사의 계약에서 계약사를 찾음. 한 곳이면 저절로 고르고, 여럿이거나 없으면 전에 고른 곳, 그것도 없으면 사람이 고름 */
  function findFirm() {
    const to = partner('to'), of = p => d.contractors.filter(c => c.customer_id != null ? c.customer_id === p.id // 고객사 거래처가 적힌 계약은 그 거래처만 (상호명이 같은 다른 약칭에 붙지 않게)
      : called(p, c.customer) || (p === customer && plain(c.customer) === plain(me.bill)));
    let mine = to ? of(to) : el.to.value === 'other' ? d.contractors.filter(c => plain(c.customer) === plain(other)) : [];
    // 같은 회사를 다른 약칭으로도 등록해 둔 경우: 사업자번호가 같은 거래처의 계약
    if (to && !mine.length && digits(to)) mine = d.partners.filter(p => p !== to && digits(p) === digits(to)).flatMap(of);
    if (mine.some(c => !c.near)) mine = mine.filter(c => !c.near);
    firms = mine.map(c => { const p = d.partners.find(q => q.id === c.partner_id) || d.partners.find(q => plain(q.short) === plain(c.name)) || d.partners.find(q => called(q, c.name)); return { name: c.name, near: c.near, value: p ? String(p.id) : `n:${c.name}` }; });
    firms = firms.filter((f, n) => firms.findIndex(o => plain(o.value) === plain(f.value)) === n);
    el.from.querySelectorAll('[value^="n:"]').forEach(o => o.remove());
    for (const f of firms) if (f.value.startsWith('n:')) el.from.add(new Option(`${f.name} (거래처에 없음)`, f.value));
    const kept = to && String(d.firms[to.id] || '');
    el.from.value = firms.length === 1 ? firms[0].value : kept && d.partners.some(p => String(p.id) === kept) && (!firms.length || firms.some(f => f.value === kept)) ? kept : '';
  }
  const askFirm = () => !el.to.value ? '' : !firms.length ? '이 고객사로 등록한 계약이 없습니다. 공급자(계약사)를 골라 주시면 다음부터 그대로 나옵니다. <a href="#/contract-new">계약 등록</a>을 하면 저절로 나옵니다.'
    : `이 고객사와 계약한 계약사가 여럿입니다. 한 번 고르면 다음부터 그대로 나옵니다. ${firms.map(f => `<button type="button" class="btn sm" data-firm="${esc(f.value)}">${esc(f.name)}</button>`).join(' ')}`;
  /** 계약만으로 정해지지 않은 고객사는 고른 곳을 기억 */
  const keepFirm = () => {
    const to = partner('to'), from = partner('from');
    if (!to || !from || firms.length === 1) return;
    d.firms[to.id] = from.id;
    api('/supplies/receipt-firm', { method: 'POST', body: { customer_id: to.id, partner_id: from.id } }).catch(fail);
  };

  function draw() {
    const from = partner('from') || { name: el.from.value.slice(2) }, near = firms.find(f => f.near && f.value === el.from.value)?.near, to = el.to.value === 'other' ? other : partner('to')?.name || '', rows = chosen('row', d.items), pics = chosen('shot', shots).slice(0, 4);
    const ship = rows.reduce((a, i) => a + i.shipping, 0), total = rows.reduce((a, i) => a + i.amount, 0), unit = i => Math.ceil(i.price / i.buy_qty);
    const days = [...new Set(rows.map(i => i.bought_on))].filter(Boolean).sort();
    paper.classList.toggle('solo', !pics.length);
    paper.innerHTML = `<div class="rc-doc"><h3>간이 영수증</h3>
        <div class="rc-to"><b>${esc(to) || '&nbsp;'}</b> 귀하<span>작성일 ${dots(today())}</span></div>
        <table class="rc-from"><tbody><tr><th rowspan="4">공<br>급<br>자</th><th>사업자번호</th><td colspan="3">${esc(from.biz_no || '')}</td></tr>
          <tr><th>상호</th><td>${esc(from.name || '')}</td><th>성명</th><td>${esc(from.ceo_name || '')}</td></tr>
          <tr><th>주소</th><td colspan="3">${esc(from.address || '')}</td></tr>
          <tr><th>업태</th><td>${esc(from.biz_type || '')}</td><th>종목</th><td>${esc(from.biz_item || '')}</td></tr></tbody></table>
        <table class="rc-items"><thead><tr><th>품목</th><th>수량</th><th>단가</th><th>금액</th></tr></thead><tbody>
          ${rows.map(i => `<tr><td>${esc(i.item)}</td><td class="r">${num(i.buy_qty)}</td><td class="r">${won(unit(i))}</td><td class="r">${won(i.price)}</td></tr>`).join('')}
          ${ship ? `<tr><td>배송비</td><td></td><td></td><td class="r">${won(ship)}</td></tr>` : ''}</tbody>
          <tfoot><tr><th>합계</th><td colspan="3" class="r">₩ ${won(total)}</td></tr></tfoot></table>
        <dl><dt>주문번호</dt><dd>${esc(me.order_no || '-')}</dd><dt>구매일</dt><dd>${esc(days.map(dots).join(', '))}</dd><dt>구매처</dt><dd>${esc(me.shop || '')}</dd></dl>
        <p>${rows.some(i => i.price % i.buy_qty) ? '단가는 원 아래를 올린 값입니다. ' : ''}위 금액을 영수(청구)함.</p></div>
      ${pics.length ? `<div class="rc-pics n${pics.length}">${pics.map(p => `<div data-pic="${p.id}"></div>`).join('')}</div>` : ''}`;
    ready = Promise.all(pics.map(async p => {
      const img = new Image();
      img.alt = '구매 사진'; img.src = await photoUrl(p.id);
      await img.decode();
      paper.querySelector(`[data-pic="${p.id}"]`)?.replaceChildren(img);
    }));
    ready.catch(() => toast('구매 사진을 열지 못했습니다.', true));
    const miss = [['사업자번호', 'biz_no'], ['대표자명', 'ceo_name'], ['주소', 'address'], ['업태', 'biz_type'], ['종목', 'biz_item']].filter(([, k]) => !from[k]).map(k => k[0]);
    const warn = [!el.from.value ? askFirm() : !from.id ? `계약사 ${esc(from.name)}은(는) 거래처 관리에 없어 이름만 나옵니다. <a href="#/partners">거래처 관리</a>에 등록하면 사업자번호와 주소도 나옵니다.` : miss.length ? `거래처 관리에서 ${esc(from.name)}의 ${miss.join(', ')}을(를) 채우면 영수증에 나옵니다.` : '',
      near && `구매일에 맞는 계약이 없어 가장 가까운 계약(${dots(near)})의 계약사를 넣었습니다.`,
      !el.to.value && (me.own_bill ? '당사 부담으로 산 비품이라 고객사가 정해져 있지 않습니다. 받는 고객사를 고르면 공급자(계약사)가 저절로 나옵니다.' : '받는 고객사를 골라 주세요.'), !me.order_no && '주문번호가 없습니다. [구매 내역 고치기]에서 적으면 영수증에 나오고, 같은 주문의 품목이 함께 묶입니다.',
      !shots.length && '구매 사진이 없습니다. [구매 내역 고치기]에서 캡처한 화면을 붙여넣어 주세요.', !rows.length && '영수증에 넣을 품목을 골라 주세요.'].filter(Boolean);
    $('[data-warn]').innerHTML = warn.length ? `<div class="notice" style="display:block">${warn.join('<br>')}</div>` : '';
  }
  /** 보이는 영수증과 사진을 한 장의 그림으로 */
  async function picture() {
    if (!el.to.value || !el.from.value || !chosen('row', d.items).length) throw new Error('받는 고객사와 공급자, 품목을 먼저 골라 주세요.');
    await ready;
    const html2pdf = await loadHtml2pdf(), w = paper.offsetWidth, h = paper.offsetHeight;
    const canvas = await html2pdf().set({ margin: 0, html2canvas: { scale: 3, backgroundColor: '#ffffff', logging: false }, jsPDF: { unit: 'px', format: [w, h], orientation: w > h ? 'landscape' : 'portrait', hotfixes: ['px_scaling'] } }).from(paper).toCanvas().get('canvas');
    return new Promise((ok, no) => canvas.toBlob(b => b ? ok(b) : no(new Error('그림을 만들지 못했습니다.')), 'image/png'));
  }
  const fileName = () => `간이영수증_${partner('to')?.name || other}_${me.order_no || me.bought_on}.png`.replace(/[\\/:*?"<>|]/g, ' ');
  const run = (btn, fn) => async () => { if (btn.disabled) return; btn.disabled = true; try { await fn(); } catch (e) { fail(e); } btn.disabled = false; };
  const save = async () => { download(await picture(), fileName()); toast('이미지를 저장했습니다.'); };
  const copy = async () => {
    if (isMobile() || !navigator.clipboard?.write) return save();
    const made = picture(); // 사파리는 누른 순간에 복사를 시작해야 해서 만들고 있는 그림을 그대로 넘김
    made.catch(() => {});
    try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': made })]); } catch { download(await made, fileName()); toast('복사할 수 없어 이미지 파일로 저장했습니다.'); return; }
    toast('이미지를 복사했습니다. 카톡이나 메일에 Ctrl+V로 붙여넣으세요.');
  };
  $('[data-copy]').onclick = run($('[data-copy]'), use ? async () => { const f = new File([await picture()], fileName(), { type: 'image/png' }); m.close(); await use(f); } : copy);
  if ($('[data-save]')) $('[data-save]').onclick = run($('[data-save]'), save);
  $('form').onsubmit = e => e.preventDefault();
  $('form').addEventListener('change', e => {
    if (e.target.dataset.shot && chosen('shot', shots).length > 4) { e.target.checked = false; toast('사진은 4장까지 넣을 수 있습니다.', true); }
    if (e.target === el.to) findFirm();
    if (e.target === el.from) keepFirm();
    draw();
  });
  $('[data-warn]').addEventListener('click', e => { if (e.target.closest('a')) m.close();
    const firm = e.target.closest('[data-firm]');
    if (firm) { el.from.value = firm.dataset.firm; keepFirm(); draw(); }
  });
  findFirm();
  draw();
  for (const k of ['to', 'from']) combo(el[k], { placeholder: '이름을 적어 찾기' });
}

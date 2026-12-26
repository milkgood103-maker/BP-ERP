// 휴대폰 비품 도착 등록 (12-24 사용자): 구매확정·도착대기 비품을 골라 도착일·받은 수량·사진 4장까지. 이미 등록한 것은 비품 구매 화면에서 봄
import { api, can, esc, fail, md, num, options, toast } from '../core.js';
import { arriveModal, askTrack, canAsk, trackLink, trackPill } from '../supply-parts.js';

const f = { center: '', q: '' };

export async function render(page) {
  const [meta, first] = await Promise.all([api('/supplies/meta'), api('/supplies', { query: { status: 'bought' } })]);
  let r = first;
  page.innerHTML = `<div class="filters m-filters"><div class="grid g2"><label class="field inline">센터<select class="inp sm" name="center">${options(meta.options.filter(o => o.kind === 'center').map(o => ({ id: o.name, name: o.name })), f.center, { empty: '전체' })}</select></label>
      <label class="field inline">찾기<input type="search" class="inp sm" name="q" placeholder="품목, 신청자, 운송장" value="${esc(f.q)}"></label></div></div><div class="m-list" data-list></div>`;
  page.querySelectorAll('[name]').forEach(el => el.addEventListener('input', () => { f[el.name] = el.value; draw(); }));
  f.center = page.querySelector('[name=center]').value;
  const reload = async () => { r = await api('/supplies', { query: { status: 'bought' } }); draw(); window.dispatchEvent(new Event('bp:supplies')); };

  function draw() {
    const word = f.q.replace(/[\s-]/g, '').toLowerCase();
    // 배달이 끝났거나 오늘 올 것부터, 그다음 먼저 산 것부터
    const near = x => x.track_level >= 5 ? 0 : 1;
    const list = r.items.filter(x => (!f.center || x.center === f.center) && [x.item, x.asked_by, x.note, x.shop, x.order_no, x.tracking_no].join('|').replace(/[\s-]/g, '').toLowerCase().includes(word))
      .sort((a, b) => near(a) - near(b) || String(a.bought_on).localeCompare(String(b.bought_on)));
    const box = page.querySelector('[data-list]');
    box.innerHTML = `<span class="sub">도착한 비품을 누르면 도착일, 받은 수량, 사진을 등록합니다.</span>${list.map(x => `<div class="m-card" data-id="${x.id}">
        <span class="m-row"><b class="m-cust">${esc(x.item)}${x.buy_qty ? ` · ${num(x.buy_qty)}개` : ''}</b>${trackPill(x) || `<span class="pill ${x.stage === 'shipping' ? 'navy' : 'violet'}">${x.stage === 'shipping' ? '도착대기' : '구매확정'}</span>`}</span>
        <span class="sub">${md(`${x.bought_on} 00:00:00`)} 구매 · ${esc(x.center)} · ${esc(x.asked_by)}${x.shop ? ` · ${esc(x.shop)}` : ''}</span>${x.note ? `<span class="sub">${esc(x.note)}</span>` : ''}
        ${x.carrier ? `<span class="m-row"><span class="m-grow">${trackLink(x, meta.carriers)}</span>${canAsk(x, r.tracker) ? '<button type="button" class="btn sm" data-track style="flex:none">배송 조회</button>' : ''}</span>` : ''}
        <button type="button" class="btn primary" data-arrive>도착 등록</button></div>`).join('') || `<div class="empty">${r.items.length ? '이 조건의 비품이 없습니다.' : '도착을 기다리는 비품이 없습니다.'}</div>`}`;
    box.querySelectorAll('[data-id]').forEach(el => {
      const x = r.items.find(i => i.id === Number(el.dataset.id));
      el.onclick = async e => {
        if (e.target.closest('a')) return;
        const b = e.target.closest('[data-track]');
        if (!b) { arriveModal(x, { carriers: meta.carriers, manage: can('supply.manage'), onDone: async msg => { toast(msg); await reload().catch(fail); } }); return; }
        b.disabled = true;
        try { r.tracker = (await askTrack(x)).tracker; } catch (err) { fail(err); }
        draw();
      };
    });
  }
  draw();
}

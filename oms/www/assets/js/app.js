// 앱 진입점: 로그인, 메뉴, 화면 이동
import { api, can, esc, fail, field, modal, run, setToken, state, toast, token, values } from './core.js';
import * as companies from './pages/companies.js';
import * as centers from './pages/centers.js';
import * as users from './pages/users.js';
import * as items from './pages/items.js';
import * as inboundForm from './pages/inbound-form.js';
import * as inboundConfirm from './pages/inbound-confirm.js';
import * as inboundList from './pages/inbound-list.js';
import * as stock from './pages/stock.js';

// 완성한 메뉴만 보여 줌. 새 화면은 여기에 한 줄씩 추가
const ROUTES = {
  companies: { page: companies, group: '기준 정보', title: '고객 관리', desc: '고객사와 협력사를 등록합니다. 정산 비율과 단가는 ERP에서 관리합니다.', perm: 'master.view' },
  centers: { page: centers, group: '기준 정보', title: '센터 관리', desc: 'Hub와 FDC만 재고를 가집니다. External은 재고를 두지 않는 외부 거점입니다.', perm: 'master.view' },
  users: { page: users, group: '기준 정보', title: '사용자 관리', desc: '자기보다 아래 권한만 줄 수 있고, 위 권한의 사용자는 보이지 않습니다.', perm: 'user.manage' },
  items: { page: items, group: '기준 정보', title: '품목 관리', desc: '고객사 상품을 등록합니다. 세변합과 CBM은 크기를 적으면 저절로 계산됩니다.', perm: 'item.view' },
  'inbound-form': { page: inboundForm, group: '입고 관리', title: '입고 등록', desc: '들어올 상품을 미리 등록합니다. 재고는 확정할 때 들어갑니다.', perm: 'inbound.edit' },
  'inbound-confirm': { page: inboundConfirm, group: '입고 관리', title: '입고 확정', desc: '받은 수량을 확인해 확정하면 그때 재고에 들어갑니다.', perm: 'inbound.view' },
  'inbound-list': { page: inboundList, group: '입고 관리', title: '입고 현황', desc: '확정한 입고를 보고 라벨과 입고 지시서를 인쇄합니다.', perm: 'inbound.view' },
  stock: { page: stock, group: '재고 관리', title: '재고 현황', desc: '수량은 직접 고칠 수 없고 입고 확정과 취소로만 바뀝니다.', perm: 'stock.view' },
};
const app = document.getElementById('app');
const visible = () => Object.entries(ROUTES).filter(([, r]) => can(r.perm));

function shell(key) {
  const r = ROUTES[key], groups = {};
  for (const [k, x] of visible()) (groups[x.group] ||= []).push(`<a href="#/${k}"${k === key ? ' aria-current="page"' : ''}>${x.title}</a>`);
  app.innerHTML = `<div class="shell"><aside class="side">
    <div class="brand"><img src="assets/img/symbol-reverse.svg" alt="">BP프렌즈 OMS</div>
    <nav aria-label="메뉴">${Object.entries(groups).map(([g, l]) => `<h3>${g}</h3>${l.join('')}`).join('')}</nav>
    <div class="me">${esc(state.user.name)}<small>${esc(state.user.role_label)}</small><button type="button" data-pw>비밀번호</button><button type="button" data-out>로그아웃</button></div>
  </aside><div class="main"><header class="top"><button type="button" class="btn menu-btn" data-menu>메뉴</button><div><h1>${r ? r.title : '안내'}</h1>${r ? `<p>${r.desc}</p>` : ''}</div><div class="acts" data-acts></div></header><main class="page" data-page></main></div></div>`;
  const side = app.querySelector('.side');
  app.querySelector('[data-menu]').onclick = e => { e.stopPropagation(); side.classList.toggle('open'); };
  app.querySelector('.main').addEventListener('click', () => side.classList.remove('open'));
  app.querySelector('[data-pw]').onclick = () => passwordModal();
  app.querySelector('[data-out]').onclick = async () => { await api('/auth/logout', { method: 'POST' }).catch(() => {}); leave(); };
  document.title = (r ? r.title + ' | ' : '') + 'BP프렌즈 OMS';
  return { page: app.querySelector('[data-page]'), acts: app.querySelector('[data-acts]') };
}
function leave() { setToken(null); state.user = state.look = null; location.hash = '#/login'; }

function loginView() {
  document.title = 'BP프렌즈 OMS';
  app.innerHTML = `<div class="login"><form><div class="brand"><img src="assets/img/symbol-navy.svg" alt="">BP프렌즈 OMS</div>
    ${field('아이디', 'login_id', '', { attr: 'autocomplete="username" autocapitalize="none" required' })}${field('비밀번호', 'password', '', { type: 'password', attr: 'autocomplete="current-password" required' })}
    <button class="btn go">로그인</button></form></div>`;
  const form = app.querySelector('form');
  form.login_id.focus();
  form.onsubmit = e => {
    e.preventDefault();
    run(form.querySelector('button'), async () => {
      const r = await api('/auth/login', { method: 'POST', body: { ...values(form), device_id: deviceId() } });
      setToken(r.token); state.user = r.user; state.look = null;
      location.hash = '#/';
      route();
    }, form);
  };
}
/** 전에 로그인한 기기인지 알아보는 번호 (다른 곳에서 비밀번호를 틀려도 내 기기는 잠기지 않게) */
function deviceId() {
  let id = localStorage.getItem('oms_device');
  if (!id) localStorage.setItem('oms_device', id = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join(''));
  return id;
}

function passwordModal() {
  const m = modal('비밀번호 바꾸기', `<form class="in" style="padding:0" id="pwf">${field('지금 비밀번호', 'old', '', { type: 'password', attr: 'autocomplete="current-password"' })}${field('새 비밀번호', 'new', '', { type: 'password', attr: 'autocomplete="new-password"' })}<p class="sub">영문, 숫자, 특수기호를 모두 섞어 8자 이상</p></form>`, { foot: '<button type="submit" form="pwf" class="btn go">바꾸기</button>' });
  m.el.querySelector('form').onsubmit = e => {
    e.preventDefault();
    run(m.el.querySelector('footer .go'), async () => {
      state.user = (await api('/auth/password', { method: 'POST', body: values(m.el) })).user;
      m.close(); toast('비밀번호를 바꿨습니다.'); route();
    }, m.el);
  };
}

let turn = 0;
async function route() {
  const mine = ++turn;
  document.querySelectorAll('.modal-bg').forEach(x => x.remove());
  if (!token()) return loginView();
  try { state.user ||= (await api('/auth/me')).user; } catch (e) { if (e.status === 401) return loginView(); app.innerHTML = '<div class="empty">서버에 연결하지 못했습니다. 잠시 뒤 새로 고침해 주세요.</div>'; return fail(e); }
  if (mine !== turn) return;
  if (state.user.must_change) {
    shell('').page.innerHTML = '<div class="note orange">처음 받은 비밀번호를 바꾸면 메뉴가 열립니다.</div>';
    return passwordModal();
  }
  const [key, ...args] = location.hash.replace(/^#\/?/, '').split('/');
  if (!ROUTES[key] || !can(ROUTES[key].perm)) {
    const first = visible()[0]?.[0];
    if (first) return location.replace('#/' + first);
    shell('').page.innerHTML = '<div class="card empty">이 권한으로 쓸 수 있는 메뉴는 아직 준비 중입니다.</div>';
    return;
  }
  const ui = shell(key);
  try { await ROUTES[key].page.render(ui, args); } catch (e) { if (mine === turn && e.status !== 401) { ui.page.innerHTML = `<div class="card empty">${esc(e.message)}</div>`; } }
}
window.addEventListener('hashchange', route);
route();

// 공통 도우미: API 호출, 화면 조각, 안내, 창
const TOKEN = 'oms_token';
export const state = { user: null, look: null };
export const token = () => localStorage.getItem(TOKEN);
export const setToken = t => t ? localStorage.setItem(TOKEN, t) : localStorage.removeItem(TOKEN);
export const can = p => !!state.user?.can.includes(p);

export class ApiError extends Error {
  constructor(status, body) { super(body?.error || '요청을 처리하지 못했습니다.'); this.status = status; this.fields = body?.fields || {}; }
}
const auth = () => token() ? { Authorization: 'Bearer ' + token(), 'X-Auth-Token': token() } : {};
const unread = s => new ApiError(s, { error: `서버가 요청을 처리하지 못했습니다. 잠시 뒤 다시 해 주세요. (${s})` });

export async function api(path, { method = 'GET', body, query, raw } = {}) {
  const q = new URLSearchParams(Object.entries(query || {}).filter(([, v]) => v !== '' && v != null));
  const headers = auth();
  let payload = null;
  if (body) {
    payload = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
    const bytes = new TextEncoder().encode(payload);
    if (bytes.length > PART) { headers['X-Parts'] = await sendParts(new Blob([bytes])); payload = null; }
  }
  const res = await fetch('api' + path + ([...q].length ? '?' + q : ''), { method, headers, body: payload });
  if (raw && res.ok) return res;
  const data = await res.json().catch(() => null);
  if (res.status === 401 && path !== '/auth/login') { setToken(null); state.user = null; location.hash = '#/login'; }
  if (!data) throw unread(res.status);
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

/* 카페24는 요청이 128KB를 넘으면 막으므로 큰 것은 90KB씩 먼저 보내고 서버(Parts.php)가 합침 */
const PART = 90000;
async function sendParts(blob) {
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join(''), count = Math.ceil(blob.size / PART);
  let next = 0;
  const one = async n => {
    const res = await fetch(`api/parts?id=${id}&n=${n}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', ...auth() }, body: blob.slice(n * PART, (n + 1) * PART) });
    if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({ error: unread(res.status).message })));
  };
  await one(next++);
  await Promise.all([1, 2, 3, 4].map(async () => { while (next < count) await one(next++); }));
  return `${id}:${count}`;
}
export async function upload(owner, ownerId, files) {
  const sent = [];
  for (const f of files) {
    if (f.size > 15 * 1024 * 1024) throw new ApiError(422, { error: `${f.name}: 15MB 이하만 올릴 수 있습니다.` });
    if (!f.size) throw new ApiError(422, { error: `${f.name}: 빈 파일입니다.` });
    const small = await smallPhoto(f), [id, count] = (await sendParts(small)).split(':');
    sent.push({ id, count: Number(count), name: f.name });
  }
  return api('/uploads', { method: 'POST', body: { owner, owner_id: ownerId, _files: { files: sent } } });
}
/** 휴대폰 사진은 긴 변 2000px 로 줄여서 보냄 */
async function smallPhoto(file) {
  if (!['image/jpeg', 'image/png'].includes(file.type)) return file;
  const img = await createImageBitmap(file).catch(() => null), by = img && 2000 / Math.max(img.width, img.height);
  if (!img || by >= 1) return file;
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * by); c.height = Math.round(img.height * by);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const small = await new Promise(done => c.toBlob(done, file.type, 0.85));
  return small && small.size < file.size ? small : file;
}

export async function look(force) {
  if (!state.look || force) state.look = await api('/lookups');
  return state.look;
}

export const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const num = (v, digits = 0) => v == null || v === '' ? '' : Number(v).toLocaleString('ko-KR', { minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, 3) });
export const signed = v => v > 0 ? '+' + num(v) : num(v);
export function day(shift = 0) { const x = new Date(); x.setDate(x.getDate() + shift); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; }
export const md = s => s ? String(s).slice(5, 10) : '';
export const mdhm = s => s ? String(s).slice(5, 16) : '';
export const pill = (t, k = '') => `<span class="pill ${k}">${esc(t)}</span>`;

export function toast(msg, err = false) {
  document.querySelectorAll('.toast').forEach(x => x.remove());
  const el = Object.assign(document.createElement('div'), { className: 'toast' + (err ? ' err' : ''), textContent: msg });
  el.setAttribute('role', err ? 'alert' : 'status');
  document.body.append(el);
  setTimeout(() => el.remove(), err ? 6000 : 2600);
}
export const fail = e => toast(e?.message || String(e), true);
/** 누르는 동안 두 번 눌리지 않게 하고, 틀린 칸은 칸 아래에 알려 줌 */
export async function run(btn, fn, root) {
  if (btn?.disabled) return;
  if (btn) btn.disabled = true;
  try { return await fn(); } catch (e) { root ? showErrors(root, e) : fail(e); } finally { if (btn) btn.disabled = false; }
}
export function showErrors(root, e) {
  root.querySelectorAll('.err').forEach(x => x.remove());
  root.querySelectorAll('.has-err').forEach(x => x.classList.remove('has-err'));
  const rest = [];
  for (const [k, msg] of Object.entries(e.fields || {})) {
    const f = root.querySelector(`[name="${CSS.escape(k)}"]`)?.closest('.field');
    if (f) { f.classList.add('has-err'); f.insertAdjacentHTML('beforeend', `<span class="err">${esc(msg)}</span>`); } else if (typeof msg === 'string') rest.push(msg);
  }
  toast(rest.join(' ') || e.message, true);
  root.querySelector('.has-err input, .has-err select')?.focus();
}

export const opts = (list, sel, empty) => (empty != null ? `<option value="">${esc(empty)}</option>` : '')
  + list.map(x => typeof x === 'object' ? x : { id: x, name: x }).map(x => `<option value="${esc(x.id)}"${String(x.id) === String(sel ?? '') ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
/** 목록에서 빠진 예전 값도 고른 상태로 보여 줌 */
export const nameOpts = (names, sel, empty) => opts(sel && !names.includes(sel) ? [...names, sel] : names, sel, empty);
export const field = (label, name, value = '', { type = 'text', cls = '', attr = '' } = {}) => `<label class="field ${cls}">${esc(label)}<input name="${name}" type="${type}" value="${esc(value)}" ${attr}></label>`;
export const select = (label, name, options, { cls = '', attr = '' } = {}) => `<label class="field ${cls}">${esc(label)}<select name="${name}" ${attr}>${options}</select></label>`;
export const card = (title, body, { note = '', acts = '' } = {}) => `<section class="card"><header><div><h2>${esc(title)}</h2>${note ? `<p>${esc(note)}</p>` : ''}</div><div class="acts">${acts}</div></header>${body}</section>`;
/** cols: [제목, 'n'|''|…] */
export const table = (cols, rows, empty = '자료가 없습니다.') => rows.length
  ? `<div class="scroll"><table><thead><tr>${cols.map(([t, c = '']) => `<th scope="col" class="${c}">${t}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
  : `<div class="empty">${esc(empty)}</div>`;
export function values(root) {
  const o = {};
  root.querySelectorAll('[name]').forEach(el => { o[el.name] = el.type === 'checkbox' ? (el.checked ? 1 : 0) : el.value; });
  return o;
}

export function modal(title, body, { wide = false, foot = '' } = {}) {
  const from = document.activeElement, bg = document.createElement('div');
  bg.className = 'modal-bg';
  bg.innerHTML = `<div class="modal${wide ? ' wide' : ''}" role="dialog" aria-modal="true" aria-label="${esc(title)}"><header><h2>${esc(title)}</h2><button type="button" class="x" data-close aria-label="닫기">×</button></header><div class="in">${body}</div>${foot ? `<footer>${foot}</footer>` : ''}</div>`;
  const key = e => { if (e.key === 'Escape' && [...document.querySelectorAll('.modal-bg')].pop() === bg) close(); };
  const close = () => { bg.remove(); document.removeEventListener('keydown', key); from?.focus?.(); };
  bg.addEventListener('click', e => { if (e.target.closest('[data-close]')) close(); });
  document.addEventListener('keydown', key);
  document.body.append(bg);
  bg.querySelector('.in input, .in select')?.focus();
  return { el: bg.firstElementChild, close };
}
export const ask = (title, text, yes, warn = false) => new Promise(done => {
  const m = modal(title, `<p>${esc(text)}</p>`, { foot: `<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn ${warn ? 'warn' : 'go'}" data-yes>${esc(yes)}</button>` });
  m.el.querySelector('[data-yes]').onclick = () => { done(true); m.close(); };
});

/** 인쇄. pages: HTML 조각들, size: @page 크기 */
export function printPages(pages, size = 'A4', margin = '15mm') {
  const box = document.getElementById('print');
  box.innerHTML = `<style>@page { size: ${size}; margin: ${margin}; }</style>` + pages.map(p => `<div class="sheet">${p}</div>`).join('');
  window.print();
}

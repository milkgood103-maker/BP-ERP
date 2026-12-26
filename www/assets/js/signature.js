// 메일 서명. 메일 파일(.eml)로 연 새 메일에는 아웃룩 서명이 자동으로 들어가지 않아 ERP 가 본문 아래에 넣음 (12-22 사용자)
// 천일택배·BP프렌즈 두 가지를 고르고 로그인한 직원 정보로 채움. 모양은 명함을 따름 (12-26 사용자, 천일택배는 초안에서 고치지 말 것)
import { api, esc, fail, showErrors, toast } from './core.js';

const FONT = "font-family:'맑은 고딕','Malgun Gothic',sans-serif";
const IMG = { chunil: ['주식회사 천일택배', 208, 38], 'chunil-group': ['천일정기화물자동차그룹', 131, 22], bp: ['BP프렌즈', 168, 43] };
const TABLE = 'cellpadding="0" cellspacing="0" border="0"';
/** 아웃룩(워드 엔진)은 div 의 안쪽 여백을 무시하므로 줄마다 표의 칸으로 만들고 여백은 칸에 줌 */
const cell = (html, css = '', attr = '') => `<td${attr} style="${FONT};font-size:9.0pt;line-height:15.0pt;color:#333333;white-space:nowrap;padding:0;${css}">${html}</td>`;
const lines = rows => `<table ${TABLE} style="border-collapse:collapse">${rows.filter(Boolean).map(r => `<tr>${r}</tr>`).join('')}</table>`;
const big = name => `<b style="${FONT};font-size:13.0pt;color:#111111;letter-spacing:1.5pt">${esc(name)}</b>`;
const label = (k, v, color) => cell(k, `font-weight:bold;color:${color};padding-right:9px`) + cell(v);

/** 서명 HTML. src(그림 이름) = 그림 주소: 화면에서는 파일, 메일에서는 cid. 비어 있는 정보는 줄을 빼고, 부서·주소·대표번호는 모든 직원이 같음 */
export function signHtml(kind, me, src) {
  const img = k => `<img src="${src(k)}" alt="${IMG[k][0]}" width="${IMG[k][1]}" height="${IMG[k][2]}" border="0" style="display:block;width:${IMG[k][1]}px;height:${IMG[k][2]}px">`;
  const one = (v, css) => v ? cell(esc(v), css) : '';
  if (kind === 'chunil') {
    const left = lines([
      cell(`${me.chunil_title ? `${esc(me.chunil_title)} &nbsp;` : ''}${big(me.name)}`, 'line-height:18.0pt'),
      cell('특송사업부 / 특화사업팀', 'color:#595959;padding-bottom:10px'), one(me.phone), one(me.mail_chunil), one(me.mail_bp),
    ]);
    const right = lines([cell('경기도 용인시 처인구 원삼면'), cell('맹리로 39', 'padding-bottom:10px')])
      + lines([label('TEL', '1800-0977', '#8A5200'), label('', '070-7166-1273', '#8A5200'), label('FAX', '031-460-2213', '#8A5200')]);
    return `<table ${TABLE} width="540" style="border-collapse:collapse;width:540px"><tr>${cell(img('chunil'), 'padding-bottom:12px;border-bottom:2px solid #F2A233', ' colspan="2"')}</tr>`
      + `<tr>${cell(left, 'padding-top:14px', ' width="290" valign="top"')}${cell(right, 'padding-top:14px', ' width="250" valign="top"')}</tr>`
      + `<tr>${cell(img('chunil-group'), 'padding-top:14px', ' valign="middle"')}${cell('www.chunilps.co.kr', 'padding-top:14px;font-weight:bold;color:#111111', ' valign="middle"')}</tr></table>`;
  }
  const navy = '#0B2F6B';
  const info = lines([cell(big(me.name), 'line-height:19.0pt'), cell(`운영본부 | ${esc(me.title)}`, 'color:#595959;padding-bottom:8px')])
    + lines([me.phone && label('휴대폰', esc(me.phone), navy), me.mail_bp && label('메일', esc(me.mail_bp), navy), label('주소', '경기도 용인시 처인구 원삼면 맹리로 39', navy)]);
  return `<table ${TABLE} width="540" style="border-collapse:collapse;width:540px"><tr>${cell(img('bp'), `padding-right:24px;border-right:2px solid ${navy}`, ' width="194" valign="middle"')}${cell(info, 'padding-left:24px', ' valign="top"')}</tr></table>`;
}

const FIELDS = [['mail_bp', 'BP프렌즈 메일 주소', 150, '', 'bp'], ['mail_chunil', '천일택배 메일 주소', 150, 'hong@chunil.co.kr', 'chunil'], ['chunil_title', '천일택배 직책', 60, '예: 부장 / 팀장', 'chunil']];
const DOMAIN = '@bpfriends.co.kr'; // BP프렌즈 메일은 도메인 고정, 앞부분만 적음 (12-26 사용자). 서버 MailProfile.php 와 같은 규칙
const full = v => v && !v.includes('@') ? v + DOMAIN : v;
export const bpMailField = (value, attr = '') => `<label class="field">BP프렌즈 메일 주소<span style="display:flex;align-items:center;gap:6px"><input class="inp" name="mail_bp" maxlength="150" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="hong" value="${esc((value || '').replace(DOMAIN, ''))}" style="flex:1;min-width:0"${attr}><span style="flex:none;font-weight:400">${DOMAIN}</span></span></label>`;
/** 서명에 들어가는 직원 정보 칸. 직원 등록은 메일 주소만, 메일 창은 모두 */
export const profileFields = (u, only) => FIELDS.filter(f => !only || only.includes(f[0])).map(([k, l, max, hint]) => k === 'mail_bp' ? bpMailField(u[k]) : `<label class="field">${l}<input class="inp" name="${k}" maxlength="${max}" autocomplete="off" placeholder="${hint}" value="${esc(u[k] || '')}"></label>`).join('');

const file = k => `assets/img/sign/${k}.png`;

/** 서명 칸. 메일 창에 넣고 bindSignature 로 연결. 비품 메일처럼 form 안에도 들어가므로 form 을 쓰지 않음 */
export const signatureField = `<div data-signature style="display:grid;gap:8px;min-width:0"><div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap"><b>서명</b><div class="seg" role="group" aria-label="서명">${[['chunil', '천일택배'], ['bp', 'BP프렌즈'], ['text', '직접 쓴 글'], ['none', '넣지 않음']].map(([k, l]) => `<button type="button" data-sign-kind="${k}" aria-pressed="false" disabled${k === 'text' ? ' hidden' : ''}>${l}</button>`).join('')}</div><button type="button" class="btn sm" data-sign-me disabled>내 서명 정보</button></div>
  <span class="sub" data-sign-note role="status">서명을 불러오는 중…</span>
  <div data-sign-view style="overflow-x:auto;border:1px solid var(--line);border-radius:9px;padding:16px;background:#fff" hidden></div>
  <div data-sign-text hidden><textarea class="inp" data-sign aria-label="직접 쓴 서명" rows="5" style="height:auto" maxlength="2000"></textarea><button type="button" class="btn sm" data-sign-save style="margin-top:6px">글 저장</button></div>
  <div data-sign-edit style="display:grid;gap:10px" hidden><div class="grid g2" data-sign-inputs></div><div><button type="button" class="btn sm primary" data-sign-put>내 서명 정보 저장</button></div></div></div>`;

/** 고른 서명을 보여 줌. 돌려준 함수는 본문을 받아 eml() 에 넘길 { text, sign } 을 줌(불러오기가 끝날 때까지 기다림) */
export function bindSignature(root) {
  const box = root.querySelector('[data-signature]'), $ = q => box.querySelector(q), kinds = [...box.querySelectorAll('[data-sign-kind]')];
  let kind = 'bp', me = null; // 늘 BP프렌즈가 골라진 채 열림 (12-26 사용자)
  const draw = () => {
    kinds.forEach(b => b.setAttribute('aria-pressed', b.dataset.signKind === kind));
    const logo = kind === 'chunil' || kind === 'bp', empty = logo ? FIELDS.filter(f => f[4] === kind && !me[f[0]]).map(f => f[1]) : [];
    $('[data-sign-view]').hidden = !logo;
    $('[data-sign-view]').innerHTML = logo ? signHtml(kind, me, file) : '';
    $('[data-sign-text]').hidden = kind !== 'text';
    $('[data-sign-note]').textContent = empty.length ? `비어 있어 서명에서 빠진 정보: ${empty.join(', ')}. [내 서명 정보]에서 적어 주세요.` : kind === 'text' ? '저장한 글은 다음 메일에서도 고를 수 있습니다.' : '';
  };
  const ready = api('/auth/signature').then(r => {
    me = r.me;
    $('[data-sign]').value = r.body;
    $('[data-sign-kind="text"]').hidden = !r.body; // 전에 글로 저장해 둔 직원에게만
    $('[data-sign-inputs]').innerHTML = profileFields(me);
    kinds.forEach(b => { b.disabled = false; });
    $('[data-sign-me]').disabled = false;
    draw();
  }).catch(() => { $('[data-sign-note]').textContent = '서명을 불러오지 못했습니다. 서명 없이 만들어지니 아웃룩에서 넣어 주세요.'; });
  kinds.forEach(b => { b.onclick = () => { kind = b.dataset.signKind; draw(); }; });
  $('[data-sign-me]').onclick = () => { $('[data-sign-edit]').hidden = !$('[data-sign-edit]').hidden; };
  $('[data-sign-put]').onclick = async e => {
    const b = e.currentTarget, body = Object.fromEntries(FIELDS.map(([k]) => [k, $(`[name="${k}"]`).value.trim()]));
    b.disabled = true;
    try {
      await api('/auth/signature', { method: 'PUT', body });
      Object.assign(me, body, { mail_bp: full(body.mail_bp).toLowerCase() });
      box.querySelectorAll('.err').forEach(x => x.remove());
      box.querySelectorAll('.has-err').forEach(x => x.classList.remove('has-err'));
      $('[data-sign-edit]').hidden = true;
      draw();
      toast('서명 정보를 저장했습니다.');
    } catch (x) { showErrors(box, x); }
    b.disabled = false;
  };
  $('[data-sign-inputs]').onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); $('[data-sign-put]').click(); } }; // 비품 메일 창이 만들어지지 않게
  $('[data-sign-save]').onclick = async e => {
    const b = e.currentTarget;
    b.disabled = true;
    try { await api('/auth/signature', { method: 'PUT', body: { body: $('[data-sign]').value } }); toast('서명을 저장했습니다.'); } catch (x) { fail(x); }
    b.disabled = false;
  };
  return async text => {
    await ready;
    if (!me || kind === 'none') return { text };
    if (kind === 'text') { const s = $('[data-sign]').value.trimEnd(); return { text: s.trim() ? `${text.trimEnd()}\n\n${s}` : text }; }
    const images = [], html = signHtml(kind, me, k => { images.push({ name: `${k}.png`, cid: `sign-${k}@bpfriends` }); return `cid:sign-${k}@bpfriends`; });
    for (const i of images) {
      const r = await fetch(`assets/img/sign/${i.name}`);
      if (!r.ok) throw new Error('서명의 로고를 불러오지 못했습니다. 잠시 뒤 다시 눌러 주세요.');
      i.blob = await r.blob();
    }
    return { text: `${text.trimEnd()}\n\n`, sign: { html, images } };
  };
}

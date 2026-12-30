// 앱 회원가입, 동의 문구, 비밀번호 바꾸기 (12-22 사용자: 아이디 = 휴대폰번호, 비밀번호 숫자 4자리부터, 매니저 이상은 8자 이상 섞어서)
import { api, bindPhone, formData, modal, showErrors, state, toast } from './core.js';
import { bpMailField } from './signature.js';
import { savedId, savedPassword, saveLogin } from './remember.js';

const STAFF = ['ceo', 'lead', 'senior', 'manager'];
/** 도급사·임시직: 처음에는 본인 출퇴근만 (서버 Auth::LIMITED) */
export const LIMITED = ['outsource', 'worker'];
export const RULE = role => STAFF.includes(role) ? '8자 이상, 영문·숫자·특수기호(!, @ 등)를 모두 섞어 주세요' : LIMITED.includes(role) ? '숫자 4자리 이상' : '8자 이상';

/** 동의 문구 초안 (12-22, 회사 확인 필요) */
const PRIVACY = `<ul class="terms"><li>모으는 것: 이름, 휴대폰번호, 출퇴근 기록</li><li>쓰는 곳: 본인 확인, 근태 관리, 급여 계산</li><li>보관: 퇴직한 뒤 3년까지</li><li>동의하지 않을 수 있습니다. 그러면 앱 대신 지금처럼 설문으로 출퇴근을 적습니다.</li></ul>`;
export const LOCATION = `<ul class="terms"><li>출근·퇴근 버튼을 누르는 순간에만 휴대폰 위치를 확인합니다. 그 밖의 시간에는 확인하지 않습니다.</li><li>쓰는 곳: 근무지에서 찍었는지 확인</li><li>남기는 것: 근무지 안인지 밖인지, 근무지까지의 거리, 휴대폰이 알려 준 오차. 지도 위치(좌표)는 따로 동의한 경우에만 저장합니다.</li><li>보관: 출퇴근 기록과 같이 퇴직한 뒤 3년까지. 다른 곳에 주지 않습니다.</li><li>동의하지 않거나 나중에 그만둘 수 있습니다. 그러면 설문으로 출퇴근을 적습니다.</li></ul>`;

export function signupForm(box, back, login) {
  box.innerHTML = `<h1>회원가입</h1>
    <p class="sub" style="margin:0">가입하면 바로 출퇴근을 찍을 수 있습니다. 이미 ERP 아이디가 있으면 가입하지 말고 그 아이디로 로그인하세요.</p>
    <label class="field">휴대폰번호 (아이디)<input class="inp" name="phone" autocomplete="username" maxlength="13" required></label>
    <label class="field">비밀번호 (숫자 4자리 이상)<input class="inp" name="password" type="password" inputmode="numeric" autocomplete="new-password" required></label>
    <label class="field">비밀번호 한 번 더<input class="inp" name="again" type="password" inputmode="numeric" autocomplete="new-password" required></label>
    <label class="field">이름<input class="inp" name="name" autocomplete="name" maxlength="50" placeholder="출퇴근 설문에 적던 이름과 같게" required></label>
    <div class="field agree"><label class="ck"><input type="checkbox" name="agree_privacy"> 개인정보 이용 동의 (필수)</label><details><summary>내용 보기</summary>${PRIVACY}</details></div>
    <div class="field agree"><label class="ck"><input type="checkbox" name="agree_location"> 위치정보 이용 동의 (필수)</label><details><summary>내용 보기</summary>${LOCATION}</details></div>
    <button class="btn primary lg">가입하고 시작하기</button><button type="button" class="btn lg" data-back>로그인으로 돌아가기</button>`;
  bindPhone(box.phone);
  box.phone.placeholder = '010-0000-0000';
  box.querySelector('[data-back]').onclick = () => back();
  box.phone.focus();
  box.onsubmit = async e => {
    e.preventDefault();
    const { again, ...body } = formData(box);
    if (again !== body.password) { showErrors(box, { fields: { again: '비밀번호가 서로 다릅니다.' }, message: '입력값을 확인하세요.' }); return; }
    const b = box.querySelector('.primary');
    b.disabled = true;
    try {
      await api('/signup', { method: 'POST', body });
      try { await login(body.phone, body.password); toast(`가입했습니다. ${body.name} 님, 반갑습니다.`); } catch { back(body.phone); toast('가입했습니다. 로그인해 주세요.'); }
    } catch (err) { showErrors(box, err); b.disabled = false; }
  };
}

const passwordFields = () => `<label class="field">지금 비밀번호<input class="inp" name="current" type="password" autocomplete="current-password" required></label>
  <label class="field">새 비밀번호<input class="inp" name="new" type="password" autocomplete="new-password" required></label><span class="sub">${RULE(state.user.role)}</span>
  <label class="field">새 비밀번호 한 번 더<input class="inp" name="again" type="password" autocomplete="new-password" required></label>`;
async function savePassword(f) {
  const { again, ...body } = formData(f);
  if (again !== body.new) { showErrors(f, { fields: { again: '비밀번호가 서로 다릅니다.' }, message: '입력값을 확인하세요.' }); return false; }
  try { await api('/auth/password', { method: 'POST', body }); if (savedId() && await savedPassword() === body.current) await saveLogin(savedId(), body.new); toast('비밀번호를 바꿨습니다.'); return true; } catch (err) { showErrors(f, err); return false; }
}

export function passwordModal() {
  const m = modal('비밀번호 바꾸기', `<form class="grid" data-f>${passwordFields()}<button hidden></button></form>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>바꾸기</button>' });
  const f = m.el.querySelector('[data-f]');
  const go = async () => { if (await savePassword(f)) m.close(); };
  f.onsubmit = e => { e.preventDefault(); go(); };
  m.el.querySelector('[data-ok]').onclick = go;
}

/** 매니저 이상인데 비밀번호가 규칙에 안 맞을 때 (매니저로 바뀐 직후 등). 회사 메일 주소도 함께 받음 (12-26 사용자): 바꾸기 전에는 이 화면과 출퇴근만 열림 */
export function mustChangeView(app, done, logout) {
  app.innerHTML = `<div class="login"><div class="login-in"><form><h1>비밀번호·메일 주소 정하기</h1>
    <p style="margin:0;line-height:1.6">${state.user.role_label} 계정은 거래처와 금액을 볼 수 있어 더 안전한 비밀번호가 필요합니다. 메일 주소는 거래처에 보내는 메일의 서명에 들어갑니다. 저장하면 바로 메뉴가 열립니다.</p>
    ${passwordFields()}${bpMailField(state.user.mail_bp, ' required')}<button class="btn primary lg">저장하고 시작하기</button>
    ${state.user.can_punch ? '<a class="btn lg" href="#/punch">출퇴근만 먼저 찍기</a>' : ''}<button type="button" class="btn link" data-out>로그아웃</button></form></div></div>`;
  const f = app.querySelector('form');
  f.current.focus();
  app.querySelector('[data-out]').onclick = logout;
  f.onsubmit = async e => { e.preventDefault(); if (await savePassword(f)) done(); };
}

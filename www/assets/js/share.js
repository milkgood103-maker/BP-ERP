// 카톡 공유하기(채팅방 선택) · 문자 보내기 · 복사
import { api, esc, fail, icon, lookups, modal, options, state, toast } from './core.js';
import { inAndroidApp } from './mobile.js';

const KAKAO_SDK = 'https://t1.kakaocdn.net/kakao_js_sdk/2.7.4/kakao.min.js';
const KAKAO_TEXT_MAX = 200; // 카카오 텍스트 템플릿 글자 수 제한
let kakaoReady = null;

function loadKakao() {
  const key = state.config.kakao_js_key;
  if (!key) return Promise.resolve(false);
  if (kakaoReady) return kakaoReady;
  kakaoReady = new Promise(resolve => {
    const s = document.createElement('script');
    s.src = KAKAO_SDK;
    s.crossOrigin = 'anonymous';
    s.onload = () => { try { if (!window.Kakao.isInitialized()) window.Kakao.init(key); resolve(true); } catch { resolve(false); } };
    s.onerror = () => resolve(false);
    document.head.appendChild(s);
  });
  return kakaoReady;
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove();
  }
}

/**
 * 카톡으로 보내기: 카카오 공유 창에서 채팅방(단톡방 포함)을 골라 전송
 *  1) 카카오 JavaScript 키가 있으면 카카오 공유하기 (PC·폰 모두)
 *  2) 없으면 휴대폰 공유 창(카카오톡 선택 → 채팅방 선택)
 *  3) 그것도 안 되면 복사 → 카톡 채팅방에 붙여넣기
 */
export async function shareKakao(text, url, button = '입력하기') {
  const webUrl = url || location.origin + location.pathname;
  // 안드로이드 앱: 앱이 이 주소를 받아 카카오톡 채팅방 고르는 창을 엶
  if (inAndroidApp) { location.href = `bperp://share?text=${encodeURIComponent(url ? `${text}\n${url}` : text)}`; return 'native'; }
  if (await loadKakao() && text.length <= KAKAO_TEXT_MAX) {
    window.Kakao.Share.sendDefault({
      objectType: 'text',
      text,
      link: { webUrl, mobileWebUrl: webUrl },
      buttonTitle: url ? button : '확인',
    });
    return 'kakao';
  }
  const full = url ? `${text}\n${url}` : text;
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ text: full }); return 'native'; } catch (e) { if (e.name === 'AbortError') return null; }
  }
  await copyText(full);
  toast(state.config.kakao_js_key ? '내용이 길어 복사했습니다. 카톡 채팅방에 붙여넣기 하세요.' : '복사했습니다. 카톡 채팅방에 붙여넣기 하세요.');
  return 'copy';
}

/** 문자: 서버 발송(업체 설정 시) / 아니면 휴대폰 문자앱 열기 */
async function sendSms(dispatchId, to, text, audience) {
  if (state.config.sms_enabled) {
    const r = await api(`/transport/dispatches/${dispatchId}/sms`, { method: 'POST', body: { to, text, audience } });
    toast('문자를 보냈습니다.');
    return r;
  }
  const first = String(to).split(',')[0].replace(/\D/g, '');
  const sep = /iPhone|iPad/.test(navigator.userAgent) ? '&' : '?';
  location.href = `sms:${first}${sep}body=${encodeURIComponent(text)}`;
}

const AUD = { customer: '고객사', carrier: '협력사', warehouse: '입출고 담당자' }; // 기사용 문구 탭은 뺌 (12-21 사용자 요청)

/** 배차 정보 보내기 모달 */
export async function openSendModal(dispatch, audience = 'customer', onStatus = null) {
  const m = modal('배차 정보 보내기', `
    <div class="seg" role="group" aria-label="받는 사람">${Object.entries(AUD).map(([k, v]) => `<button type="button" data-aud="${k}" aria-pressed="${k === audience}">${v}</button>`).join('')}</div>
    <label class="field" data-pick-carrier hidden>보낼 협력사 <span class="sub">배차에 협력사가 아직 없어 여기서 고르면 그 협력사용 입력 링크가 붙습니다</span><select class="inp" name="link_carrier"></select></label>
    <label class="field">보낼 내용 <textarea class="inp" name="text" rows="14"></textarea></label>
    <div class="grid g2 send-btns">
      <button type="button" class="btn kakao lg" data-kakao>${icon.chat}카톡으로 보내기 (채팅방 선택)</button>
      <button type="button" class="btn lg" data-copy>복사</button>
    </div>
    <div class="box"><div class="bh">${icon.sms}<span style="flex:1">문자 보내기</span><span class="sub">${state.config.sms_enabled ? '시스템에서 바로 발송' : '휴대폰 문자앱으로 열림'}</span></div>
      <div class="row"><input class="inp sm" name="to" placeholder="받는 번호 (여러 명은 쉼표로)" aria-label="받는 번호"><button type="button" class="btn sm primary" data-sms>보내기</button></div>
    </div>
    <p class="sub" style="margin:0">카톡 단톡방으로 자동 발송은 카카오 정책상 불가해, 공유 창에서 채팅방을 직접 고릅니다.</p>`, { wide: false });
  const ta = m.el.querySelector('[name=text]');
  const to = m.el.querySelector('[name=to]');
  let current = audience;
  const pickWrap = m.el.querySelector('[data-pick-carrier]');
  const pick = m.el.querySelector('[name=link_carrier]');
  pick.addEventListener('change', () => load('carrier'));
  async function load(aud) {
    current = aud;
    m.el.querySelectorAll('[data-aud]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.aud === aud)));
    try {
      const query = { audience: aud };
      if (aud === 'carrier' && pick.value) query.carrier_id = pick.value;
      const r = await api(`/transport/dispatches/${dispatch.id}/message`, { query });
      ta.value = r.text;
      to.value = r.phones.join(', ');
      // 협력사 미배정 배차: 협력사 탭에서 보낼 협력사를 고르게 함
      const needPick = aud === 'carrier' && !r.carrier_id;
      pickWrap.hidden = !needPick;
      if (needPick && !pick.options.length) {
        const L = await lookups().catch(() => ({ carriers: [] }));
        pick.innerHTML = options((L.carriers || []).filter(c => c.kind !== 'own'), '', { empty: '선택' });
      }
    } catch (e) { fail(e); }
  }
  m.el.addEventListener('click', async e => {
    const b = e.target.closest('button'); if (!b) return;
    try {
      if (b.dataset.aud) await load(b.dataset.aud);
      if (b.hasAttribute('data-copy')) { await copyText(ta.value); toast('복사했습니다.'); }
      if (b.hasAttribute('data-kakao')) {
        const how = await shareKakao(ta.value);
        if (how) api(`/transport/dispatches/${dispatch.id}/share-log`, { method: 'POST', body: { audience: current, text: ta.value } }).then(statusChanged).catch(() => {});
      }
      if (b.hasAttribute('data-sms')) {
        if (!to.value.trim()) { toast('받는 번호를 넣으세요.', true); return; }
        statusChanged(await sendSms(dispatch.id, to.value, ta.value, current));
      }
    } catch (err) { fail(err); }
  });
  // 협력사에 보내면 상차 대기, 고객사에 보내면 완료로 바뀜 (서버가 바꾸고 바뀐 상태 이름을 알려 줌)
  function statusChanged(r) { if (r?.status) { toast(`상태를 ${r.status}(으)로 바꿨습니다.`); onStatus?.(); } }
  load(audience);
}

/** 협력사 입력 링크 만들기·보내기 */
export async function openCarrierLinkModal(dispatch, carriers, onDone) {
  let active = null;
  try { active = (await api(`/transport/dispatches/${dispatch.id}/carrier-link`)).link; } catch (e) { fail(e); return; }
  const m = modal('협력사 입력 링크', `
    <div class="notice navy"><span>협력사가 링크를 열어 <b>기사명·연락처·차량번호·도착예정·운임</b>을 입력하면 이 배차에 바로 등록되고, 좌측 메뉴 <b>협력사 입력 도착</b>에 알림이 뜹니다. 확인 후 고객사 단톡방에 공유하세요.</span></div>
    <label class="field">링크 받을 수송사<select class="inp" name="carrier_id">${options(carriers.filter(c => c.kind !== 'own'), active?.carrier_id ?? dispatch.haul_carrier_id ?? dispatch.carrier_id, { empty: '선택' })}</select></label>
    <div data-out></div>`, { footer: '<button type="button" class="btn" data-close>닫기</button><button type="button" class="btn primary" data-make>링크 만들기</button>' });
  const out = m.el.querySelector('[data-out]');
  function render(l) {
    if (!l) { out.innerHTML = ''; return; }
    out.innerHTML = `<div class="box">
      <div class="bh"><span style="flex:1">${esc(l.carrier_name)} 입력 링크</span>${l.submitted_at ? '<span class="pill green">입력 완료</span>' : '<span class="pill orange">입력 대기</span>'}</div>
      <div class="row"><input class="inp sm" readonly value="${esc(l.url)}" aria-label="링크"></div>
      <div class="row sub">${l.expires_at ? `유효기간 ${esc(String(l.expires_at).slice(0, 16))}까지 · ` : ''}새로 만들면 이전 링크는 막힙니다.</div>
    </div>
    <pre class="msg">${esc(l.share_text)}</pre>
    <div class="grid g3">
      <button type="button" class="btn kakao" data-k>${icon.chat}카톡 보내기</button>
      <button type="button" class="btn" data-s>${icon.sms}문자</button>
      <button type="button" class="btn" data-c>${icon.link}복사</button>
    </div>`;
    out.querySelector('[data-k]').onclick = async () => { const how = await shareKakao(l.share_text, l.url); if (how) api(`/transport/dispatches/${dispatch.id}/share-log`, { method: 'POST', body: { audience: 'carrier', text: l.share_text + '\n' + l.url } }).catch(() => {}); };
    out.querySelector('[data-c]').onclick = async () => { await copyText(`${l.share_text}\n${l.url}`); toast('복사했습니다.'); };
    out.querySelector('[data-s]').onclick = async () => {
      const r = await api(`/transport/dispatches/${dispatch.id}/message`, { query: { audience: 'carrier' } }).catch(() => ({ phones: [] }));
      const phone = prompt('협력사 받는 번호', r.phones[0] || '');
      if (phone) sendSms(dispatch.id, phone, `${l.share_text}\n${l.url}`, 'carrier').catch(fail);
    };
  }
  render(active);
  m.el.querySelector('[data-make]').onclick = async () => {
    const cid = m.el.querySelector('[name=carrier_id]').value;
    if (!cid) { toast('수송사를 선택하세요.', true); return; }
    if (active && !confirm('새 링크를 만들면 이전 링크는 더 이상 쓸 수 없습니다. 계속할까요?')) return;
    try {
      active = await api(`/transport/dispatches/${dispatch.id}/carrier-link`, { method: 'POST', body: { carrier_id: cid } });
      render(active);
      onDone?.();
    } catch (e) { fail(e); }
  };
}

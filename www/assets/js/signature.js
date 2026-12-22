// 메일 서명 (12-22 사용자): 메일 파일(.eml)로 연 새 메일에는 아웃룩 서명이 자동으로 들어가지 않아 ERP 가 본문 아래에 넣음. 직원마다 자기 것 하나
import { api, esc, fail, toast } from './core.js';

/** 서명 칸. 메일 창에 넣고 bindSignature 로 연결 */
export const signatureField = `<div><label class="field">서명 (본문 아래에 들어갑니다)<textarea class="inp" data-sign rows="5" style="height:auto" maxlength="2000" disabled></textarea></label>
  <div style="display:flex;gap:10px;align-items:center;margin-top:6px"><button type="button" class="btn sm" data-sign-save disabled>서명 저장</button><span class="sub" data-sign-note>불러오는 중…</span></div></div>`;

/** 저장한 서명을 채움. 돌려준 함수는 본문에 서명을 붙인 글을 줌(불러오기가 끝날 때까지 기다림) */
export function bindSignature(root) {
  const box = root.querySelector('[data-sign]'), save = root.querySelector('[data-sign-save]'), note = root.querySelector('[data-sign-note]');
  const saved = '저장한 서명은 다음 메일에도 자동으로 들어갑니다.';
  const ready = api('/auth/signature').then(r => {
    box.value = r.body;
    note.textContent = r.saved ? saved : '처음 값입니다. 고쳐서 저장하면 다음 메일에도 그대로 들어갑니다.';
  }).catch(() => { note.textContent = '저장한 서명을 불러오지 못했습니다. 직접 적어 주세요.'; }).finally(() => { box.disabled = save.disabled = false; });
  save.onclick = async () => {
    save.disabled = true;
    try { await api('/auth/signature', { method: 'PUT', body: { body: box.value } }); note.textContent = saved; toast('서명을 저장했습니다.'); }
    catch (e) { fail(e); }
    save.disabled = false;
  };
  return async text => { await ready; const s = box.value.trimEnd(); return s.trim() ? `${text.trimEnd()}\n\n${s}` : text; };
}

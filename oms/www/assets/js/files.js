// 사진·파일 목록 (입고 사진, 품목 매뉴얼). 로그인해야 열리므로 주소 대신 내용을 받아서 보여 줌
import { api, ask, esc, fail, run, toast, upload } from './core.js';

const open = async f => URL.createObjectURL(await (await api('/uploads/' + f.id, { raw: true })).blob());

export function filesBox(el, owner, id, { edit, rows = null, onChange } = {}) {
  const draw = list => {
    el.innerHTML = `${edit ? '<label class="btn sm" style="margin-bottom:12px">사진·파일 올리기<input type="file" multiple hidden accept="image/*,video/mp4,.mov,.pdf,.xlsx,.pptx"></label>' : ''}
      <div class="files">${list.map(f => `<div><button type="button" class="link" style="width:100%" data-open="${f.id}">${f.mime.startsWith('image/') && !/hei[cf]/.test(f.mime) ? `<img alt="" data-img="${f.id}">` : ''}<span title="${esc(f.original_name)}">${esc(f.original_name)}</span></button>${edit ? `<button type="button" class="btn sm warn" data-del="${f.id}">삭제</button>` : ''}</div>`).join('') || '<p class="sub">올린 파일이 없습니다.</p>'}</div>`;
    el.querySelectorAll('[data-img]').forEach(async i => { i.src = await open({ id: i.dataset.img }).catch(() => ''); });
    el.querySelectorAll('[data-open]').forEach(b => { b.onclick = async () => { const w = window.open('', '_blank'); try { w.location = await open({ id: b.dataset.open }); } catch (e) { w?.close(); fail(e); } }; });
    el.querySelectorAll('[data-del]').forEach(b => { b.onclick = async () => { if (await ask('파일 삭제', '이 파일을 지웁니다. 되돌릴 수 없습니다.', '삭제', true)) run(b, async () => { await api('/uploads/' + b.dataset.del, { method: 'DELETE' }); await load(); onChange?.(); }); }; });
    el.querySelector('input[type=file]')?.addEventListener('change', async e => {
      const files = [...e.target.files];
      if (!files.length) return;
      toast('올리는 중입니다.');
      try { draw((await upload(owner, id, files)).rows); toast(`${files.length}개를 올렸습니다.`); onChange?.(); } catch (x) { toast(Object.values(x.fields || {})[0] || x.message, true); }
    });
  };
  const load = async () => draw((await api('/uploads', { query: { owner, owner_id: id } })).rows);
  rows ? draw(rows) : load().catch(fail);
}

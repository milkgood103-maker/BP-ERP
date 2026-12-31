// 정산관리 > 정산서 원본 (12-31 사용자): 올린 정산서 원본 파일 목록. 골라서 또는 한꺼번에 내려받기(PC 백업), 고른 것만 삭제. 저절로 지우지 않음
import { api, esc, fail, icon, toast, won } from '../core.js';
import { download } from '../xlsx.js';

const size = n => n < 1048576 ? `${Math.max(1, Math.round(n / 1024)).toLocaleString('ko-KR')} KB` : `${(n / 1048576).toFixed(1)} MB`;
const ymText = v => `${v.slice(0, 4)}년 ${Number(v.slice(5))}월`;
const PER_ZIP = 100 * 1048576; // 한 묶음에 담는 크기. 넘으면 압축 파일을 나눔

export async function render(page, actions, rest) {
  let r = await api('/settlement-originals'), ym = '', q = '', fresh = false, busy = '';
  const only = Number(rest?.[0]) || 0, picked = new Set(r.items.some(x => x.id === only) ? [only] : []);
  const total = list => list.reduce((a, x) => a + x.size, 0);
  const seen = () => { const w = q.toLowerCase().split(/\s+/).filter(Boolean); return r.items.filter(x => (!ym || x.ym === ym || x.links.some(l => l.ym === ym)) && (!fresh || !x.downloaded_at) && w.every(k => `${x.name} ${x.label} ${x.links.map(l => l.text).join(' ')}`.toLowerCase().includes(k))); };
  const chosen = () => r.items.filter(x => picked.has(x.id));

  async function get(list) {
    const packs = [[]];
    for (const x of list) { const p = packs.at(-1); if (p.length && (p.length >= 500 || total(p) + x.size > PER_ZIP)) packs.push([x]); else p.push(x); }
    try {
      for (const [i, p] of packs.entries()) {
        busy = packs.length > 1 ? `내려받는 중 ${i + 1}/${packs.length}` : '내려받는 중'; draw();
        const blob = await (await api('/settlement-originals/download', { method: 'POST', body: { ids: p.map(x => x.id) }, raw: true })).blob();
        const day = new Date().toLocaleDateString('sv');
        download(blob, p.length === 1 ? p[0].name : `정산서원본_${day}_${p.length}개${packs.length > 1 ? `_${i + 1}` : ''}.zip`);
      }
      toast(`원본 ${won(list.length)}개를 내려받았습니다.`);
      picked.clear();
    } catch (e) { fail(e); }
    busy = '';
    await load();
  }
  async function remove(list) {
    const never = list.filter(x => !x.downloaded_at).length, names = list.slice(0, 5).map(x => `· ${x.name}`).join('\n') + (list.length > 5 ? `\n외 ${list.length - 5}개` : '');
    if (!confirm(`원본 ${won(list.length)}개를 삭제할까요? 되돌릴 수 없습니다.\n${names}${never ? `\n\n이 가운데 ${won(never)}개는 PC로 내려받은 적이 없습니다.` : ''}\n\n정산 내용은 그대로 남습니다.`)) return;
    busy = '삭제하는 중'; draw();
    try { const x = await api('/settlement-originals/delete', { method: 'POST', body: { ids: list.map(i => i.id) } }); picked.clear(); toast(`원본 ${won(x.count)}개를 삭제했습니다.`); } catch (e) { fail(e); }
    busy = '';
    await load();
  }
  async function load() {
    try { r = await api('/settlement-originals'); } catch (e) { fail(e); }
    for (const id of picked) if (!r.items.some(x => x.id === id)) picked.delete(id);
    draw();
  }
  function bar() {
    const list = chosen();
    actions.innerHTML = `<button type="button" class="btn warn" data-rm${busy || !list.length ? ' disabled' : ''}>선택 삭제${list.length ? ` (${won(list.length)})` : ''}</button>
      <button type="button" class="btn" data-some${busy || !list.length ? ' disabled' : ''}>${icon.down}선택 내려받기${list.length ? ` (${won(list.length)}개 ${size(total(list))})` : ''}</button>
      <button type="button" class="btn primary" data-whole${busy || !r.items.length ? ' disabled' : ''}>${icon.down}${busy || '전체 내려받기'}</button>`;
    actions.querySelector('[data-rm]').onclick = () => remove(chosen());
    actions.querySelector('[data-some]').onclick = () => get(chosen());
    actions.querySelector('[data-whole]').onclick = () => get(r.items);
  }
  function draw() {
    bar();
    const months = [...new Set(r.items.flatMap(x => [x.ym, ...x.links.map(l => l.ym)]))].sort().reverse(), never = r.items.filter(x => !x.downloaded_at);
    if (ym && !months.includes(ym)) ym = '';
    page.innerHTML = `<section class="kpis" aria-label="보관한 원본">
        <div class="kpi"><span class="l">보관한 원본</span><span class="v">${won(r.items.length)}<small> 개</small></span><span class="sub">저절로 지우지 않습니다</span></div>
        <div class="kpi"><span class="l">쓰는 공간</span><span class="v">${size(total(r.items))}</span><span class="sub">서버에 암호화해 보관</span></div>
        <div class="kpi${never.length ? ' warn' : ''}"><span class="l">PC에 받지 않은 원본</span><span class="v">${won(never.length)}<small> 개</small></span><span class="sub">${never.length ? `${size(total(never))}` : '모두 한 번 이상 내려받았습니다'}</span></div>
      </section>
      <div class="notice navy">받는 분 이름, 전화번호, 주소가 그대로 들어 있는 파일입니다. 내려받은 파일은 암호가 풀린 원본이니 다른 사람에게 보내지 말고, 다 쓴 뒤에는 지워 주세요.</div>
      <section class="card"><div class="card-h" style="flex-wrap:wrap"><select class="inp" data-ym aria-label="정산월" style="width:auto"><option value="">모든 정산월</option>${months.map(m => `<option value="${m}"${m === ym ? ' selected' : ''}>${ymText(m)}</option>`).join('')}</select>
        <input class="inp" type="search" data-q value="${esc(q)}" placeholder="파일 이름, 고객사, 협력사" aria-label="원본 찾기" style="width:240px">
        <label class="sub" style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-fresh${fresh ? ' checked' : ''}>PC에 받지 않은 것만</label></div><div data-list></div></section>
      ${r.log.length ? `<details class="card"><summary class="card-h" style="cursor:pointer"><h2>내려받기·삭제 이력</h2><span class="sub">최근 ${r.log.length}번</span></summary><div class="scroll-x"><table class="t"><thead><tr><th>때</th><th>직원</th><th>한 일</th><th>파일</th></tr></thead><tbody>${r.log.map(l => `<tr><td>${esc(l.at.slice(0, 16))}</td><td>${esc(l.by || '')}</td><td>${l.action === 'delete' ? '<span class="pill orange">삭제</span>' : '<span class="pill navy">내려받기</span>'} ${won(l.count)}개</td><td class="wrap">${esc((l.files || []).slice(0, 5).join(', '))}${l.count > 5 ? ` 외 ${won(l.count - 5)}개` : ''}</td></tr>`).join('')}</tbody></table></div></details>` : ''}`;
    page.querySelector('[data-ym]').onchange = e => { ym = e.target.value; table(); };
    page.querySelector('[data-q]').oninput = e => { q = e.target.value; table(); };
    page.querySelector('[data-fresh]').onchange = e => { fresh = e.target.checked; table(); };
    table();
  }
  function table() {
    const list = seen(), box = page.querySelector('[data-list]');
    box.innerHTML = !list.length ? `<div class="empty">${r.items.length ? '찾는 원본이 없습니다.' : '아직 보관한 원본이 없습니다. 정산 검증이나 청구데이터에서 정산서를 올리면 원본도 함께 보관합니다. 전에 올린 정산은 그 정산을 열어 [원본 넣기]로 넣을 수 있습니다.'}</div>`
      : `<div class="scroll-x"><table class="t"><thead><tr><th style="width:36px"><input type="checkbox" data-all aria-label="보이는 원본 모두 고르기"></th><th>정산월</th><th>파일 이름</th><th>쓰인 정산</th><th class="r">크기</th><th>올린 직원</th><th>PC에 받은 날</th></tr></thead><tbody>
      ${list.map(x => `<tr${x.id === only ? ' style="background:var(--navy-ll)"' : ''}><td><input type="checkbox" data-pick="${x.id}" aria-label="${esc(x.name)} 고르기"${picked.has(x.id) ? ' checked' : ''}></td><td>${ymText(x.ym)}</td><td class="wrap" style="min-width:180px"><button type="button" class="ct-link" data-one="${x.id}" title="내려받기">${esc(x.name)}</button></td>
        <td class="wrap" style="min-width:180px">${x.links.length ? x.links.map(l => `<div><a class="ct-link" href="#/${l.to}">${esc(l.text)}</a>${l.ym === x.ym ? '' : ` <span class="sub">${ymText(l.ym)}</span>`}</div>`).join('') : `${esc(x.label)} <span class="sub">(지운 정산)</span>`}</td>
        <td class="r">${size(x.size)}</td><td><span class="stack"><span>${esc(x.by || '')}</span><span class="sub">${esc(x.at.slice(0, 10))}</span></span></td><td>${x.downloaded_at ? esc(x.downloaded_at.slice(0, 10)) : '<span class="pill orange">아직</span>'}</td></tr>`).join('')}</tbody></table></div>`;
    const all = box.querySelector('[data-all]');
    const sync = () => { if (!all) return; const n = list.filter(x => picked.has(x.id)).length; all.checked = n === list.length; all.indeterminate = n > 0 && n < list.length; bar(); };
    if (all) all.onchange = () => { list.forEach(x => picked[all.checked ? 'add' : 'delete'](x.id)); box.querySelectorAll('[data-pick]').forEach(c => { c.checked = all.checked; }); sync(); };
    box.querySelectorAll('[data-pick]').forEach(c => { c.onchange = () => { picked[c.checked ? 'add' : 'delete'](Number(c.dataset.pick)); sync(); }; });
    box.querySelectorAll('[data-one]').forEach(b => { b.onclick = () => { if (!busy) get(r.items.filter(x => x.id === Number(b.dataset.one))); }; });
    sync();
  }
  draw();
}

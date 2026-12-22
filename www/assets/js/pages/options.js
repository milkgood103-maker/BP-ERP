// 배차 기준정보: 배차 등록에서 고르는 목록과 차량별 적재 참고값 관리
import { api, can, esc, fail, formData, icon, lookups, modal, showErrors, toast } from '../core.js';

const KINDS = [
  { kind: 'purpose', title: '배차 목적', hint: '예: 고객사 요청', note: '배차 등록에서 고릅니다. 이름을 바꿔도 이미 등록한 배차는 그때 이름 그대로 남습니다.' },
  { kind: 'ton', title: '톤수', hint: '예: 5톤', note: '차량 길이와 파렛트 유형별 적재 개수를 적어 두면 배차 화면에 참고로 나옵니다. 이름을 바꾸면 단가표와 등록 차량의 톤수도 같이 바뀝니다.' },
  { kind: 'pallet', title: '파렛트 유형', hint: '예: N11', note: '한국파렛트풀 규격입니다. 쓰지 않는 유형은 사용을 꺼 두면 배차와 톤수 입력 칸에서 빠집니다.' },
  { kind: 'handling', title: '수작업 여부', hint: '예: 상차만 수작업', note: '배차에서 고릅니다.' },
  { kind: 'via', title: '기본 경유비', fixed: true, hint: '', note: '경유 1곳당 금액. 경유지와 바로 앞 지점(상차지·앞 경유지)의 시도로 나눕니다. 둘 다 수도권(서울·경기·인천)이면 수도권, 아니면 지방. 같은 시도면 동일권역, 다르면 타권역. 이 금액은 협력사 지급(1차 협력사는 그대로 넘김)이고, 고객사 청구는 "고객사 청구 추가금액"을 더한 값으로 들어갑니다. 배차에서 고칠 수 있습니다.' },
  { kind: 'extra', title: '추가비 항목', hint: '예: 대기비', note: '배차의 [추가비]에서 고릅니다. 경유비는 경유지마다 자동으로 한 줄씩 생깁니다.' },
];
const size = p => p.length_mm && p.width_mm ? `${p.length_mm}×${p.width_mm}` : '';

export async function render(page) {
  const editable = can('master.edit');
  let items = [], loads = [];
  const pallets = () => items.filter(x => x.kind === 'pallet' && x.active == 1);
  const qty = (ton, pallet) => loads.find(l => String(l.ton_id) === String(ton.id) && String(l.pallet_id) === String(pallet.id))?.qty;

  // 종류마다 다른 칸: [제목, 내용, 오른쪽 정렬]
  function columns(kind) {
    if (kind === 'ton') return [['차량 길이', x => x.length_m ? `${Number(x.length_m)} m` : '—', true], ...pallets().map(p => [p.name, x => qty(x, p) ?? '—', true])];
    if (kind === 'pallet') return [['규격 (mm)', x => size(x) || '—', true]];
    if (kind === 'via') return [['경유 1곳당', x => `${Number(x.via_fee || 0).toLocaleString('ko-KR')}원`, true]];
    return [];
  }
  async function load() {
    ({ items, loads } = await api('/transport/options'));
    page.innerHTML = `<div style="display:grid;gap:16px">${KINDS.map(({ kind, title, note }) => {
      const list = items.filter(x => x.kind === kind), cols = columns(kind);
      return `<section class="card"><div class="card-h"><div style="flex:1"><h2>${title}</h2><span class="sub">${note}</span></div>${editable && kind !== 'via' ? `<button type="button" class="btn sm" data-new="${kind}">${icon.plus}추가</button>` : ''}</div>
        ${list.length ? `<div class="scroll-x"><table class="t"><thead><tr><th>이름</th>${cols.map(([h, , r]) => `<th class="${r ? 'r' : ''}">${esc(h)}</th>`).join('')}<th class="r">순서</th><th>상태</th></tr></thead><tbody>
        ${list.map(x => `<tr class="${editable ? 'click' : ''}" data-o="${x.id}"><td><b style="${x.active == 1 ? '' : 'color:var(--muted)'}">${esc(x.name)}</b></td>${cols.map(([, f, r]) => `<td class="${r ? 'r' : ''}">${esc(f(x))}</td>`).join('')}<td class="r">${esc(x.sort)}</td><td>${x.active == 1 ? '<span class="pill green">사용</span>' : '<span class="pill">중지</span>'}</td></tr>`).join('')}
        </tbody></table></div>` : '<div class="empty">등록된 항목이 없습니다.</div>'}</section>`;
    }).join('')}</div>`;
    if (!editable) return;
    page.querySelectorAll('[data-new]').forEach(b => { b.onclick = () => edit({ kind: b.dataset.new }); });
    page.querySelectorAll('[data-o]').forEach(tr => { tr.onclick = () => edit(items.find(x => String(x.id) === tr.dataset.o)); });
  }
  function extra(x) {
    if (x.kind === 'ton') {
      return `<label class="field">차량 길이 (m)<input class="inp num" name="length_m" inputmode="decimal" value="${x.length_m ? Number(x.length_m) : ''}" placeholder="적재함 길이"></label>
        <div style="grid-column:1/-1;display:flex;flex-direction:column;gap:8px"><b style="font-size:13px">파렛트 유형별 적재 개수</b>
          ${pallets().length ? `<div class="grid g3">${pallets().map(p => `<label class="field">${esc(p.name)}${size(p) ? ` <span class="sub">${size(p)}</span>` : ''}<input class="inp num" name="load_${p.id}" data-load="${p.id}" inputmode="numeric" value="${esc(qty(x, p) ?? '')}" placeholder="개수"></label>`).join('')}</div>` : '<span class="sub">사용 중인 파렛트 유형이 없습니다.</span>'}
          <span class="sub">모르는 칸은 비워 두세요.</span></div>`;
    }
    if (x.kind === 'via') {
      return `<label class="field">경유 1곳당 금액 (원)<input class="inp num" name="via_fee" inputmode="numeric" value="${x.via_fee ? Number(x.via_fee) : ''}"></label>`;
    }
    if (x.kind === 'pallet') {
      return `<label class="field">가로 (mm)<input class="inp num" name="length_mm" inputmode="numeric" value="${esc(x.length_mm ?? '')}"></label>
        <label class="field">세로 (mm)<input class="inp num" name="width_mm" inputmode="numeric" value="${esc(x.width_mm ?? '')}"></label>`;
    }
    return '';
  }
  function edit(x) {
    const { title, hint } = KINDS.find(k => k.kind === x.kind);
    const next = Math.max(0, ...items.filter(i => i.kind === x.kind).map(i => Number(i.sort))) + 10;
    const m = modal(`${title} ${x.id ? '수정' : '추가'}`, `<form class="grid g2" data-f>
      <label class="field">이름<input class="inp" name="name" maxlength="30" value="${esc(x.name || '')}" placeholder="${hint}"${x.kind === 'via' ? ' readonly' : ''}></label>
      <label class="field">순서<input class="inp" type="number" min="0" max="9999" name="sort" value="${esc(x.sort ?? next)}"><span class="sub">작은 숫자가 먼저 나옵니다</span></label>
      ${extra(x)}
      <label style="display:flex;gap:8px;align-items:center;font-size:13px"><input type="checkbox" name="active" ${x.id && x.active != 1 ? '' : 'checked'}>사용</label>
    </form>`, { footer: '<button type="button" class="btn" data-close>취소</button><button type="button" class="btn primary" data-ok>저장</button>' });
    const f = m.el.querySelector('[data-f]'), ok = m.el.querySelector('[data-ok]');
    f.elements.name.focus();
    f.onsubmit = e => { e.preventDefault(); if (!ok.disabled) ok.click(); };
    ok.onclick = async () => {
      ok.disabled = true;
      try {
        const body = { ...formData(f), kind: x.kind };
        if (x.kind === 'ton') {
          body.loads = {};
          f.querySelectorAll('[data-load]').forEach(i => { body.loads[i.dataset.load] = i.value.trim(); delete body[i.name]; });
        }
        await api(x.id ? `/transport/options/${x.id}` : '/transport/options', { method: x.id ? 'PUT' : 'POST', body });
        m.close(); toast('저장했습니다.'); await lookups(true); await load();
      } catch (e) { showErrors(f, e); ok.disabled = false; }
    };
  }
  await load().catch(fail);
}

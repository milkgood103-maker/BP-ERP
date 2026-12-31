import { esc, toast } from './core.js';

/** 복사해 둔 캡처를 바로 읽음([캡처 붙여 넣기] 단추). 크롬은 처음 한 번 허용할지 물음 */
export async function readCapture() {
  let items;
  try { items = await navigator.clipboard.read(); } catch { toast('브라우저가 막아 바로 읽지 못했습니다. 이 창에서 Ctrl+V를 눌러 주세요.', true); return []; }
  const got = [];
  for (const it of items) {
    const type = it.types.find(t => t.startsWith('image/'));
    if (type) got.push(new File([await it.getType(type)], '캡처.png', { type }));
  }
  if (!got.length) toast('복사된 캡처가 없습니다. 윈도우 키 + Shift + S로 캡처한 뒤 다시 눌러 주세요.', true);
  return got;
}

/**
 * 탐색기에서 파일을 끌어다 화면에 놓으면 그 화면의 파일 칸에 넣음 (12-24 사용자).
 * 고른 것과 똑같이 change 로 이어지므로 화면마다 따로 만들 것이 없음. 파일 칸이 하나일 때만 받고, 창이 떠 있으면 맨 위 창의 칸.
 * 배차 사진처럼 자기 자리에서 직접 받는 곳은 그대로 둠. 받을 칸이 없는 화면에 놓아도 브라우저가 파일을 열며 화면을 떠나지 않게 막음
 */
export function initDropFile() {
  const hasFile = e => [...(e.dataTransfer?.types || [])].includes('Files');
  const target = () => {
    const top = [...document.querySelectorAll('.modal-bg')].pop();
    const list = [...(top || document).querySelectorAll('input[type=file]:not(:disabled)')];
    return list.length === 1 ? list[0] : null;
  };
  let cover = null;
  const hide = () => { cover?.remove(); cover = null; };
  const show = input => {
    if (cover) return;
    cover = document.createElement('div');
    cover.className = 'drop-cover';
    cover.innerHTML = `<b>여기에 파일을 놓으세요</b>${input.accept ? `<span>${esc(kinds(input))}</span>` : ''}`;
    document.body.append(cover);
  };
  const exts = input => input.accept.split(',').map(x => x.trim().toLowerCase()).filter(x => x.startsWith('.'));
  const kinds = input => exts(input).join(', ');

  document.addEventListener('dragover', e => {
    if (!hasFile(e)) return;
    if (e.defaultPrevented) { hide(); return; }
    e.preventDefault();
    const input = target();
    e.dataTransfer.dropEffect = input ? 'copy' : 'none';
    if (input) show(input); else hide();
  });
  document.addEventListener('dragleave', e => { if (!e.relatedTarget) hide(); });
  document.addEventListener('drop', e => {
    hide();
    if (!hasFile(e) || e.defaultPrevented) return;
    e.preventDefault();
    const input = target(), files = [...e.dataTransfer.files];
    if (!input || !files.length) return;
    if (files.length > 1 && !input.multiple) { toast('파일은 하나씩 놓아 주세요.', true); return; }
    const ok = exts(input);
    if (ok.length && files.some(f => !ok.some(x => f.name.toLowerCase().endsWith(x)))) { toast(`${ok.join(', ')} 파일만 올릴 수 있습니다.${ok.includes('.xlsx') ? ' 예전 엑셀(.xls)은 .xlsx로 저장한 뒤 놓아 주세요.' : ''}`, true); return; }
    const data = new DataTransfer();
    files.forEach(f => data.items.add(f));
    input.files = data.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

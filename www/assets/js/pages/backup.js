// 백업 (대표만): 하루 한 번 저절로 만든 DB 백업 목록, 지금 백업, 내려받기
import { api, esc, fail, icon, toast } from '../core.js';

const size = n => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024)).toLocaleString('ko-KR')} KB`;

export async function render(page, actions) {
  actions.innerHTML = `<button type="button" class="btn primary" data-now>지금 백업</button>`;
  const now = actions.querySelector('[data-now]');
  now.onclick = async () => {
    now.disabled = true; now.textContent = '만드는 중';
    try { await api('/backups', { method: 'POST' }); toast('백업했습니다.'); await load(); } catch (e) { fail(e); }
    now.disabled = false; now.textContent = '지금 백업';
  };
  async function load() {
    const r = await api('/backups');
    page.innerHTML = `
    ${r.error ? `<div class="notice orange">${esc(String(r.error_at).slice(0, 16))} 백업에 실패했습니다: ${esc(r.error)}</div>` : ''}
    ${r.pc_due && r.items.length ? `<div class="notice navy">${r.downloaded ? `마지막으로 내려받은 날은 ${esc(r.downloaded.slice(0, 10))}입니다.` : '아직 내려받은 백업이 없습니다.'} 백업은 ERP와 같은 서버에 있으므로 일주일에 한 번 [내려받기]로 회사 PC에도 두세요.</div>` : ''}
    ${r.originals?.count ? `<div class="notice navy">올린 정산서의 원본 파일은 이 백업에 들어 있지 않습니다. 보관한 원본 ${r.originals.count.toLocaleString('ko-KR')}개(${size(r.originals.size)})${r.originals.fresh ? ` 가운데 ${r.originals.fresh.toLocaleString('ko-KR')}개를 아직 PC에 받지 않았습니다` : '는 모두 한 번 이상 PC에 받았습니다'}. <a class="ct-link" href="#/settlement-originals">정산서 원본에서 내려받기</a></div>` : ''}
    <section class="card">
      <div class="card-h"><h2>백업 목록</h2><span class="sub">직원이 ERP를 쓰는 날 하루 한 번 저절로 만들고 최근 ${r.keep}개를 둡니다</span></div>
      ${r.items.length ? `<div class="scroll-x"><table class="t"><thead><tr><th>만든 때</th><th class="r">크기</th><th></th></tr></thead><tbody>
      ${r.items.map(f => `<tr><td><b>${esc(f.at.slice(0, 16))}</b></td><td class="r">${size(f.size)}</td><td class="r"><button type="button" class="btn sm" data-get="${esc(f.name)}">${icon.down}내려받기</button></td></tr>`).join('')}
      </tbody></table></div>` : '<div class="empty">아직 백업이 없습니다. [지금 백업]을 눌러 첫 백업을 만드세요.</div>'}
    </section>
    <section class="card" style="padding:16px"><p class="sub" style="margin:0;line-height:1.7">배차·정산·근태·급여 등 ERP에 적은 내용이 모두 들어 있으니 다른 사람에게 보내지 마세요. 배차 사진·인수증과 정산서 원본 파일은 들어 있지 않습니다. 주민번호와 계좌번호는 암호로 들어 있어, 서버의 암호 키 파일(private_key.php)이 따로 있어야 읽을 수 있습니다. 되돌리기는 지금 내용을 덮어쓰므로 화면에는 단추를 두지 않았습니다.</p></section>`;
    page.querySelectorAll('[data-get]').forEach(b => b.onclick = async () => {
      b.disabled = true;
      try {
        const blob = await (await api('/backups/file', { query: { name: b.dataset.get }, raw: true })).blob();
        const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `BP_ERP_백업_${b.dataset.get.slice(4, 17)}.sql.gz` });
        a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60e3);
        await load();
      } catch (e) { fail(e); b.disabled = false; }
    });
  }
  await load();
}

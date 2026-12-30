// 전자계약 HTML → A4 PDF. ERP 화면과 상대방 휴대폰 화면(p/contract.html)이 함께 씀.
// 12쪽을 그림 하나로 만들면 아이폰에서 빈 화면이 되므로 한 쪽씩 그려 붙임
const W = 794, H = 1123, PAD = 58; // A4, 96dpi

/** 계약서 HTML 을 A4 크기 쪽들로 나눔 */
function paginate(root) {
  const src = root.querySelector('.cd'), pages = [];
  let page;
  const open = () => { page = document.createElement('div'); page.className = 'cd'; page.style.cssText = `width:${W}px;height:${H}px;padding:${PAD}px;box-sizing:border-box;overflow:hidden`; root.appendChild(page); pages.push(page); };
  const over = el => el.offsetTop + el.offsetHeight > page.offsetTop + H - PAD;
  open();
  for (const el of [...src.children]) {
    if (el.classList.contains('cd-new')) { if (page.children.length) open(); el.classList.remove('cd-new'); if (!el.textContent) continue; }
    if (el.className === 'cd-gap' && !page.children.length) continue;
    page.appendChild(el);
    if (!over(el) || page.children.length === 1) continue;
    const before = el.previousElementSibling; // 조 제목만 쪽 끝에 남지 않게
    open();
    if (before?.tagName === 'H2') page.appendChild(before);
    if (el.className === 'cd-gap') el.remove(); else page.appendChild(el);
  }
  src.remove();
  return pages.filter(p => p.children.length);
}

/** @param {string} html 서버가 준 계약서 @param {Function} html2pdf @param {(n:number, all:number)=>void} [step] */
export async function contractPdf(html, html2pdf, step) {
  const root = document.createElement('div');
  root.style.cssText = `position:absolute;left:-10000px;top:0;width:${W}px;background:#fff`;
  root.innerHTML = html;
  document.body.appendChild(root);
  try {
    await document.fonts?.ready;
    await Promise.all([...root.querySelectorAll('img')].map(i => i.decode().catch(() => {})));
    const pages = paginate(root);
    let pdf;
    for (const [i, p] of pages.entries()) {
      step?.(i + 1, pages.length);
      const job = html2pdf().set({ margin: 0, image: { type: 'jpeg', quality: 0.92 }, html2canvas: { scale: 2, backgroundColor: '#ffffff', logging: false }, jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' } }).from(p);
      if (!pdf) pdf = await job.toPdf().get('pdf').then(x => x);
      else { const c = await job.toCanvas().get('canvas'); pdf.addPage(); pdf.addImage(c.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, 210, 297); }
      while (i === 0 && pdf.internal.getNumberOfPages() > 1) pdf.deletePage(2);
    }
    return pdf.output('blob');
  } finally { root.remove(); }
}

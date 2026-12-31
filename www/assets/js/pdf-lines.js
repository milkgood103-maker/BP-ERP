// PDF 의 글자를 줄마다 읽음 (pdf.js 4.10.38, assets/vendor/pdfjs). 한글 글꼴이 파일에 없는 PDF 도 cmaps 로 읽음. 필요할 때만 받아 옴
import { toLines } from './fixed-pallet.js';

let lib;
export async function pdfLines(blob) {
  const base = new URL('assets/vendor/pdfjs/', document.baseURI).href;
  lib ||= import(base + 'pdf.min.js').catch(e => { lib = null; throw e; });
  const pdf = await lib;
  pdf.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.js';
  const task = pdf.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), cMapUrl: base + 'cmaps/', cMapPacked: true, isEvalSupported: false, verbosity: 0 });
  try {
    const doc = await task.promise, out = [];
    for (let n = 1; n <= Math.min(doc.numPages, 10); n++) out.push(...toLines((await (await doc.getPage(n)).getTextContent()).items.map(i => ({ x: i.transform[4], y: -i.transform[5], s: i.str }))));
    return out;
  } finally { task.destroy(); }
}

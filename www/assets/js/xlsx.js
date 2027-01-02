// 엑셀(.xlsx) 읽기·쓰기 (라이브러리 없이 브라우저 기능만 씀). 칸의 글자·숫자만 다룸
// 읽기: zip 을 풀어(DecompressionStream) 시트 XML 을 읽음. 쓰기: 압축하지 않은 zip 으로 양식 파일을 만듦

const td = new TextDecoder();

async function unzip(buf) {
  const v = new DataView(buf), u8 = new Uint8Array(buf), files = {};
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('엑셀 파일(.xlsx)이 아닙니다.');
  let p = v.getUint32(eocd + 16, true);
  const n = v.getUint16(eocd + 10, true);
  for (let k = 0; k < n; k++) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const method = v.getUint16(p + 10, true), size = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true), extraLen = v.getUint16(p + 30, true), commentLen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true), name = td.decode(u8.subarray(p + 46, p + 46 + nameLen));
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    files[name] = { method, data: u8.subarray(start, start + size) };
    p += 46 + nameLen + extraLen + commentLen;
  }
  return async name => {
    const f = files[name];
    if (!f) return null;
    if (f.method === 0) return td.decode(f.data);
    if (f.method !== 8 || typeof DecompressionStream === 'undefined') throw new Error('이 브라우저에서는 엑셀 파일을 열 수 없습니다. 크롬이나 엣지에서 해 주세요.');
    const out = new Blob([f.data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return td.decode(await new Response(out).arrayBuffer());
  };
}

/** 압축하지 않고 담은 zip(서버가 만든 사진 묶음)의 파일들 { 이름: Uint8Array } */
export function unzipRaw(buf) {
  const v = new DataView(buf), u8 = new Uint8Array(buf), out = {};
  for (let p = 0; p + 30 <= buf.byteLength && v.getUint32(p, true) === 0x04034b50;) {
    const size = v.getUint32(p + 18, true), at = p + 30 + v.getUint16(p + 26, true);
    out[td.decode(u8.subarray(p + 30, at))] = u8.slice(at + v.getUint16(p + 28, true), p = at + v.getUint16(p + 28, true) + size);
  }
  return out;
}

const xml = s => new DOMParser().parseFromString(s, 'application/xml');
const els = (node, tag) => [...node.getElementsByTagNameNS('*', tag)];
const colIndex = ref => { let n = 0; for (const ch of ref.replace(/\d+$/, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };

/** .xlsx 또는 .csv 파일 → 2차원 글자 배열 (첫 번째 시트) */
export async function readSheet(file) {
  return (await readBook(file, 1))[0].rows;
}

/** 모든 시트 → [{ name, hidden, rows }]. 수식 칸은 엑셀이 저장해 둔 결과 값. limit = 앞에서부터 읽을 시트 수 */
export async function readBook(file, limit = Infinity) {
  if (/\.csv$/i.test(file.name)) return [{ name: file.name.replace(/\.csv$/i, ''), hidden: false, rows: parseCsv(await file.text()) }];
  const get = await unzip(await file.arrayBuffer());
  const shared = [];
  const ss = await get('xl/sharedStrings.xml');
  if (ss) for (const si of els(xml(ss), 'si')) shared.push(els(si, 't').filter(t => t.parentNode.localName !== 'rPh').map(t => t.textContent).join(''));
  // 시트 경로: workbook.xml 의 sheet → rels
  let list = [{ name: 'Sheet1', hidden: false, path: 'xl/worksheets/sheet1.xml' }];
  const wb = await get('xl/workbook.xml'), rels = await get('xl/_rels/workbook.xml.rels');
  if (wb && rels) {
    const targets = Object.fromEntries(els(xml(rels), 'Relationship').map(r => [r.getAttribute('Id'), r.getAttribute('Target')]));
    const found = els(xml(wb), 'sheet').map(sheet => {
      const t = targets[sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || sheet.getAttribute('r:id')];
      return t && { name: sheet.getAttribute('name') || '', hidden: ['hidden', 'veryHidden'].includes(sheet.getAttribute('state')), path: t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, '') };
    }).filter(Boolean);
    if (found.length) list = found;
  }
  const out = [];
  for (const s of list.slice(0, limit)) {
    const sx = await get(s.path);
    if (sx) out.push({ name: s.name, hidden: s.hidden, rows: sheetRows(sx, shared), merges: downMerges(sx) });
  }
  if (!out.length) throw new Error('엑셀 시트를 찾지 못했습니다.');
  return out;
}

/** 아래로 합친 칸 [{ top, end, col }] (줄·열은 0부터). 첫 줄에만 값이 있으므로 읽는 쪽이 필요하면 채움. 금액·수량은 여러 번 세지 않게 채우지 않음 */
const downMerges = sx => [...sx.matchAll(/<(?:\w+:)?mergeCell\s[^>]*ref="([A-Z]+)(\d+):[A-Z]+(\d+)"/g)].filter(m => m[2] !== m[3]).map(m => ({ top: m[2] - 1, end: m[3] - 1, col: colIndex(m[1]) }));

function sheetRows(sx, shared) {
  const rows = [];
  for (const row of els(xml(sx), 'row')) {
    const r = Number(row.getAttribute('r')) - 1, cells = [];
    for (const c of els(row, 'c')) {
      const t = c.getAttribute('t'), vEl = els(c, 'v')[0];
      let val = t === 'inlineStr' ? els(c, 't').map(x => x.textContent).join('') : vEl ? vEl.textContent : '';
      if (t === 's') val = shared[Number(val)] ?? '';
      cells[c.getAttribute('r') ? colIndex(c.getAttribute('r')) : cells.length] = val;
    }
    rows[r >= 0 ? r : rows.length] = [...cells].map(x => x ?? '');
  }
  return [...rows].map(x => x || []);
}

function parseCsv(text) {
  const rows = [[]];
  let cur = '', q = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += ch; continue; }
    if (ch === '"') q = true;
    else if (ch === ',') { rows.at(-1).push(cur); cur = ''; }
    else if (ch === '\n') { rows.at(-1).push(cur.replace(/\r$/, '')); cur = ''; rows.push([]); }
    else cur += ch;
  }
  rows.at(-1).push(cur);
  return rows;
}

// ---- 쓰기 (양식 내려받기) ----
const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = b => { let c = 0xFFFFFFFF; for (const x of b) c = crcTable[(c ^ x) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
const escX = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const colName = i => { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

function zip(files) {
  const te = new TextEncoder(), parts = [], central = [];
  let off = 0;
  for (const [name, text] of files) {
    const nb = te.encode(name), data = typeof text === 'string' ? te.encode(text) : text, crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint32(14, crc, true); h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nb.length, true);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, nb.length, true); c.setUint32(42, off, true);
    parts.push(h, nb, data); central.push(c, nb);
    off += 30 + nb.length + data.length;
  }
  const size = central.reduce((s, x) => s + x.byteLength, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, e], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

/** 2차원 글자 배열 → .xlsx 파일(Blob). widths: 열 너비(글자 수) */
export function makeXlsx(rows, { sheet = 'Sheet1', widths = [] } = {}) {
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + (widths.length ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '')
    + `<sheetData>${rows.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => `<c r="${colName(j)}${i + 1}" t="inlineStr"${i === 0 ? ' s="1"' : ''}><is><t>${escX(v)}</t></is></c>`).join('')}</row>`).join('')}</sheetData></worksheet>`;
  return zip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${escX(sheet)}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ['xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="맑은 고딕"/></font><font><b/><sz val="11"/><name val="맑은 고딕"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'],
    ['xl/worksheets/sheet1.xml', sheetXml],
  ]);
}

export function download(blob, filename) {
  // 안드로이드 앱(android/)은 blob 주소를 못 받으므로 내용을 넘겨 다운로드 폴더에 저장
  if (/BPERP-Android/.test(navigator.userAgent)) {
    const r = new FileReader();
    r.onload = () => { window.bpFile = { name: filename, type: blob.type.split(';')[0], data: r.result.slice(r.result.indexOf(',') + 1) }; location.href = 'bperp://file'; };
    r.readAsDataURL(blob);
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/**
 * 서식 있는 시트(견적서 엑셀 등). rows: 줄마다 칸 배열, 칸은 글자/숫자 또는 { v, s } (s = 아래 STYLE 이름)
 * merges: ['A1:F1', ...], widths: 열 너비, heights: { 줄번호(1부터): 높이 }
 */
export const STYLE = { text: 0, bold: 1, title: 2, head: 3, cell: 4, num: 5, pct: 6, muted: 7, section: 8, note: 9, line9: 10, head9: 11, cell9: 12, long9: 13, num9: 14 };
/** 글자 크기 9 표의 글자 칸. 너비 10 을 넘는 글은 줄이지 않고 왼쪽부터 보이며 칸 안에서 잘림(옆 빈칸으로 넘치지 않음) */
export const text9 = v => ({ v: v ?? '', s: [...String(v ?? '')].reduce((a, ch) => a + (ch.charCodeAt(0) > 0x2000 ? 12 : 6.5), 0) > 70 ? 'long9' : 'cell9' });
export const makeStyledXlsx = (rows, opt = {}) => makeStyledBook([{ rows, ...opt }]);
/** 시트 여러 장: [{ rows, sheet, widths, merges, heights, landscape }] */
export function makeStyledBook(list) {
  const cellXml = (v, i, j) => {
    const o = v != null && typeof v === 'object' ? v : { v };
    const s = STYLE[o.s] ?? 0, r = `${colName(j)}${i + 1}`;
    if (o.v == null || o.v === '') return s ? `<c r="${r}" s="${s}"/>` : '';
    return typeof o.v === 'number' ? `<c r="${r}" s="${s}"><v>${o.v}</v></c>` : `<c r="${r}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${escX(o.v)}</t></is></c>`;
  };
  const sheetXml = ({ rows, widths = [], merges = [], heights = {}, landscape = false, rowHeight = 0 }) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews>${rowHeight ? `<sheetFormatPr defaultRowHeight="${rowHeight}" customHeight="1"/>` : ''}`
    + (widths.length ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '')
    + `<sheetData>${rows.map((r, i) => `<row r="${i + 1}"${heights[i + 1] || rowHeight ? ` ht="${heights[i + 1] || rowHeight}" customHeight="1"` : ''}>${(r || []).map((v, j) => cellXml(v, i, j)).join('')}</row>`).join('')}</sheetData>`
    + (merges.length ? `<mergeCells count="${merges.length}">${merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '')
    + `<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="${landscape ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0"/></worksheet>`;
  const font = (b, sz, color) => `<font>${b ? '<b/>' : ''}<sz val="${sz}"/>${color ? `<color rgb="${color}"/>` : ''}<name val="맑은 고딕"/></font>`;
  const thin = '<left style="thin"><color rgb="FF000000"/></left><right style="thin"><color rgb="FF000000"/></right><top style="thin"><color rgb="FF000000"/></top><bottom style="thin"><color rgb="FF000000"/></bottom><diagonal/>';
  // wrap: true 줄바꿈 / false 그대로 / 'fit' 셀에 맞춤(글자를 줄여 한 줄로)
  const xf = (numFmt, font, fill, border, align, wrap = true) => `<xf numFmtId="${numFmt}" fontId="${font}" fillId="${fill}" borderId="${border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment ${align} vertical="center"${wrap === 'fit' ? ' shrinkToFit="1"' : wrap ? ' wrapText="1"' : ''}/></xf>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + `<numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0;[Red]-#,##0"/><numFmt numFmtId="165" formatCode="General&quot;%&quot;"/></numFmts>`
    + `<fonts count="6">${font(0, 10, 'FF000000')}${font(1, 10, 'FF000000')}${font(1, 20, 'FF000000')}${font(0, 9, 'FF000000')}${font(1, 11, 'FF000000')}${font(1, 9, 'FF000000')}</fonts>`
    + `<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFB4C6E7"/><bgColor indexed="64"/></patternFill></fill></fills>`
    + `<borders count="3"><border><left/><right/><top/><bottom/><diagonal/></border><border>${thin}</border><border><left/><right/><top/><bottom style="medium"><color rgb="FF000000"/></bottom><diagonal/></border></borders>`
    + `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>`
    + `<cellXfs count="15">${xf(0, 0, 0, 0, 'horizontal="left"')}${xf(0, 1, 0, 0, 'horizontal="left"')}${xf(0, 2, 0, 2, 'horizontal="center"')}${xf(0, 1, 2, 1, 'horizontal="center"', 'fit')}${xf(0, 0, 0, 1, 'horizontal="center"', 'fit')}${xf(164, 0, 0, 1, 'horizontal="center"', 'fit')}${xf(165, 0, 0, 1, 'horizontal="center"', 'fit')}${xf(0, 3, 0, 0, 'horizontal="right"', false)}${xf(0, 4, 0, 0, 'horizontal="left"')}${xf(0, 0, 0, 1, 'horizontal="left" indent="1"')}${xf(0, 5, 0, 0, 'horizontal="left"', false)}${xf(0, 5, 2, 1, 'horizontal="center"', 'fit')}${xf(0, 3, 0, 1, 'horizontal="center"', false)}${xf(0, 3, 0, 1, 'horizontal="fill"', false)}${xf(164, 3, 0, 1, 'horizontal="center"', 'fit')}</cellXfs>`
    + `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  return pack(list.map(x => x.sheet), styles, list.map(sheetXml));
}

/** 시트 이름·서식·시트 XML → 파일 */
function pack(names, styles, sheets, defined = '', pics = []) {
  const X = 'http://schemas.openxmlformats.org', media = [];
  // 그림이 있는 시트마다 drawing 하나 (정산서 엑셀의 영수증)
  const draws = pics.flatMap((list, i) => !list?.length ? [] : [
    [`xl/worksheets/_rels/sheet${i + 1}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${X}/package/2006/relationships"><Relationship Id="rId1" Type="${X}/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${i + 1}.xml"/></Relationships>`],
    [`xl/drawings/drawing${i + 1}.xml`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><xdr:wsDr xmlns:xdr="${X}/drawingml/2006/spreadsheetDrawing" xmlns:a="${X}/drawingml/2006/main">${list.map((g, k) => `<xdr:oneCellAnchor><xdr:from><xdr:col>${(g.col || 1) - 1}</xdr:col><xdr:colOff>${(g.x || 0) * 9525}</xdr:colOff><xdr:row>${g.row - 1}</xdr:row><xdr:rowOff>${(g.y || 0) * 9525}</xdr:rowOff></xdr:from><xdr:ext cx="${g.w * 9525}" cy="${g.h * 9525}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${k + 2}" name="${escX(g.name)}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip xmlns:r="${X}/officeDocument/2006/relationships" r:embed="rId${k + 1}">${g.alpha ? `<a:alphaModFix amt="${g.alpha * 1000}"/>` : ''}</a:blip><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${g.w * 9525}" cy="${g.h * 9525}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`).join('')}</xdr:wsDr>`],
    [`xl/drawings/_rels/drawing${i + 1}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${X}/package/2006/relationships">${list.map((g, k) => { media.push([`xl/media/image${media.length + 1}.${g.ext}`, g.data]); return `<Relationship Id="rId${k + 1}" Type="${X}/officeDocument/2006/relationships/image" Target="../media/image${media.length}.${g.ext}"/>`; }).join('')}</Relationships>`],
  ]);
  return zip([
    ['[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' + (media.length ? '<Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="png" ContentType="image/png"/>' + pics.map((l, i) => l?.length ? `<Override PartName="/xl/drawings/drawing${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>` : '').join('') : '') + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' + names.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>'],
    ['_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'],
    ['xl/workbook.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((x, i) => `<sheet name="${escX(x || `Sheet${i + 1}`)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>${defined}</workbook>`],
    ['xl/_rels/workbook.xml.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + names.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') + `<Relationship Id="rId${names.length + 1}" ` + 'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'],
    ['xl/styles.xml', styles],
    ...sheets.map((x, i) => [`xl/worksheets/sheet${i + 1}.xml`, x]),
    ...draws, ...media,
  ]);
}

/**
 * 칸마다 서식이 있는 양식 (정산서 출력). 시트: { name, widths, heights[줄], merges, cells[줄][열] = { v, s }, landscape, titles(인쇄할 때 되풀이할 줄 수), last(끝 열) }
 * s: { sz, b 굵게, c 글자색, bg 배경, bd 왼·오른·위·아래 테두리(t·m·d), h 가로 맞춤, fit 셀에 맞춤, wrap, f 표시 형식 }. 글꼴은 맑은 고딕
 */
export function makeFormBook(list) {
  const pool = () => { const keys = new Map(); return { at: k => { if (!keys.has(k)) keys.set(k, keys.size); return keys.get(k); }, all: () => [...keys.keys()] }; };
  const fonts = pool(), fills = pool(), borders = pool(), formats = pool(), xfs = pool();
  const LINE = { t: ['thin'], m: ['medium'], d: ['double'], b: ['medium', '4472C4'], w: ['thin', 'FFFFFF'] };
  const side = (tag, b) => LINE[b] ? `<${tag} style="${LINE[b][0]}"><color ${LINE[b][1] ? `rgb="FF${LINE[b][1]}"` : 'auto="1"'}/></${tag}>` : `<${tag}/>`;
  const font = (s = {}) => fonts.at(`<font>${s.b ? '<b/>' : ''}<sz val="${s.sz || 11}"/><color rgb="FF${s.c || '000000'}"/><name val="맑은 고딕"/><family val="3"/><charset val="129"/></font>`);
  const xf = s => {
    const bd = s.bd || '----';
    return xfs.at(`<xf numFmtId="${s.f === 'm/d/yyyy' ? 14 : s.f ? 164 + formats.at(s.f) : 0}" fontId="${font(s)}" fillId="${s.bg ? fills.at(`<fill><patternFill patternType="solid"><fgColor rgb="FF${s.bg}"/><bgColor indexed="64"/></patternFill></fill>`) : 0}" borderId="${borders.at(`<border>${side('left', bd[0])}${side('right', bd[1])}${side('top', bd[2])}${side('bottom', bd[3])}<diagonal/></border>`)}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment${s.h ? ` horizontal="${s.h}"` : ''} vertical="center"${s.wrap ? ' wrapText="1"' : ''}${s.fit ? ' shrinkToFit="1"' : ''}/></xf>`);
  };
  fills.at('<fill><patternFill patternType="none"/></fill>'); fills.at('<fill><patternFill patternType="gray125"/></fill>'); xf({});
  const cell = (x, r, c) => {
    const a = `${colName(c - 1)}${r}`, s = xf(x.s);
    return x.v === '' || x.v == null ? `<c r="${a}" s="${s}"/>` : typeof x.v === 'number' ? `<c r="${a}" s="${s}">${x.fx ? `<f>${escX(x.fx)}</f>` : ''}<v>${x.v}</v></c>` : `<c r="${a}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${escX(x.v)}</t></is></c>`;
  };
  const sheets = list.map((sh, k) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${sh.scale ? '' : '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>'}<sheetViews><sheetView showGridLines="0" workbookViewId="0"${k ? '' : ' tabSelected="1"'}>${sh.titles ? `<pane ySplit="${sh.titles}" topLeftCell="A${sh.titles + 1}" activePane="bottomLeft" state="frozen"/>` : ''}</sheetView></sheetViews>`
    + `<cols>${sh.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    + `<sheetData>${Array.from({ length: Math.max(sh.cells.length, sh.titles || 0) - 1 }, (_, i) => i + 1).map(r => `<row r="${r}" ht="${sh.heights[r] || 20.1}" customHeight="1">${[...(sh.cells[r] || [])].map((x, c) => x ? cell(x, r, c) : '').join('')}</row>`).join('')}</sheetData>`
    + (sh.merges.length ? `<mergeCells count="${sh.merges.length}">${sh.merges.map(m => `<mergeCell ref="${m}"/>`).join('')}</mergeCells>` : '')
    + `<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="${sh.landscape ? 'landscape' : 'portrait'}" ${sh.scale ? `scale="${sh.scale}"` : `fitToWidth="1" fitToHeight="${sh.titles ? 0 : 1}"`}/>${sh.rowBreaks?.length ? `<rowBreaks count="${sh.rowBreaks.length}" manualBreakCount="${sh.rowBreaks.length}">${sh.rowBreaks.map(c => `<brk id="${c}" max="16383" man="1"/>`).join('')}</rowBreaks>` : ''}${sh.breaks?.length ? `<colBreaks count="${sh.breaks.length}" manualBreakCount="${sh.breaks.length}">${sh.breaks.map(c => `<brk id="${c}" max="1048575" man="1"/>`).join('')}</colBreaks>` : ''}${sh.images?.length ? '<drawing xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId1"/>' : ''}</worksheet>`);
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">`
    + `<numFmts count="${formats.all().length}">${formats.all().map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${escX(f)}"/>`).join('')}</numFmts>`
    + [['fonts', fonts], ['fills', fills], ['borders', borders]].map(([n, p]) => `<${n} count="${p.all().length}">${p.all().join('')}</${n}>`).join('')
    + `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.all().length}">${xfs.all().join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  const q = n => `'${n.replace(/'/g, "''")}'`, titles = list.map((x, i) => x.titles || x.lead ? `<definedName name="_xlnm.Print_Titles" localSheetId="${i}">${escX(q(x.name))}!${x.lead ? `$A:$${colName(x.lead - 1)}` : `$1:$${x.titles}`}</definedName>` : '').join('');
  return pack(list.map(x => x.name), styles, sheets, titles && `<definedNames>${titles}</definedNames>`, list.map(x => x.images));
}

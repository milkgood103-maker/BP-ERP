// 끌어다 놓은 파일을 받을지: node tests/drop-file.test.mjs
import { readFileSync } from 'node:fs';
const code = readFileSync(new URL('../www/assets/js/drop-file.js', import.meta.url), 'utf8').replace(/^import .*$/m, 'const esc = x => x, toast = () => {};');
const { accepts, refuse, acceptText } = await import('data:text/javascript,' + encodeURIComponent(code));
const f = (name, type = '') => ({ name, type }), box = 'image/jpeg,image/png,image/webp,.pdf,.xlsx,.xls';
const cases = [
  [accepts(box, f('a.JPG', 'image/jpeg')), true], [accepts(box, f('a.png', '')), true], [accepts(box, f('캡처', 'image/png')), true], [accepts(box, f('a.pdf')), true], [accepts(box, f('a.exe')), false],
  [accepts('.xlsx,.csv', f('a.png', 'image/png')), false], [accepts('image/*,application/pdf', f('a.heic', 'image/heic')), true], [accepts('', f('a.exe')), true],
  [refuse('.xlsx,.csv', [f('a.xls')]).includes('예전 엑셀'), true], [refuse('.xlsx,.csv', [f('a.png')]).includes('예전 엑셀'), false], [refuse(box, [f('a.exe')]).includes('예전 엑셀'), false],
  [acceptText(box), 'JPG, PNG, WEBP, PDF, XLSX, XLS'],
];
cases.forEach(([got, want], i) => console.log(got === want ? 'PASS' : `FAIL ${i + 1} ${got}`));
if (cases.some(([a, b]) => a !== b)) process.exit(1);

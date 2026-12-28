// 실행: node tests/build.test.mjs  올리기 전에: 묶은 화면 파일이 지금 코드와 같은지, 판 번호를 올렸는지
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { bundle, page, version } from '../tools/build.mjs';

let bad = 0;
const check = (name, ok) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); };
const root = new URL('..', import.meta.url), read = f => readFileSync(new URL(f, root));
const js = read('www/assets/dist/app.js'), html = read('www/index.html', 'utf8').toString(), v = version(html);
check('묶은 파일이 지금 코드와 같음 (아니면 node tools/build.mjs)', js.equals(bundle()));
check('index.html 의 판 번호·내용표시가 파일과 맞음 (아니면 node tools/build.mjs)', page(html, v, js) === html);
check('js 와 css 의 판 번호가 같음', html.match(/app\.css\?v=(\d+)/)?.[1] === v);
// 앞 커밋과 견줌: 화면이 바뀌었는데 번호가 그대로면 휴대폰 어플이 새 버전을 알아채지 못함
const git = (...a) => { try { return execFileSync('git', a, { cwd: root, maxBuffer: 64e6, stdio: ['ignore', 'pipe', 'ignore'] }).toString(); } catch { return null; } };
const dirty = git('status', '--porcelain', '--', 'www/index.html'), before = git('show', `${dirty ? 'HEAD' : 'HEAD~1'}:www/index.html`);
if (before === null) console.log('SKIP 판 번호 비교 (git 기록이 없음)');
else check('화면이 바뀌었으면 판 번호를 올림 (node tools/build.mjs 새번호)', before === html || +version(before) < +v);
process.exit(bad ? 1 : 0);

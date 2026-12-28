// 화면 파일 묶기: node tools/build.mjs [판 번호]
// www/assets/js 의 파일들을 www/assets/dist/app.js 하나로 묶고 index.html 의 ?v=판&h=내용표시 를 맞춘다 (12-28 카페24 IP 차단: 화면을 열 때마다 파일 50여 개를 확인하던 것을 줄임).
// 묶은 파일은 브라우저에 1년 보관되므로(www/.htaccess), 내용이 바뀌면 h 도 저절로 바뀌어 새 파일을 받게 된다. 고칠 때는 늘 www/assets/js 를 고치고 이것을 다시 실행할 것.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const ESBUILD = 'esbuild@0.28.2'; // 판이 바뀌면 같은 코드도 다르게 묶이므로 고정
const root = fileURLToPath(new URL('..', import.meta.url)), html = root + 'www/index.html', out = root + 'www/assets/dist/app.js';
const read = f => readFileSync(root + f);
const mark = b => createHash('sha256').update(b).digest('hex').slice(0, 10);

/** 지금 코드를 묶은 결과 */
export const bundle = () => execFileSync('npx', ['--yes', ESBUILD, 'www/assets/js/app.js', '--bundle', '--minify', '--format=esm', '--charset=utf8', '--log-level=error'], { cwd: root, maxBuffer: 64e6 });
/** index.html 이 가리켜야 할 모습 */
export const page = (text, v, js) => text
  .replace(/assets\/css\/app\.css\?v=[^"]*/, `assets/css/app.css?v=${v}&h=${mark(read('www/assets/css/app.css'))}`)
  .replace(/assets\/(?:js|dist)\/app\.js\?v=[^"]*/, `assets/dist/app.js?v=${v}&h=${mark(js)}`);
export const version = text => text.match(/app\.js\?v=(\d+)/)?.[1];

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = readFileSync(html, 'utf8'), old = version(text), v = process.argv[2] || old;
  if (!/^\d+$/.test(v) || +v < +old) throw new Error(`판 번호는 지금(${old})보다 작을 수 없습니다.`);
  const js = bundle();
  writeFileSync(out, js);
  writeFileSync(html, page(text, v, js));
  console.log(`v${v} ${out.slice(root.length)} ${Math.round(js.length / 1024)}KB`);
}

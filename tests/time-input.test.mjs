// node tests/time-input.test.mjs
import { readFileSync } from 'node:fs';
const src = readFileSync(new URL('../www/assets/js/time-input.js', import.meta.url), 'utf8').match(/export (function hm24[\s\S]*?\n\})/)[1];
const hm24 = new Function(`${src}; return hm24;`)();
let bad = 0;
for (const [a, b] of [['0600', '06:00'], ['630', '06:30'], ['8', '08:00'], ['17', '17:00'], ['1530', '15:30'], ['6:5', '06:05'], ['15시 30분', '15:30'], ['24:00', '00:00'], ['', ''], ['2575', null], ['0660', null], ['24:10', null], ['가', null]]) {
  const got = hm24(a); console.log(got === b ? 'PASS' : 'FAIL', a, got); if (got !== b) bad = 1;
}
process.exit(bad);

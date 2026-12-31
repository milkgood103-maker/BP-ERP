// node tests/fixed.test.mjs
import { readFileSync } from 'node:fs';
import { total } from '../www/assets/js/fixed-calc.js';

let fail = 0;
for (const c of JSON.parse(readFileSync(new URL('./fixed-cases.json', import.meta.url)))) {
  const got = total(c.lines), ok = got.supply === c.supply && got.vat === c.vat;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${c.name}${ok ? '' : ` → ${JSON.stringify(got)}`}`);
  if (!ok) fail++;
}
process.exit(fail ? 1 : 0);

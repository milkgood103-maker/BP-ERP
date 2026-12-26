// 실행: node tests/mail-sign.test.mjs  서명이 든 메일 파일(.eml)의 짜임. 이름·주소는 모두 지어낸 값
const none = () => {}, noop = { addEventListener: none, querySelector: () => null, querySelectorAll: () => [] };
Object.assign(globalThis, { document: globalThis.document || noop, window: globalThis.window || noop, localStorage: globalThis.localStorage || { getItem: none, setItem: none, removeItem: none } }); // 화면 모듈을 부르려고
const { signHtml } = await import('../www/assets/js/signature.js');
const { eml } = await import('../www/assets/js/pages/quotes.js');

let bad = 0;
const check = (name, ok) => { if (!ok) bad++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`); };
const me = { name: '가<상', title: '매니저', phone: '010-0000-0000', mail_bp: 'a@example.com', mail_chunil: null, chunil_title: null };
const src = k => `cid:sign-${k}@bpfriends`, bp = signHtml('bp', me, src), chunil = signHtml('chunil', me, src);
check('이름의 꺾쇠는 글자로', bp.includes('가&lt;상') && !bp.includes('가<상'));
check('BP프렌즈 부서는 모두 운영본부', bp.includes('운영본부 | 매니저'));
check('천일택배 고정 부서와 번호', ['특송사업부 / 특화사업팀', '1800-0977', '070-7166-1273', '031-460-2213'].every(x => chunil.includes(x)));
check('없는 정보는 빈 줄 없이 빠짐', !/null|undefined/.test(bp + chunil));

const png = new Blob([new Uint8Array([1, 2, 3])]), files = [{ name: '정산서.xlsx', type: 'application/x', blob: png }];
const read = async x => (await eml({ to: ['b@example.com'], subject: '제목', text: '본문', files, ...x })).text();
const a = await read({ sign: { html: bp, images: [{ name: 'bp.png', cid: 'sign-bp@bpfriends', blob: png }] } });
const outer = a.match(/multipart\/mixed; boundary="([^"]+)"/)[1], inner = a.match(/multipart\/related;[^\r]*boundary="([^"]+)"/)[1];
const parts = a.split(`--${outer}\r\n`);
check('본문 묶음과 첨부, 두 덩어리', parts.length === 3 && parts[1].includes(inner) && parts[2].includes('attachment'));
check('로고는 본문 묶음 안에', parts[1].includes('Content-ID: <sign-bp@bpfriends>') && parts[1].trimEnd().endsWith(`--${inner}--`));
const html = Buffer.from(parts[1].split('base64\r\n\r\n')[1].split('--')[0], 'base64').toString();
check('본문 아래 서명, 로고 주소가 묶음과 같음', html.indexOf('본문') < html.indexOf('운영본부') && html.includes('src="cid:sign-bp@bpfriends"'));
const b = await read({});
check('서명을 넣지 않으면 예전과 같은 짜임', !b.includes('multipart/related') && b.includes('text/html'));
console.log(bad ? `실패 ${bad}` : '모두 통과');
process.exit(bad ? 1 : 0);

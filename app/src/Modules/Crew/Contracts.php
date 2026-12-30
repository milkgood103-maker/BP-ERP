<?php
declare(strict_types=1);

namespace App\Modules\Crew;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\LoginGuard;
use App\Modules\Transport\PlaceController;

/**
 * 설치팀 전자계약 (155, 12-30 사용자). 보낼 때의 계약서 전체를 굳혀 두고, 상대는 링크에서 본인 확인 → 조항 체크 → 서명.
 * 휴대폰 인증은 쓰지 않음(사용자가 정하지 않음). 대신 생년월일과 휴대폰 뒤 4자리를 맞춰 봄(12-30 사용자). 5번 틀리면 링크가 잠김
 */
class Contracts
{
    public const DAYS = 14;          // 서명할 수 있는 날
    private const KEEP_DAYS = 90;    // 서명한 뒤 상대가 링크로 다시 받을 수 있는 날
    public const FAILS = 5;
    private const PASS_MINUTES = 60;

    /** @return array{party:array,seal:?string,body:string,own:bool} own = 처음 양식을 고친 것 */
    public static function form(): array
    {
        $r = Db::one('SELECT * FROM crew_contract_forms ORDER BY id DESC LIMIT 1');
        return ['party' => ($r ? json_decode($r['party'], true) : []) + ['name' => '', 'ceo' => '', 'biz_no' => '', 'address' => ''], 'seal' => $r['seal'] ?? null, 'body' => $r['body'] ?? ContractDoc::original(), 'own' => ($r['body'] ?? null) !== null];
    }

    /** 양식 창에 미리 채울 당사(갑): 저장한 것이 없으면 DCT로지스(12-30 사용자)를 거래처 정보에서. 사람이 보고 저장해야 계약서에 쓰임 */
    public static function party(array $saved): array
    {
        if ($saved['name'] !== '') {
            return $saved;
        }
        // 상호나 약칭이 DCT로지스·디씨티로지스인 거래처 가운데 사업자 정보가 많이 적힌 것 먼저
        $like = fn(string $c) => "REPLACE($c, ' ', '') LIKE '%DCT로지스%' OR REPLACE($c, ' ', '') LIKE '%디씨티로지스%'";
        $has = fn(string $c) => "(COALESCE($c, '') <> '')";
        $p = Db::one("SELECT name, ceo_name AS ceo, biz_no, address FROM partners WHERE {$like('name')} OR {$like('short_name')} ORDER BY {$has('biz_no')} + {$has('ceo_name')} + {$has('address')} DESC, status = 'active' DESC, CHAR_LENGTH(name), id LIMIT 1");
        return array_map('strval', $p ?: ['name' => 'DCT로지스'] + $saved);
    }

    /** {name, ceo, biz_no, address, body, seal(새 그림), seal_delete} */
    public static function saveForm(array $in): void
    {
        $party = ['name' => Input::str($in, 'name', 100), 'ceo' => Input::str($in, 'ceo', 50), 'biz_no' => preg_replace('/\D/', '', (string)Input::str($in, 'biz_no', 20)) ?: null, 'address' => Input::str($in, 'address', 200)];
        Input::required($party, ['name' => '상호', 'ceo' => '대표이사', 'biz_no' => '사업자등록번호', 'address' => '주소']);
        $body = str_replace("\r\n", "\n", trim((string)($in['body'] ?? '')));
        if (strlen($body) > 200000 || !mb_check_encoding($body, 'UTF-8')) {
            throw HttpException::validation(['body' => '계약서 내용이 너무 깁니다.']);
        }
        if ($why = ContractDoc::problem($body)) {
            throw HttpException::validation(['body' => $why]);
        }
        $old = self::form();
        $seal = !empty($in['seal']) ? self::png($in['seal'], 'seal', '도장 그림', 60000) : (Input::bool($in, 'seal_delete') ? null : $old['seal']);
        $id = Db::insert('crew_contract_forms', ['party' => json_encode($party, JSON_UNESCAPED_UNICODE), 'seal' => $seal, 'body' => $body === trim(ContractDoc::original()) ? null : $body, 'created_by' => Auth::id()]);
        Audit::log('crew', 'contract_form', $id, 'update', ['body' => $body !== trim($old['body']), 'seal' => $seal !== $old['seal']]);
    }

    /** @return array<int, array{state:string,on:string,expired:bool}> 팀마다 가장 최근 계약(무효 뺌). setup.php(155) 전에는 비움 */
    public static function states(): array
    {
        try {
            $rows = Db::all("SELECT c.partner_id, c.status, c.sent_at, c.signed_at, c.expires_at < NOW() AS late FROM crew_contracts c JOIN (SELECT MAX(id) AS id FROM crew_contracts WHERE status <> 'void' GROUP BY partner_id) m ON m.id = c.id");
        } catch (\PDOException $e) {
            return $e->getCode() === '42S02' ? [] : throw $e;
        }
        $out = [];
        foreach ($rows as $r) {
            $state = $r['status'] === 'signed' ? 'signed' : ($r['sent_at'] ? 'sent' : 'none');
            $out[(int)$r['partner_id']] = ['contract' => $state, 'contract_at' => $state === 'none' ? null : substr($r[$state . '_at'], 0, 10), 'contract_late' => $state === 'sent' && $r['late']];
        }
        return $out;
    }

    /** 그 팀의 계약 전부. 서명 전 링크는 다시 보낼 수 있게 함께 줌 */
    public static function list(int $team): array
    {
        $rows = array_map(fn($r) => [
            'id' => (int)$r['id'], 'no' => self::no((int)$r['id']), 'status' => $r['status'], 'on' => $r['contract_on'], 'outside' => (bool)$r['outside'], 'note' => $r['note'],
            'sent_at' => $r['sent_at'], 'opened_at' => $r['opened_at'], 'signed_at' => $r['signed_at'], 'expires_at' => $r['expires_at'], 'late' => $r['status'] === 'open' && $r['late'], 'locked' => $r['status'] === 'open' && (int)$r['fails'] >= self::FAILS,
            'void_reason' => $r['void_reason'], 'voided_at' => $r['voided_at'], 'by' => $r['name'], 'tail' => $r['phone_tail'], 'url' => $r['status'] === 'open' ? self::url($r['token']) : null,
        ], Db::all('SELECT c.*, c.doc IS NULL AS outside, c.expires_at < NOW() AS late, u.name FROM (SELECT id, phone_tail, partner_id, status, contract_on, note, doc, token, expires_at, sent_at, opened_at, signed_at, fails, void_reason, voided_at, created_by FROM crew_contracts WHERE partner_id = ?) c LEFT JOIN users u ON u.id = c.created_by ORDER BY c.id DESC', [$team]));
        $talk = Talk::last(array_column($rows, 'id'));
        return array_map(fn($r) => $r + ['talk' => $talk[$r['id']] ?? null], $rows);
    }

    /** 새 계약을 만들 때 미리 채울 상대 정보 */
    public static function defaults(int $team): array
    {
        $p = Db::one('SELECT p.name, p.ceo_name, p.biz_no, p.address, t.rep_name, t.birth_on, t.contract_on, (SELECT c.phone FROM partner_contacts c WHERE c.partner_id = p.id ORDER BY c.is_primary DESC, c.sort, c.id LIMIT 1) AS phone FROM partners p LEFT JOIN crew_teams t ON t.partner_id = p.id WHERE p.id = ?', [$team]);
        return ['name' => $p['name'], 'ceo' => $p['rep_name'] ?: $p['ceo_name'], 'biz_no' => $p['biz_no'], 'address' => $p['address'], 'birth_on' => $p['birth_on'], 'on' => $p['contract_on'] ?: date('Y-m-d'), 'phone' => $p['phone'], 'keep' => Auth::can('master.edit')];
    }

    /** 계약서 내용 만들기. 번호는 저장할 때 붙음 */
    private static function doc(array $in): array
    {
        $form = self::form();
        if ($form['party']['name'] === '') {
            throw new HttpException(422, '먼저 [계약서 양식]에서 당사(갑) 정보를 넣어 주세요.');
        }
        $b = ['name' => Input::str($in, 'name', 100), 'ceo' => Input::str($in, 'ceo', 50), 'biz_no' => preg_replace('/\D/', '', (string)Input::str($in, 'biz_no', 20)) ?: null, 'address' => Input::str($in, 'address', 200)];
        $on = Team::date($in, 'on', '계약일');
        Input::required($b + ['on' => $on], ['name' => '상호', 'ceo' => '대표자 성명', 'address' => '주소', 'on' => '계약일']);
        return ['no' => '미리보기', 'on' => $on, 'made_at' => date('Y-m-d H:i:s'), 'a' => $form['party'] + ['seal' => $form['seal']], 'b' => $b, 'body' => $form['body']];
    }

    public static function preview(array $in): string
    {
        return ContractDoc::html(self::doc($in));
    }

    /** 만들기. 서명 전이던 앞 계약은 무효로 하고 링크를 막음 */
    public static function create(int $team, array $in): int
    {
        $doc = self::doc($in);
        $birth = Team::date($in, 'birth_on', '생년월일', '1900');
        if ($birth === null || $birth >= date('Y-m-d')) {
            throw HttpException::validation(['birth_on' => '서명할 사람을 확인하는 데 쓰니 생년월일을 넣어 주세요.']);
        }
        $phone = preg_replace('/\D/', '', (string)Input::str($in, 'phone', 30));
        if (!preg_match('/^01\d{8,9}$/', $phone)) {
            throw HttpException::validation(['phone' => '서명할 사람을 확인하는 데 쓰니 휴대폰번호를 넣어 주세요.']);
        }
        $id = Db::transaction(function () use ($team, $doc, $birth, $phone) {
            Db::value('SELECT id FROM partners WHERE id = ? FOR UPDATE', [$team]);
            Db::query("UPDATE crew_contracts SET phone = NULL WHERE phone IS NOT NULL AND status = 'signed' AND expires_at < NOW()"); // 완료 카톡을 끝내 못 보낸 번호
            Db::query("UPDATE crew_contracts SET status = 'void', void_reason = '새 계약서로 바꿈', voided_at = NOW(), phone = NULL WHERE partner_id = ? AND status = 'open'", [$team]);
            $id = Db::insert('crew_contracts', ['partner_id' => $team, 'contract_on' => $doc['on'], 'birth_on' => $birth, 'phone_tail' => substr($phone, -4), 'phone' => Talk::sealPhone($phone), 'token' => self::token(), 'expires_at' => self::until(), 'created_by' => Auth::id()]);
            $doc['no'] = self::no($id);
            $json = json_encode($doc, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
            Db::update('crew_contracts', ['doc' => $json, 'doc_hash' => hash('sha256', $json)], $id);
            Audit::log('crew', 'contract', $id, 'create', ['team' => $team]);
            return $id;
        });
        self::keepAddress($team, $doc['b']['address']);
        return $id;
    }

    /** 거래처에 주소가 비어 있을 때만 계약서에 적은 주소를 거래처에도 저장 (12-30 사용자: 등록된 사업자 주소가 나오게). 적힌 주소는 바꾸지 않음 */
    private static function keepAddress(int $team, string $address): void
    {
        if (!Auth::can('master.edit') || Db::value("SELECT COALESCE(address, '') FROM partners WHERE id = ?", [$team]) !== '') {
            return;
        }
        $r = PlaceController::regionFrom(['address' => $address], '', 'address', true);
        if (Db::query("UPDATE partners SET address = ?, sido = ?, sigungu = ?, dong = ? WHERE id = ? AND COALESCE(address, '') = ''", [$address, $r['sido'], $r['sigungu'], $r['dong'], $team])->rowCount()) {
            Audit::log('transport', 'partner', $team, 'update', ['address' => [null, $address], 'via' => '설치팀 계약서']);
        }
    }

    /** 글로싸인이나 종이로 이미 받은 계약: 완료 표시만 */
    public static function outside(int $team, array $in): void
    {
        $on = Team::date($in, 'on', '계약일');
        Input::required(['on' => $on], ['on' => '계약일']);
        Db::transaction(function () use ($team, $on, $in) {
            Db::value('SELECT id FROM partners WHERE id = ? FOR UPDATE', [$team]);
            Db::query("UPDATE crew_contracts SET status = 'void', void_reason = '다른 곳에서 받은 계약으로 표시', voided_at = NOW(), phone = NULL WHERE partner_id = ? AND status = 'open'", [$team]);
            $id = Db::insert('crew_contracts', ['partner_id' => $team, 'status' => 'signed', 'contract_on' => $on, 'signed_at' => "$on 00:00:00", 'note' => Input::str($in, 'note', 200), 'created_by' => Auth::id()]);
            Audit::log('crew', 'contract', $id, 'outside', ['team' => $team]);
        });
    }

    public static function one(int $id): array
    {
        return Db::one('SELECT * FROM crew_contracts WHERE id = ?', [$id]) ?? throw new HttpException(404, '없는 계약입니다.');
    }

    /** 저장된 계약서. 지문을 다시 계산해 저장한 뒤 바뀌지 않았는지 함께 알림 */
    public static function show(array $c): array
    {
        if ($c['doc'] === null) {
            throw new HttpException(404, '다른 곳에서 받은 계약이라 ERP에는 계약서가 없습니다.');
        }
        $doc = json_decode($c['doc'], true);
        $sign = $c['sign'] === null ? null : json_decode($c['sign'], true);
        $same = hash_equals((string)$c['doc_hash'], hash('sha256', $c['doc'])) && ($sign === null || hash_equals((string)$c['sign_hash'], self::signHash($c['doc_hash'], $c['sign'])));
        return ['no' => $doc['no'], 'name' => $doc['b']['name'], 'on' => $c['contract_on'], 'signed_at' => $c['signed_at'], 'same' => $same, 'checks' => ContractDoc::checks($doc['body']), 'titles' => ContractDoc::titles($doc['body']),
            'html' => ContractDoc::html($doc, $sign, $sign ? ContractDoc::record($doc, $sign, $c['doc_hash'], $c['sign_hash']) : '')];
    }

    /** 링크를 보냈거나 복사함 */
    public static function sent(int $id): void
    {
        if (Db::query("UPDATE crew_contracts SET sent_at = NOW() WHERE id = ? AND status = 'open' AND sent_at IS NULL", [$id])->rowCount()) {
            Audit::log('crew', 'contract', $id, 'sent');
        }
    }

    /** 새 링크: 앞 링크는 막히고, 기한과 잠김이 풀림. 계약서 내용은 그대로 */
    public static function renew(int $id): void
    {
        if (!Db::query("UPDATE crew_contracts SET token = ?, expires_at = ?, fails = 0, pass_hash = NULL WHERE id = ? AND status = 'open'", [self::token(), self::until(), $id])->rowCount()) {
            throw new HttpException(409, '서명 전인 계약만 새 링크를 만들 수 있습니다. 새로고침해 주세요.');
        }
        Audit::log('crew', 'contract', $id, 'renew');
    }

    /** 무효. 기록은 지우지 않음 */
    public static function void(int $id, ?string $why): void
    {
        if ($why === null) {
            throw HttpException::validation(['reason' => '무효로 하는 까닭을 적어 주세요.']);
        }
        if (!Db::query("UPDATE crew_contracts SET status = 'void', void_reason = ?, voided_at = NOW(), phone = NULL, pass_hash = NULL WHERE id = ? AND status <> 'void'", [$why, $id])->rowCount()) {
            throw new HttpException(409, '이미 무효로 한 계약입니다.');
        }
        Audit::log('crew', 'contract', $id, 'void', ['reason' => $why]);
    }

    /* ---------- 상대방 (로그인 없음, 링크로만) ---------- */

    private static function byToken(string $token, string $lock = ''): array
    {
        $c = preg_match('/^[a-f0-9]{48}$/', $token) ? Db::one("SELECT *, expires_at < NOW() AS late FROM crew_contracts WHERE token = ? AND status <> 'void'$lock", [$token]) : null;
        if (!$c) {
            throw new HttpException(404, '쓸 수 없는 링크입니다. 새 계약서로 바뀌었을 수 있으니 담당자에게 연락해 주세요.');
        }
        if ($c['late']) {
            throw new HttpException(410, '기한이 지난 링크입니다. 담당자에게 새 링크를 요청해 주세요.');
        }
        return $c;
    }

    /** 본인 확인 전에 보이는 것: 보낸 회사와 가린 이름만 */
    public static function greet(string $token): array
    {
        $c = self::byToken($token);
        $doc = json_decode($c['doc'], true);
        return ['company' => $doc['a']['name'], 'name' => self::hide($doc['b']['ceo']), 'signed' => $c['status'] === 'signed', 'phone' => $c['phone_tail'] !== null, 'locked' => (int)$c['fails'] >= self::FAILS];
    }

    /** {birth: YYYYMMDD, tail: 휴대폰 뒤 4자리} → 계약서와 한 시간 쓰는 열쇠 */
    public static function check(string $token, array $in): array
    {
        LoginGuard::assertAddress('contract', 30, 15);
        $c = self::byToken($token);
        // 맞춰 보기 전에 한 번으로 셈: 동시에 여러 번 보내도 넘지 못함
        if (!Db::query('UPDATE crew_contracts SET fails = fails + 1 WHERE id = ? AND token = ? AND fails < ' . self::FAILS, [$c['id'], $token])->rowCount()) {
            throw new HttpException(423, '여러 번 틀려 링크가 잠겼습니다. 담당자에게 새 링크를 요청해 주세요.');
        }
        $tail = $c['phone_tail'];
        $ok = hash_equals(str_replace('-', '', (string)$c['birth_on']), preg_replace('/\D/', '', (string)($in['birth'] ?? '')));
        $ok = ($tail === null || hash_equals($tail, preg_replace('/\D/', '', (string)($in['tail'] ?? '')))) && $ok;
        if (!$ok) {
            LoginGuard::countAddress('contract', 15);
            $left = max(0, self::FAILS - (int)Db::value('SELECT fails FROM crew_contracts WHERE id = ?', [$c['id']]));
            throw new HttpException(422, $left ? "입력하신 정보가 등록된 정보와 다릅니다. {$left}번 더 틀리면 링크가 잠깁니다." : '여러 번 틀려 링크가 잠겼습니다. 담당자에게 새 링크를 요청해 주세요.');
        }
        $pass = bin2hex(random_bytes(24));
        Db::query('UPDATE crew_contracts SET fails = 0, pass_hash = ?, pass_until = NOW() + INTERVAL ' . self::PASS_MINUTES . ' MINUTE, opened_at = COALESCE(opened_at, NOW()) WHERE id = ?', [hash('sha256', $pass), $c['id']]);
        return ['pass' => $pass, 'signed' => $c['status'] === 'signed'] + self::show($c);
    }

    /** {pass, checks:[번호], agreed:[번호], signature} */
    public static function sign(string $token, array $in): array
    {
        $png = self::png($in['signature'] ?? '', 'signature', '서명', 60000);
        $id = Db::transaction(function () use ($token, $in, $png) {
            $c = self::byToken($token, ' FOR UPDATE');
            if ($c['status'] !== 'open') {
                throw new HttpException(409, '이미 서명을 마친 계약입니다. 링크를 다시 열면 계약서를 받을 수 있습니다.');
            }
            if ($c['pass_hash'] === null || $c['pass_until'] < date('Y-m-d H:i:s') || !hash_equals($c['pass_hash'], hash('sha256', (string)($in['pass'] ?? '')))) {
                throw new HttpException(401, '본인 확인을 한 지 오래되었습니다. 링크를 다시 열어 주세요.');
            }
            $doc = json_decode($c['doc'], true);
            [$need, $titles] = [ContractDoc::checks($doc['body']), ContractDoc::titles($doc['body'])];
            $all = fn($v, int $n) => is_array($v) && count(array_intersect(range(0, $n - 1), array_map('intval', $v))) === $n;
            if (($need && !$all($in['checks'] ?? null, $need)) || !$all($in['agreed'] ?? null, count($titles))) {
                throw new HttpException(422, '확인하지 않은 조항이나 문서가 있습니다.');
            }
            $now = date('Y-m-d H:i:s');
            $sign = json_encode([
                'at' => $now, 'verified_at' => date('Y-m-d H:i:s', strtotime($c['pass_until']) - self::PASS_MINUTES * 60), 'method' => '생년월일' . ($c['phone_tail'] === null ? '' : '과 휴대폰번호 뒤 4자리') . ' 일치',
                'checks' => $need, 'agreed' => $titles, 'ip' => $_SERVER['REMOTE_ADDR'] ?? '', 'ua' => mb_substr(mb_scrub($_SERVER['HTTP_USER_AGENT'] ?? '', 'UTF-8'), 0, 300), 'signature' => $png,
            ], JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
            Db::query("UPDATE crew_contracts SET status = 'signed', sign = ?, sign_hash = ?, signed_at = ?, sent_at = COALESCE(sent_at, ?), expires_at = NOW() + INTERVAL " . self::KEEP_DAYS . ' DAY WHERE id = ?', [$sign, self::signHash($c['doc_hash'], $sign), $now, $now, $c['id']]);
            Audit::log('crew', 'contract', (int)$c['id'], 'signed', ['team' => (int)$c['partner_id']]);
            return (int)$c['id'];
        });
        Talk::signed($id);
        return ['signed' => true] + self::show(self::one($id));
    }

    private static function signHash(string $docHash, string $sign): string
    {
        return hash('sha256', "$docHash\n$sign");
    }

    /** 홍길동 → 홍*동 */
    private static function hide(string $name): string
    {
        $n = mb_strlen($name);
        return $n < 2 ? $name : mb_substr($name, 0, 1) . str_repeat('*', max(1, $n - 2)) . ($n > 2 ? mb_substr($name, -1) : '');
    }

    /** 화면이 만든 PNG(data 주소 또는 base64)를 확인하고 base64 로 */
    private static function png(mixed $v, string $key, string $label, int $max): string
    {
        $raw = is_string($v) && strlen($v) < $max * 1.4 ? base64_decode(preg_replace('#^data:image/png;base64,#', '', $v), true) : false;
        $size = $raw ? @getimagesizefromstring($raw) : false;
        if (!$size || $size['mime'] !== 'image/png' || $size[0] > 2000 || $size[1] > 2000 || strlen($raw) > $max) {
            throw HttpException::validation([$key => "{$label}을 다시 넣어 주세요."], "{$label}을 다시 넣어 주세요.");
        }
        return base64_encode($raw);
    }

    private static function token(): string
    {
        return bin2hex(random_bytes(24));
    }

    private static function until(): string
    {
        return date('Y-m-d 23:59:59', strtotime('+' . self::DAYS . ' days'));
    }

    private static function no(int $id): string
    {
        return 'BP-S' . str_pad((string)$id, 5, '0', STR_PAD_LEFT);
    }

    public static function url(?string $token): string
    {
        return rtrim((string)config('base_url'), '/') . '/p/contract.html?t=' . $token;
    }
}

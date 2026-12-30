<?php
declare(strict_types=1);

namespace App\Modules\Crew;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Modules\Payroll\StaffPrivate;

/**
 * 계약서 링크를 비즈엠 알림톡으로 보내기 (161, 12-30 사용자).
 *  - 규격: https://www.bizmsg.kr/collected_statics/assets_landing/doc/bizm.pdf (v2.15), 결과코드 https://alimtalk-api.bizmsg.kr/codeList.html
 *  - 아이디·발신프로필 키·템플릿 코드는 암호문만 저장하고 화면·이력·오류 글에 내보내지 않음. 비어 있으면 전처럼 링크 복사
 *  - 서명 요청은 사람이 눌렀을 때만, 서명 완료는 상대가 서명한 순간 한 번. 못 보내도 서명은 그대로 끝남
 *  - 문구는 카카오 검수를 통과한 것과 글자가 같아야 해서(K105) 승인된 문구를 설정에 두고 #{ } 만 채움
 */
class Talk
{
    private const HOST = 'https://alimtalk-api.bizmsg.kr';
    private const SEAL = 'crew_talk';
    private const VARS = ['대표자명', '상호', '계약서명', '계약일', '서명기한', '담당자명', '담당자연락처', '서명일시', '보관기한'];
    private const BLANK = ['userid' => '', 'profile' => '', 'ask_code' => '', 'done_code' => '', 'contact' => '', 'contact_phone' => ''];
    public const TEXTS = [
        'ask_button' => '계약서 확인하기', 'done_button' => '계약서 내려받기',
        'ask_body' => "[㈜디씨티로지스] 계약서 서명 요청\n\n#{대표자명}님, 안녕하세요.\n#{상호}와(과) 진행하는 배송 및 설치 용역계약서의 서명을 요청드립니다.\n\n▶ 계약서: #{계약서명}\n▶ 계약일: #{계약일}\n▶ 서명 기한: #{서명기한}까지\n\n아래 버튼을 눌러 생년월일과 휴대폰번호 뒤 4자리로 본인 확인을 하신 뒤, 내용을 읽고 서명해 주세요.\n\n문의: #{담당자명} #{담당자연락처}",
        'done_body' => "[㈜디씨티로지스] 계약서 서명 완료\n\n#{대표자명}님, 계약서 서명이 완료되었습니다.\n\n▶ 계약서: #{계약서명}\n▶ 서명일시: #{서명일시}\n\n서명한 계약서는 아래 버튼에서 #{보관기한}까지 내려받으실 수 있습니다. 파일로 저장해 보관해 주세요.\n\n문의: #{담당자명} #{담당자연락처}",
    ];

    /* ---------- 설정 ---------- */

    private static function saved(): array
    {
        $v = Db::value('SELECT data FROM crew_talk_settings WHERE id = 1');
        return ($v ? json_decode((string)StaffPrivate::open($v, self::SEAL), true) : []) + self::BLANK + self::TEXTS;
    }

    /** 보낼 수 있는지. 설정을 풀지 못해도 계약서 화면은 막지 않음 */
    public static function ready(string $kind = 'ask'): bool
    {
        try {
            $s = self::saved();
        } catch (HttpException $e) {
            return false;
        }
        return $s['userid'] !== '' && $s['profile'] !== '' && $s[$kind . '_code'] !== '';
    }

    /** 화면용. 아이디와 키는 있는지만 */
    public static function settings(): array
    {
        $s = self::saved();
        return ['userid' => $s['userid'] !== '', 'profile' => $s['profile'] !== '', 'link' => Contracts::url('#{링크코드}')] + array_diff_key($s, ['userid' => 1, 'profile' => 1]);
    }

    /** 아이디와 키는 비워 두면 저장한 값 그대로. delete = 모두 지움 */
    public static function save(array $in): void
    {
        if (Input::bool($in, 'delete')) {
            Db::query('DELETE FROM crew_talk_settings');
            Audit::log('crew', 'talk', 1, 'delete');
            return;
        }
        $old = self::saved();
        $err = [];
        $new = [];
        foreach (['userid' => 20, 'profile' => 40, 'ask_code' => 30, 'done_code' => 30] as $k => $max) {
            $new[$k] = trim((string)($in[$k] ?? ''));
            if ($new[$k] === '' && $max !== 30) {
                $new[$k] = $old[$k];
            }
            if ($new[$k] !== '' && !preg_match('/^[\x21-\x7e]{1,' . $max . '}$/', $new[$k])) {
                $err[$k] = "빈칸이나 한글 없이 {$max}자까지 적을 수 있습니다. 비즈엠에서 복사해 붙여 넣어 주세요.";
            }
        }
        if (empty($err['profile']) && $new['profile'] !== '' && strlen($new['profile']) !== 40) {
            $err['profile'] = '발신프로필 키는 40자입니다. 비즈엠에서 다시 복사해 주세요.';
        }
        $new['contact'] = Input::str($in, 'contact', 30) ?? '';
        $new['contact_phone'] = Input::str($in, 'contact_phone', 20) ?? '';
        if (($new['contact'] === '') !== ($new['contact_phone'] === '')) {
            $err[$new['contact'] === '' ? 'contact' : 'contact_phone'] = '이름과 연락처를 함께 적거나 둘 다 비워 주세요.';
        }
        foreach (['ask', 'done'] as $k) {
            $new["{$k}_button"] = Input::str($in, "{$k}_button", 28) ?? self::TEXTS["{$k}_button"];
            $body = trim(str_replace("\r\n", "\n", (string)($in["{$k}_body"] ?? ''))) ?: self::TEXTS["{$k}_body"];
            preg_match_all('/#\{([^}]*)\}/u', $body, $m);
            $bad = array_diff($m[1], self::VARS);
            if ($bad) {
                $err["{$k}_body"] = 'ERP가 채울 수 없는 칸이 있습니다: ' . implode(', ', array_map(fn($x) => "#{{$x}}", $bad));
            } elseif (mb_strlen($body) > 900) {
                $err["{$k}_body"] = '문구가 너무 깁니다. 900자까지 쓸 수 있습니다.';
            }
            $new["{$k}_body"] = $body;
        }
        if ($err) {
            throw HttpException::validation($err);
        }
        Db::query('INSERT INTO crew_talk_settings (id, data, updated_by) VALUES (1, ?, ?) ON DUPLICATE KEY UPDATE data = VALUES(data), updated_by = VALUES(updated_by)', [StaffPrivate::seal(json_encode($new, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR), self::SEAL), Auth::id()]);
        Audit::log('crew', 'talk', 1, 'update', ['changed' => array_values(array_filter(array_keys($new), fn($k) => $new[$k] !== $old[$k]))]); // 값은 남기지 않음
    }

    /* ---------- 받는 번호: 보내기가 끝날 때까지만 암호문으로 ---------- */

    public static function sealPhone(string $phone): string
    {
        return StaffPrivate::seal($phone, 'crew_contract_phone');
    }

    /** 저장한 번호. 161 전에 만든 계약은 거래처 담당자 번호의 뒤 4자리가 같을 때만 그 번호 */
    private static function phone(array $c): ?string
    {
        if ($c['phone'] !== null) {
            return StaffPrivate::open($c['phone'], 'crew_contract_phone');
        }
        foreach ($c['phone_tail'] === null ? [] : Db::all('SELECT phone FROM partner_contacts WHERE partner_id = ? ORDER BY is_primary DESC, sort, id', [$c['partner_id']]) as $r) {
            $p = preg_replace('/\D/', '', (string)$r['phone']);
            if (preg_match('/^01\d{8,9}$/', $p) && substr($p, -4) === $c['phone_tail']) {
                return $p;
            }
        }
        return null;
    }

    /* ---------- 보내기 ---------- */

    /** 직원이 누름. 서명 전이면 서명 요청, 서명했으면 완료 안내 @return array{ok:bool,message:string} */
    public static function press(int $id): array
    {
        return self::send($id, Contracts::one($id)['status'] === 'signed' ? 'done' : 'ask', Auth::id());
    }

    /** 상대가 서명한 직후. 무엇이 잘못되어도 서명은 끝난 것 */
    public static function signed(int $id): void
    {
        try {
            if (self::ready('done')) {
                $by = Db::value("SELECT created_by FROM crew_contract_talks WHERE contract_id = ? AND kind = 'ask' AND state = 'ok' ORDER BY id DESC LIMIT 1", [$id]);
                if ($by) { // 알림톡으로 요청한 계약만. 링크 복사로 보낸 상대에게는 갑자기 보내지 않음
                    self::send($id, 'done', (int)$by);
                    return;
                }
            }
            Db::query('UPDATE crew_contracts SET phone = NULL WHERE id = ?', [$id]);
        } catch (\Throwable $e) {
            error_log('crew talk: ' . get_class($e));
        }
    }

    private static function send(int $id, string $kind, ?int $by): array
    {
        if (!self::ready($kind)) {
            throw new HttpException(422, $kind === 'ask' ? '먼저 [카톡 설정]에서 비즈엠 정보를 넣어 주세요.' : '[카톡 설정]에 서명 완료 템플릿 코드가 없습니다.');
        }
        $s = self::saved();
        $u = Db::one('SELECT name, phone FROM users WHERE id = ?', [$by]) ?? ['name' => '', 'phone' => ''];
        [$who, $tel] = $s['contact'] !== '' ? [$s['contact'], $s['contact_phone']] : [(string)$u['name'], (string)$u['phone']];
        if (trim($who) === '' || trim($tel) === '') {
            throw new HttpException(422, '문의 연락처가 비어 있습니다. 직원 등록에 보내는 사람의 휴대폰번호를 넣거나 [카톡 설정]에 문의 담당자를 적어 주세요.');
        }
        // 두 번 누르거나 두 사람이 함께 눌러도 한 번만: 계약을 잠그고 보내는 중 표시를 먼저 남김
        [$c, $to, $talk] = Db::transaction(function () use ($id, $kind, $by) {
            $c = Db::one('SELECT *, expires_at < NOW() AS late FROM crew_contracts WHERE id = ? FOR UPDATE', [$id]) ?? throw new HttpException(404, '없는 계약입니다.');
            if ($c['doc'] === null || $c['status'] !== ($kind === 'ask' ? 'open' : 'signed') || $c['late'] || ($kind === 'ask' && (int)$c['fails'] >= Contracts::FAILS)) {
                throw new HttpException(409, '지금은 보낼 수 없는 계약입니다. 새로고침해 주세요.');
            }
            if (Db::value("SELECT 1 FROM crew_contract_talks WHERE contract_id = ? AND kind = ? AND state <> 'fail' AND created_at > NOW() - INTERVAL 60 SECOND", [$id, $kind])) {
                throw new HttpException(409, '방금 보냈습니다. 1분 뒤에 다시 보낼 수 있습니다.');
            }
            $to = self::phone($c) ?? throw new HttpException(422, '받을 휴대폰번호가 저장되어 있지 않습니다. 계약서를 새로 만들거나 [링크 복사]로 보내 주세요.');
            return [$c, $to, Db::insert('crew_contract_talks', ['contract_id' => $id, 'kind' => $kind, 'created_by' => $by])];
        });
        $msg = self::fill($s["{$kind}_body"], $c, $who, $tel);
        $url = Contracts::url($c['token']);
        [$ok, $code, $msgid] = self::post($s, ['message_type' => 'AT', 'phn' => '82' . substr($to, 1), 'profile' => $s['profile'], 'tmplId' => $s["{$kind}_code"], 'msg' => $msg, 'smsKind' => 'N',
            'button1' => ['name' => $s["{$kind}_button"], 'type' => 'WL', 'url_mobile' => $url, 'url_pc' => $url]], $kind === 'ask' ? 12 : 5); // 완료는 상대가 서명 화면에서 기다리므로 짧게
        if ($ok === null) { // 답을 못 받음: 갔을 수도 있어 wait 로 둠
            return ['ok' => false, 'message' => '비즈엠의 답을 받지 못했습니다. 이미 갔을 수 있으니 상대에게 확인한 뒤 다시 보내 주세요.'];
        }
        Db::query('UPDATE crew_contract_talks SET state = ?, code = ?, msgid = ? WHERE id = ?', [$ok ? 'ok' : 'fail', $code, $msgid, $talk]);
        if ($ok && $kind === 'ask') {
            Contracts::sent($id);
        } elseif ($ok) {
            Db::query('UPDATE crew_contracts SET phone = NULL WHERE id = ?', [$id]);
        }
        return ['ok' => $ok, 'message' => $ok ? '카톡을 보냈습니다.' : self::why($code)];
    }

    /** 문구의 #{ } 채우기 */
    public static function fill(string $body, array $c, string $who, string $tel): string
    {
        $doc = json_decode($c['doc'], true);
        $day = fn($d) => $d ? date('Y년 n월 j일', strtotime($d)) : '';
        $v = ['대표자명' => $doc['b']['ceo'], '상호' => $doc['b']['name'], '계약서명' => ContractDoc::titles($doc['body'])[0] ?? '용역계약서', '계약일' => $day($c['contract_on']), '서명기한' => $day($c['expires_at']), '보관기한' => $day($c['expires_at']),
            '서명일시' => $c['signed_at'] ? date('Y년 n월 j일 H:i', strtotime($c['signed_at'])) : '', '담당자명' => $who, '담당자연락처' => $tel];
        return preg_replace_callback('/#\{([^}]*)\}/u', fn($m) => trim((string)preg_replace('/\s+/u', ' ', (string)($v[$m[1]] ?? ''))), $body);
    }

    /** @return array{0:?bool,1:?string,2:?string} 성공 여부(null = 답을 못 받음), 결과 코드, 메시지 번호 */
    private static function post(#[\SensitiveParameter] array $s, #[\SensitiveParameter] array $one, int $wait): array
    {
        $ch = curl_init((string)(config('bizm_url') ?: self::HOST) . '/v2/sender/send');
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true, CURLOPT_CONNECTTIMEOUT => 4, CURLOPT_TIMEOUT => $wait, CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => json_encode([$one], JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR),
            CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'Accept: application/json', 'userid: ' . $s['userid']],
        ]);
        $raw = curl_exec($ch);
        if ($raw === false && in_array(curl_errno($ch), [CURLE_COULDNT_CONNECT, CURLE_COULDNT_RESOLVE_HOST, CURLE_SSL_CONNECT_ERROR], true)) {
            return [false, 'NET', null]; // 닿지도 못함
        }
        $d = is_string($raw) ? json_decode($raw, true) : null;
        $r = is_array($d) ? ($d[0] ?? $d) : null;
        if (!is_array($r) || !isset($r['code'])) {
            return [null, null, null];
        }
        $code = preg_match('/^[A-Z]\d{3}/', (string)($r['message'] ?? ''), $m) ? $m[0] : 'ETC';
        $id = $r['data']['msgid'] ?? $r['msgid'] ?? null;
        if ($code === 'K997') { // 결과 대기시간 지남 (성공 불확실)
            return [null, $code, null];
        }
        return [$r['code'] === 'success' && $code === 'K000', $code, is_string($id) ? substr($id, 0, 40) : null];
    }

    /** 결과 코드 → 할 일 */
    public static function why(?string $code): string
    {
        return '카톡을 보내지 못했습니다. ' . match ($code) {
            'NET' => '서버가 비즈엠에 연결하지 못했습니다. 잠시 뒤 다시 보내 주세요.',
            'K101', 'K119', 'K121', 'K120' => '상대가 카카오톡을 쓰지 않거나 알림톡을 차단했습니다. [링크 복사]로 문자에 붙여 보내 주세요.',
            'K102', 'E104', 'K220' => '휴대폰번호가 맞지 않습니다. 번호를 확인해 계약서를 새로 만들어 주세요.',
            'K104', 'E103' => '템플릿 코드가 맞지 않거나 아직 승인되지 않았습니다. [카톡 설정]을 확인해 주세요.',
            'K105', 'K108' => '문구나 버튼이 비즈엠에서 승인된 것과 다릅니다. [카톡 설정]에 승인된 글을 그대로 붙여 넣어 주세요.',
            'E102', 'K200', 'K414' => '발신프로필 키가 맞지 않습니다. [카톡 설정]을 확인해 주세요.',
            'E132' => '비즈엠이 이 서버의 IP를 막았습니다. 비즈엠 [내정보] > [접근 허용 IP 관리]에 ERP 서버 IP를 등록해 주세요.',
            'K201', 'K202', 'K203', 'K204', 'K205', 'K206', 'K207', 'K210', 'E114', 'E115', 'E116', 'E117', 'E118', 'E119' => '카카오톡 채널이 막혔거나 닫혀 있습니다. 비즈엠과 카카오톡 채널 관리자센터에서 확인해 주세요.',
            default => '비즈엠에 문의해 주세요.',
        } . ($code && $code !== 'NET' ? " (코드 $code)" : '');
    }

    /** 계약마다 마지막 카톡 @return array<int, array{kind:string,state:string,at:string,why:?string}> */
    public static function last(array $ids): array
    {
        if (!$ids) {
            return [];
        }
        $in = implode(',', array_map('intval', $ids));
        $out = [];
        foreach (Db::all("SELECT t.* FROM crew_contract_talks t JOIN (SELECT MAX(id) AS id FROM crew_contract_talks WHERE contract_id IN ($in) GROUP BY contract_id) m ON m.id = t.id") as $r) {
            $out[(int)$r['contract_id']] = ['kind' => $r['kind'], 'state' => $r['state'], 'at' => $r['created_at'], 'why' => $r['state'] === 'fail' ? self::why($r['code']) : null];
        }
        return $out;
    }
}

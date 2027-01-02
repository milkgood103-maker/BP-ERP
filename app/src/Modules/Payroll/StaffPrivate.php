<?php
declare(strict_types=1);

namespace App\Modules\Payroll;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;

/**
 * 직원 주민등록번호·주소 (12-23 사용자)와 급여 받을 계좌 (12-28 사용자). 신고와 급여 지급에만 쓰는 정보.
 *  - 암호문만 저장하고, 키는 DB 와 따로 app/config/private_key.php 에 둠 (처음 저장할 때 자동으로 만듦)
 *  - 화면에는 뒷자리를 가려 보내고, 전체는 [전체 보기]를 눌렀을 때만. 누가 언제 봤는지 이력에 남김 (번호는 남기지 않음)
 *  - 급여 확정 결과·명세서·엑셀에는 넣지 않음
 */
class StaffPrivate
{
    private const KEY_FILE = APP_ROOT . '/config/private_key.php';

    public const BANKS = ['국민은행', '신한은행', '우리은행', '하나은행', '농협은행', '지역농축협', '기업은행', '카카오뱅크', '토스뱅크', '케이뱅크', '새마을금고', '신협', '우체국', '수협은행', 'SC제일은행', '한국씨티은행', 'iM뱅크(대구은행)', '부산은행', '경남은행', '광주은행', '전북은행', '제주은행', '산업은행', '산림조합', '저축은행'];
    private const EMPTY = ['rrn' => null, 'address' => null, 'bank' => null, 'account' => null, 'holder' => null];

    /** 직원 목록용: 번호는 가림. 풀지 못한 값은 목록을 막지 않고 표시만 @return array<int, array{rrn:?string,address:?string,bank:?string,account:?string,holder:?string}> */
    public static function all(): array
    {
        try {
            $rows = Db::all('SELECT * FROM staff_private');
        } catch (\PDOException $e) {
            return []; // 092 전
        }
        $out = [];
        foreach ($rows as $r) {
            $id = (int)$r['user_id'];
            try {
                $out[$id] = self::masked($r, $id);
            } catch (HttpException $e) {
                $out[$id] = ['rrn' => '풀지 못함', 'address' => '풀지 못함', 'account' => '풀지 못함'] + self::EMPTY;
            }
        }
        return $out;
    }

    public static function show(int $userId): array
    {
        return self::masked(self::row($userId), $userId);
    }

    private static function masked(array $r, int $userId): array
    {
        $rrn = self::open($r['rrn'] ?? null, "rrn:$userId");
        $out = ['rrn' => $rrn === null ? null : self::hide($rrn)];
        foreach (['address', 'bank', 'account', 'holder'] as $k) {
            $out[$k] = self::open($r[$k] ?? null, "$k:$userId"); // 계좌 칸은 130 전에는 없음
        }
        $out['account'] = $out['account'] === null ? null : self::tail($out['account']);
        return $out;
    }

    /** 주민등록번호는 앞 6자리만 */
    public static function hide(#[\SensitiveParameter] string $rrn): string
    {
        return substr($rrn, 0, 6) . '-*******';
    }

    /** 계좌번호는 뒤 4자리만 */
    public static function tail(#[\SensitiveParameter] string $account): string
    {
        return '****' . substr(str_replace('-', '', $account), -4);
    }

    /** 전체 계좌번호. 이력을 먼저 남기고 보여 줌 */
    public static function revealAccount(int $userId): string
    {
        $v = self::open(self::row($userId)['account'] ?? null, "account:$userId") ?? throw new HttpException(404, '저장한 계좌번호가 없습니다.');
        Audit::log('payroll', 'private', $userId, 'view', ['item' => 'account']);
        return $v;
    }

    /** 급여이체 파일에 넣을 계좌. 없으면 null. 부르는 쪽에서 이력을 남김 @return array{bank:string,account:string,holder:string}|null */
    public static function forTransfer(int $userId): ?array
    {
        $r = self::row($userId);
        $v = [];
        foreach (['bank', 'account', 'holder'] as $k) {
            $v[$k] = (string)self::open($r[$k] ?? null, "$k:$userId");
        }
        return $v['bank'] === '' || $v['account'] === '' ? null : $v;
    }

    /** 전체 번호. 이력을 먼저 남기고 보여 줌 */
    public static function reveal(int $userId): string
    {
        $rrn = self::open(self::row($userId)['rrn'] ?? null, "rrn:$userId");
        if ($rrn === null) {
            throw new HttpException(404, '저장한 주민등록번호가 없습니다.');
        }
        Audit::log('payroll', 'private', $userId, 'view', ['item' => 'rrn']);
        return substr($rrn, 0, 6) . '-' . substr($rrn, 6);
    }

    /** 입력 확인만. 번호 칸이 비면 지금 값을 그대로 둠 @return array{rrn?:?string,address?:?string,bank?:?string,account?:?string,holder?:?string} */
    public static function clean(array $in): array
    {
        $out = $err = [];
        $rrn = preg_replace('/[\s-]/', '', (string)($in['rrn'] ?? ''));
        if (!empty($in['rrn_delete'])) {
            $out['rrn'] = null;
        } elseif ($rrn !== '') {
            // 2020년 10월부터 끝자리 검증 규칙이 없어져 날짜와 성별 자리(외국인 5~8)만 봄
            $ok = preg_match('/^(\d\d)(\d\d)(\d\d)([1-8])\d{6}$/', $rrn, $m);
            $year = $ok ? (in_array($m[4], ['1', '2', '5', '6'], true) ? 1900 : 2000) + (int)$m[1] : 0;
            if (!$ok || !checkdate((int)$m[2], (int)$m[3], $year) || sprintf('%d-%s-%s', $year, $m[2], $m[3]) > date('Y-m-d')) {
                $err['rrn'] = '13자리 번호를 확인해 주세요.';
            }
            $out['rrn'] = $rrn;
        }
        if (array_key_exists('address', $in)) {
            $address = trim((string)$in['address']);
            if (mb_strlen($address) > 255) {
                $err['address'] = '주소는 255자까지 적을 수 있습니다.';
            }
            $out['address'] = $address === '' ? null : $address;
        }
        if (!empty($in['account_delete'])) {
            $out['bank'] = $out['account'] = $out['holder'] = null;
        } elseif (array_key_exists('bank', $in)) {
            $bank = trim((string)$in['bank']);
            if ($bank !== '' && !in_array($bank, self::BANKS, true)) {
                $err['bank'] = '은행을 골라 주세요.';
            }
            $holder = trim((string)preg_replace('/\s+/u', ' ', (string)($in['holder'] ?? '')));
            if (mb_strlen($holder) > 50) {
                $err['holder'] = '예금주는 50자까지 적을 수 있습니다.';
            }
            $out['bank'] = $bank === '' ? null : $bank;
            $out['holder'] = $holder === '' ? null : $holder;
            $account = trim((string)($in['account'] ?? ''));
            if ($account !== '') {
                if (!preg_match('/^\d[\d-]*\d$/', $account) || strlen($n = str_replace('-', '', $account)) < 8 || strlen($n) > 16) {
                    $err['account'] = '계좌번호를 확인해 주세요. 숫자 8~16자리입니다.';
                } elseif ($bank === '') {
                    $err['bank'] = '은행을 골라 주세요.';
                }
                $out['account'] = $account;
            }
        }
        if ($err) {
            throw HttpException::validation($err);
        }
        return $out;
    }

    /** @param array $v clean() 결과 */
    public static function save(int $userId, array $v): void
    {
        $r = self::row($userId);
        if (array_key_exists('bank', $v) && !isset($v['account'])) {
            // 계좌번호를 새로 적지 않음: 저장한 번호가 있으면 은행이 있어야 하고, 없으면 은행만 남기지 않음
            $has = ($r['account'] ?? null) !== null;
            if ($has && $v['bank'] === null && !array_key_exists('account', $v)) {
                throw HttpException::validation(['bank' => '은행을 골라 주세요.']);
            }
            if (!$has && $v['bank'] !== null) {
                throw HttpException::validation(['account' => '계좌번호를 적어 주세요.']);
            }
            if (!$has) {
                $v['holder'] = null;
            }
        }
        $set = [];
        foreach ($v as $k => $x) {
            // 지우기는 풀지 않고 바로 (키를 잃었거나 값이 깨져도 지울 수 있게)
            if ($x === null) {
                if (($r[$k] ?? null) !== null) {
                    $set[$k] = null;
                }
            } elseif (self::open($r[$k] ?? null, "$k:$userId") !== $x) {
                $set[$k] = self::seal($x, "$k:$userId");
            }
        }
        if (!$set) {
            return;
        }
        if (isset($set['account'])) {
            try {
                Db::value('SELECT account FROM staff_private LIMIT 1');
            } catch (\PDOException $e) {
                throw new HttpException(503, '계좌번호 칸이 아직 준비되지 않았습니다. setup.php 로 DB 업데이트(130)를 먼저 실행해 주세요.');
            }
        }
        Db::query('INSERT IGNORE INTO staff_private (user_id) VALUES (?)', [$userId]);
        Db::query('UPDATE staff_private SET ' . implode(', ', array_map(fn($k) => "$k = ?", array_keys($set))) . ', updated_by = ? WHERE user_id = ?', [...array_values($set), Auth::id(), $userId]);
        Audit::log('payroll', 'private', $userId, 'update', ['changed' => array_keys($set), 'deleted' => array_keys(array_filter($set, fn($x) => $x === null))]);
    }

    private static function row(int $userId): array
    {
        try {
            return Db::one('SELECT * FROM staff_private WHERE user_id = ?', [$userId]) ?? [];
        } catch (\PDOException $e) {
            throw new HttpException(503, '주민등록번호·주소 표가 아직 준비되지 않았습니다. setup.php 로 DB 업데이트(092)를 먼저 실행해 주세요.');
        }
    }

    /** $for 를 함께 묶어, 암호문을 다른 직원이나 다른 칸에 옮기면 풀리지 않게 함 */
    public static function seal(#[\SensitiveParameter] string $plain, string $for): string
    {
        $iv = random_bytes(12);
        $c = openssl_encrypt($plain, 'aes-256-gcm', self::key(true), OPENSSL_RAW_DATA, $iv, $tag, $for);
        if ($c === false) {
            throw new \RuntimeException('암호화하지 못했습니다.');
        }
        return 'v1:' . base64_encode($iv . $tag . $c);
    }

    public static function open(?string $sealed, string $for): ?string
    {
        if ($sealed === null) {
            return null;
        }
        $b = str_starts_with($sealed, 'v1:') ? (string)base64_decode(substr($sealed, 3), true) : '';
        $p = strlen($b) > 28 ? openssl_decrypt(substr($b, 28), 'aes-256-gcm', self::key(false), OPENSSL_RAW_DATA, substr($b, 0, 12), substr($b, 12, 16), $for) : false;
        if ($p === false) {
            throw new HttpException(500, '저장한 값을 풀지 못했습니다. 암호화 키 파일(private_key.php)이 바뀌었는지 확인해 주세요.');
        }
        return $p;
    }

    private const CHUNK = 1048576;

    /** 파일을 1MB씩 암호화해 씀 (정산서 원본 177). 조각 순서와 마지막인지도 묶어, 잘리거나 순서가 바뀌면 풀리지 않음 */
    public static function sealFile(string $from, string $to, string $for): void
    {
        $key = self::key(true);
        $in = fopen($from, 'rb');
        $out = fopen("$to.part", 'xb');
        $size = (int)filesize($from);
        $ok = $in && $out;
        for ($i = 0, $done = 0; $ok && ($i === 0 || $done < $size); $i++) {
            $plain = (string)stream_get_contents($in, self::CHUNK);
            $done += strlen($plain);
            $iv = random_bytes(12);
            $c = openssl_encrypt($plain, 'aes-256-gcm', $key, OPENSSL_RAW_DATA, $iv, $tag, "$for:$i:" . (int)($done >= $size));
            $ok = $c !== false && ($plain !== '' || $size === 0) && fwrite($out, $iv . $tag . $c) === strlen($c) + 28;
        }
        $ok = $out && fclose($out) && $ok && @chmod("$to.part", 0600) && rename("$to.part", $to);
        if (!$ok) {
            @unlink("$to.part");
            throw new HttpException(500, '파일을 저장하지 못했습니다. 서버 저장 공간이 부족한지 확인해 주세요.');
        }
    }

    /** sealFile 로 쓴 파일을 조각마다 풀어 돌려줌 @return \Generator<string> */
    public static function readFile(string $path, string $for): \Generator
    {
        $key = self::key(false);
        $in = @fopen($path, 'rb') ?: throw new HttpException(404, '보관한 파일이 없습니다.');
        $size = (int)filesize($path);
        for ($i = 0, $done = 0; $i === 0 || $done < $size; $i++) {
            $b = (string)stream_get_contents($in, self::CHUNK + 28);
            $done += strlen($b);
            $p = strlen($b) >= 28 ? openssl_decrypt(substr($b, 28), 'aes-256-gcm', $key, OPENSSL_RAW_DATA, substr($b, 0, 12), substr($b, 12, 16), "$for:$i:" . (int)($done >= $size)) : false;
            if ($p === false) {
                throw new HttpException(500, '보관한 파일을 풀지 못했습니다. 암호화 키 파일(private_key.php)이 바뀌었거나 파일이 손상되었는지 확인해 주세요.');
            }
            yield $p;
        }
        fclose($in);
    }

    /** 푼 내용을 바로 내보냄 */
    public static function openFile(string $path, string $for): void
    {
        foreach (self::readFile($path, $for) as $p) {
            echo $p;
        }
    }

    /** 키 파일이 있는지 먼저 확인 */
    public static function ready(): void
    {
        self::key(false);
    }

    /** 이 키로 암호화해 둔 값이 있는지 (직원 정보, 비품 쇼핑몰 패스워드 110, 배송 조회 인증키 112, 설치팀 계좌 147·주민번호 152, 계약서 카톡 설정·받을 번호 161, 거래처 계좌 166, 정산서 원본 177, 입출고비 주문의 연락처·주소) */
    private static function used(): bool
    {
        foreach (['SELECT 1 FROM partner_stamps LIMIT 1', 'SELECT 1 FROM staff_private WHERE rrn IS NOT NULL OR address IS NOT NULL LIMIT 1', 'SELECT 1 FROM staff_private WHERE account IS NOT NULL LIMIT 1', 'SELECT 1 FROM supply_options WHERE login_pw IS NOT NULL LIMIT 1', 'SELECT 1 FROM supply_tracker WHERE api_key IS NOT NULL LIMIT 1', 'SELECT 1 FROM crew_teams WHERE account IS NOT NULL LIMIT 1', 'SELECT 1 FROM partner_accounts WHERE account IS NOT NULL LIMIT 1', 'SELECT 1 FROM crew_teams WHERE rrn IS NOT NULL LIMIT 1', 'SELECT 1 FROM crew_talk_settings LIMIT 1', 'SELECT 1 FROM crew_contracts WHERE phone IS NOT NULL LIMIT 1', 'SELECT 1 FROM settlement_originals LIMIT 1', "SELECT 1 FROM partner_settlement_rows WHERE data LIKE '%\"priv\":\"v1:%' LIMIT 1"] as $sql) {
            try {
                if (Db::value($sql)) {
                    return true;
                }
            } catch (\PDOException $e) {
                // 092·110·112·130·147·161·166·177 전
            }
        }
        return false;
    }

    private static function key(bool $create): string
    {
        if (!is_file(self::KEY_FILE)) {
            // 이미 저장한 것이 있는데 새 키를 만들면 예전 값을 영영 못 풂
            if (!$create || self::used()) {
                throw new HttpException(500, '암호화 키 파일(app/config/private_key.php)이 없습니다. 보관해 둔 파일을 다시 올려 주세요.');
            }
            // 다 쓴 임시 파일을 이름만 붙임: 동시에 저장해도 키는 하나이고, 반만 쓴 파일이 읽히지 않음
            $tmp = self::KEY_FILE . '.' . bin2hex(random_bytes(6)) . '.php';
            $body = "<?php\n// 직원 주민등록번호·주소·계좌와 비품 쇼핑몰 패스워드 암호화 키. 지우거나 바꾸면 저장한 값을 다시 볼 수 없음. 다른 곳에 한 부 보관할 것\nreturn '" . base64_encode(random_bytes(32)) . "';\n";
            $ok = @file_put_contents($tmp, $body) === strlen($body) && @chmod($tmp, 0600);
            $made = $ok && (@link($tmp, self::KEY_FILE) || (!is_file(self::KEY_FILE) && @rename($tmp, self::KEY_FILE)));
            @unlink($tmp);
            if (!$made && !is_file(self::KEY_FILE)) {
                throw new HttpException(500, '암호화 키 파일을 만들지 못했습니다. 서버의 app/config 폴더에 쓰기 권한이 필요합니다. 입력한 값은 저장하지 않았습니다.');
            }
        }
        $key = base64_decode((string)(require self::KEY_FILE), true);
        if ($key === false || strlen($key) !== 32) {
            throw new HttpException(500, '암호화 키 파일(app/config/private_key.php)의 내용이 맞지 않습니다.');
        }
        return $key;
    }
}

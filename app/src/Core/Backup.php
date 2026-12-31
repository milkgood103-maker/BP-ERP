<?php
declare(strict_types=1);

namespace App\Core;

use PDO;

/**
 * DB 자동 백업 (12-29 종합 점검): 카페24 웹호스팅은 예약 실행이 없어, 직원 화면이 하루에 한 번 부르면 만듦.
 *  - erp_ 표를 통째로 storage/backups 에 SQL(gz)로. phpMyAdmin 이나 mysql 로 그대로 되돌릴 수 있음
 *  - 로그인 표시(api_tokens 등)는 표 모양만. 사진·정산서 원본 파일과 암호 키(private_key.php)·config.php 는 들어가지 않음
 *  - 같은 서버에 있으므로 대표가 가끔 내려받아 회사 PC에도 둘 것 (화면에서 7일마다 알림)
 */
class Backup
{
    public const KEEP = 14;
    /** 내용은 빼고 표 모양만 */
    private const EMPTY = ['api_tokens', 'login_guards', 'login_devices'];
    private const NAME = '/^erp-\d{8}-\d{6}-[0-9a-f]{16}\.sql\.gz$/';

    public static function dir(): string
    {
        $dir = rtrim((string)config('storage_path'), '/') . '/backups';
        if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
            throw new HttpException(500, '백업 폴더를 만들 수 없습니다. storage 폴더의 쓰기 권한을 확인하세요.');
        }
        if (!is_file("$dir/.htaccess")) {
            file_put_contents("$dir/.htaccess", "Require all denied\n");
        }
        return $dir;
    }

    /** @return array<int,array{name:string,at:string,size:int}> 새것부터 */
    public static function files(): array
    {
        $out = [];
        foreach (scandir(self::dir()) ?: [] as $f) {
            if (preg_match(self::NAME, $f)) {
                $d = \DateTime::createFromFormat('Ymd-His', substr($f, 4, 15));
                $out[] = ['name' => $f, 'at' => $d->format('Y-m-d H:i:s'), 'size' => (int)filesize(self::dir() . "/$f")];
            }
        }
        usort($out, fn($a, $b) => strcmp($b['at'], $a['at']));
        return $out;
    }

    /** 마지막 시도·실패 이유·내려받은 날 */
    public static function state(): array
    {
        $f = self::dir() . '/state.json';
        return is_file($f) ? (json_decode((string)file_get_contents($f), true) ?: []) : [];
    }

    private static function note(array $set): void
    {
        file_put_contents(self::dir() . '/state.json', json_encode($set + self::state(), JSON_UNESCAPED_UNICODE), LOCK_EX);
    }

    /** 오늘 백업이 없고, 실패했더라도 한 시간이 지났으면 만들 때 */
    public static function due(): bool
    {
        try {
            $last = self::files()[0]['at'] ?? '';
            return substr($last, 0, 10) !== date('Y-m-d') && (self::state()['tried'] ?? 0) < time() - 3600;
        } catch (\Throwable $e) {
            return false;
        }
    }

    /** @return ?array 만든 파일. 다른 요청이 만드는 중이거나 오늘 것이 이미 있으면 null */
    public static function run(bool $force = false): ?array
    {
        $lock = fopen(self::dir() . '/lock', 'c');
        if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) {
            return null;
        }
        try {
            if (!$force && !self::due()) {
                return null;
            }
            self::note(['tried' => time()]);
            ignore_user_abort(true);
            @set_time_limit(300);
            foreach (glob(self::dir() . '/*.part') ?: [] as $old) {
                @unlink($old);
            }
            $name = 'erp-' . date('Ymd-His') . '-' . bin2hex(random_bytes(8)) . '.sql.gz';
            $path = self::dir() . "/$name";
            try {
                self::dump("$path.part");
                if (!rename("$path.part", $path)) {
                    throw new \RuntimeException('파일 이름을 바꾸지 못했습니다.');
                }
            } catch (\Throwable $e) {
                @unlink("$path.part");
                self::note(['error' => mb_substr($e->getMessage(), 0, 200), 'error_at' => date('Y-m-d H:i:s')]);
                throw $e;
            }
            self::note(['error' => null]);
            foreach (array_slice(self::files(), self::KEEP) as $f) {
                @unlink(self::dir() . '/' . $f['name']);
            }
            return self::files()[0];
        } finally {
            flock($lock, LOCK_UN);
            fclose($lock);
        }
    }

    /** 내려받을 파일의 자리. 이름 모양이 맞는 것만 */
    public static function path(string $name): string
    {
        if (!preg_match(self::NAME, $name) || !is_file(self::dir() . "/$name")) {
            throw new HttpException(404, '백업 파일이 없습니다.');
        }
        return self::dir() . "/$name";
    }

    public static function downloaded(): void
    {
        self::note(['downloaded' => date('Y-m-d H:i:s')]);
    }

    /** 저장하는 중에도 앞뒤가 맞게 한 시점의 내용으로(InnoDB snapshot), 줄을 하나씩 읽어 메모리를 적게 씀 */
    private static function dump(string $path): void
    {
        $c = config('db');
        $db = new PDO(sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $c['host'], (int)($c['port'] ?? 3306), $c['name']), $c['user'], $c['pass'], [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_NUM, PDO::ATTR_STRINGIFY_FETCHES => true,
        ]);
        $gz = gzopen($path, 'wb6');
        if (!$gz) {
            throw new \RuntimeException('백업 파일을 쓸 수 없습니다.');
        }
        $put = function (string $s) use ($gz): void {
            if (gzwrite($gz, $s) !== strlen($s)) {
                throw new \RuntimeException('백업을 쓰다가 멈췄습니다. 서버 용량을 확인하세요.');
            }
        };
        try {
            $db->exec("SET time_zone = '+09:00'");
            $db->exec('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ');
            $db->exec('START TRANSACTION WITH CONSISTENT SNAPSHOT');
            $put('-- BP프렌즈 ERP 백업 ' . date('Y-m-d H:i:s') . "\n-- 되돌리면 지금 내용이 이 때의 내용으로 바뀝니다. 되돌리기 전에 먼저 지금 것을 백업하세요.\nSET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS = 0;\nSET SQL_MODE = 'NO_AUTO_VALUE_ON_ZERO';\nSET time_zone = '+09:00';\n");
            $prefix = (string)config('table_prefix', '');
            $have = $db->query("SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'")->fetchAll(PDO::FETCH_COLUMN, 0);
            $names = Db::tables();
            sort($names);
            foreach ($names as $t) {
                if (!in_array($prefix . $t, $have, true)) {
                    continue;
                }
                $q = '`' . str_replace('`', '``', $prefix . $t) . '`';
                $put("\nDROP TABLE IF EXISTS $q;\n" . $db->query("SHOW CREATE TABLE $q")->fetch()[1] . ";\n");
                if (in_array($t, self::EMPTY, true)) {
                    continue;
                }
                $cols = [];
                foreach ($db->query("SHOW COLUMNS FROM $q")->fetchAll(PDO::FETCH_ASSOC) as $col) {
                    if (!preg_match('/VIRTUAL|STORED|PERSISTENT|GENERATED/i', $col['Extra'] ?? '') || stripos($col['Extra'], 'DEFAULT_GENERATED') !== false) {
                        $cols[] = '`' . $col['Field'] . '`';
                    }
                }
                $list = implode(',', $cols);
                $db->setAttribute(PDO::MYSQL_ATTR_USE_BUFFERED_QUERY, false);
                $st = $db->query("SELECT $list FROM $q");
                $buf = '';
                while ($row = $st->fetch()) {
                    $v = '(' . implode(',', array_map(fn($x) => $x === null ? 'NULL' : (preg_match('//u', $x) && strpos($x, "\0") === false ? $db->quote($x) : '0x' . bin2hex($x)), $row)) . ')';
                    if ($buf !== '' && strlen($buf) + strlen($v) > 500000) {
                        $put("INSERT INTO $q ($list) VALUES\n$buf;\n");
                        $buf = '';
                    }
                    $buf .= ($buf === '' ? '' : ",\n") . $v;
                }
                $st->closeCursor();
                $db->setAttribute(PDO::MYSQL_ATTR_USE_BUFFERED_QUERY, true);
                if ($buf !== '') {
                    $put("INSERT INTO $q ($list) VALUES\n$buf;\n");
                }
            }
            $put("\nSET FOREIGN_KEY_CHECKS = 1;\n-- 끝까지 저장됨\n");
            $db->exec('COMMIT');
        } finally {
            $closed = gzclose($gz);
        }
        if (!$closed) {
            throw new \RuntimeException('백업 파일을 닫지 못했습니다. 서버 용량을 확인하세요.');
        }
    }
}

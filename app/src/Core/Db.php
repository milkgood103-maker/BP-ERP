<?php
declare(strict_types=1);

namespace App\Core;

use PDO;

class Db
{
    private static ?PDO $pdo = null;

    public static function pdo(): PDO
    {
        if (self::$pdo === null) {
            $c = config('db');
            $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $c['host'], (int)($c['port'] ?? 3306), $c['name']);
            self::$pdo = new PDO($dsn, $c['user'], $c['pass'], [
                PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                PDO::ATTR_EMULATE_PREPARES => false,
            ]);
            self::$pdo->exec("SET time_zone = '+09:00'");
        }
        return self::$pdo;
    }

    private static ?array $tables = null;

    /**
     * config 'table_prefix'(예: 'erp_')를 테이블 이름과 fk_ 제약 이름 앞에 붙입니다.
     * 같은 DB에 기존 프로그램 테이블이 있어도 겹치지 않게 하기 위함.
     * 테이블 목록은 migrations/*.sql 의 CREATE TABLE 에서 자동으로 읽으므로 새 테이블도 따로 등록할 필요가 없습니다.
     * 따옴표('…', "…", `…`) 안의 글자와 "별칭.컬럼" 은 바꾸지 않습니다.
     */
    public static function prefix(string $sql): string
    {
        $p = (string)config('table_prefix', '');
        if ($p === '') {
            return $sql;
        }
        $names = array_map(fn($t) => preg_quote($t, '/'), self::tables());
        $re = '/(?<![\w.`])(' . implode('|', $names) . ')\b|(?<![\w`])(fk_\w+)/';
        $parts = preg_split('/(\'(?:[^\'\\\\]|\\\\.|\'\')*\'|"(?:[^"\\\\]|\\\\.)*"|`[^`]*`)/s', $sql, -1, PREG_SPLIT_DELIM_CAPTURE);
        foreach ($parts as $i => $part) {
            if ($i % 2 === 0) {
                $parts[$i] = preg_replace($re, $p . '$1$2', $part);
            }
        }
        return implode('', $parts);
    }

    /** @return string[] 접두어를 붙일 테이블 이름 (긴 이름 먼저) */
    public static function tables(): array
    {
        if (self::$tables === null) {
            $t = ['migrations'];
            foreach (glob(Migrator::dir() . '/*.sql') ?: [] as $f) {
                preg_match_all('/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?`?(\w+)`?/i', (string)file_get_contents($f), $m);
                $t = array_merge($t, $m[1]);
            }
            $t = array_unique($t);
            usort($t, fn($a, $b) => strlen($b) - strlen($a));
            self::$tables = $t;
        }
        return self::$tables;
    }

    public static function query(string $sql, array $params = []): \PDOStatement
    {
        $st = self::pdo()->prepare(self::prefix($sql));
        $st->execute($params);
        return $st;
    }

    public static function all(string $sql, array $params = []): array
    {
        return self::query($sql, $params)->fetchAll();
    }

    public static function one(string $sql, array $params = []): ?array
    {
        $row = self::query($sql, $params)->fetch();
        return $row === false ? null : $row;
    }

    public static function value(string $sql, array $params = [])
    {
        $v = self::query($sql, $params)->fetchColumn();
        return $v === false ? null : $v;
    }

    public static function insert(string $table, array $data): int
    {
        $cols = array_keys($data);
        $sql = sprintf(
            'INSERT INTO %s (%s) VALUES (%s)',
            $table,
            implode(',', array_map(fn($c) => "`$c`", $cols)),
            implode(',', array_map(fn($c) => ":$c", $cols))
        );
        self::query($sql, $data);
        return (int)self::pdo()->lastInsertId();
    }

    public static function update(string $table, array $data, int $id): void
    {
        if (!$data) {
            return;
        }
        $set = implode(',', array_map(fn($c) => "`$c` = :$c", array_keys($data)));
        $data['__id'] = $id;
        self::query("UPDATE $table SET $set WHERE id = :__id", $data);
    }

    /** @param int $tries 다른 저장과 겹쳐 DB가 물린 것(1213·1205)이면 이만큼까지 다시 함. $fn 이 여러 번 불려도 되는 것만 */
    public static function transaction(callable $fn, int $tries = 1)
    {
        $pdo = self::pdo();
        if ($pdo->inTransaction()) { // 이미 묶여 있으면 바깥 것에 함께 묶음 (하나라도 실패하면 바깥에서 모두 되돌림)
            return $fn();
        }
        $pdo->beginTransaction();
        try {
            $result = $fn();
            $pdo->commit();
            return $result;
        } catch (\Throwable $e) {
            $pdo->rollBack();
            if ($tries > 1 && $e instanceof \PDOException && in_array($e->errorInfo[1] ?? 0, [1213, 1205], true)) {
                usleep(random_int(20000, 120000));
                return self::transaction($fn, $tries - 1);
            }
            throw $e;
        }
    }

    /** 저장했을 때의 결과만 미리 보기: 실행한 뒤 늘 되돌리고 결과를 돌려줌 */
    public static function dry(callable $fn)
    {
        $pdo = self::pdo();
        $pdo->beginTransaction();
        try {
            return $fn();
        } finally {
            $pdo->rollBack();
        }
    }
}

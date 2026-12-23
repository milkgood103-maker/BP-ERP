<?php
declare(strict_types=1);

namespace App\Core;

/** database/migrations/*.sql 을 번호 순서대로 한 번씩 실행 */
class Migrator
{
    public static function dir(): string
    {
        foreach ([APP_ROOT . '/../database/migrations', APP_ROOT . '/database/migrations'] as $d) {
            if (is_dir($d)) {
                return $d;
            }
        }
        throw new \RuntimeException('migrations 폴더를 찾을 수 없습니다.');
    }

    /** @return string[] 이번에 실행한 파일 */
    public static function run(): array
    {
        $pdo = Db::pdo();
        $prefix = (string)config('table_prefix', '');
        $hasLog = (bool)$pdo->query("SHOW TABLES LIKE " . $pdo->quote(addcslashes($prefix . 'migrations', '_%')))->fetchColumn();
        if (!$hasLog) {
            // 첫 설치: 같은 이름의 테이블이 이미 있으면 다른 프로그램 것일 수 있으므로 건드리지 않고 중단
            $exists = [];
            foreach (Db::tables() as $t) {
                if ($pdo->query("SHOW TABLES LIKE " . $pdo->quote(addcslashes($prefix . $t, '_%')))->fetchColumn()) {
                    $exists[] = $prefix . $t;
                }
            }
            if ($exists) {
                throw new \RuntimeException('첫 설치인데 같은 이름의 테이블이 이미 있어 중단했습니다: ' . implode(', ', $exists)
                    . ' (config.php 의 table_prefix 를 확인하세요)');
            }
        }
        $pdo->exec(Db::prefix('CREATE TABLE IF NOT EXISTS migrations (name VARCHAR(100) PRIMARY KEY, ran_at DATETIME NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4'));
        $done = array_column(Db::all('SELECT name FROM migrations'), 'name');
        $files = glob(self::dir() . '/*.sql');
        sort($files);
        $ran = [];
        foreach ($files as $f) {
            $name = basename($f);
            if (in_array($name, $done, true)) {
                continue;
            }
            foreach (self::statements((string)file_get_contents($f)) as $sql) {
                $pdo->exec(Db::prefix($sql));
            }
            Db::insert('migrations', ['name' => $name, 'ran_at' => date('Y-m-d H:i:s')]);
            $ran[] = $name;
        }
        return $ran;
    }

    private static function statements(string $sql): array
    {
        $sql = preg_replace('/^\s*--.*$/m', '', $sql);
        return array_values(array_filter(array_map('trim', explode(';', $sql))));
    }

    public static function createAdmin(string $loginId, string $password, string $name): void
    {
        if (Db::value("SELECT id FROM users WHERE role = 'head' LIMIT 1")) {
            throw new \RuntimeException('센터장 계정이 이미 있습니다.');
        }
        Db::insert('users', [
            'login_id' => $loginId,
            'password_hash' => password_hash($password, PASSWORD_DEFAULT),
            'name' => $name,
            'role' => 'head',
        ]);
    }
}

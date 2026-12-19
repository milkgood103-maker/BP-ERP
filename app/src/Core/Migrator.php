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
        $pdo->exec('CREATE TABLE IF NOT EXISTS migrations (name VARCHAR(100) PRIMARY KEY, ran_at DATETIME NOT NULL) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4');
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
                $pdo->exec($sql);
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
        if (Db::value("SELECT id FROM users WHERE role = 'ceo' LIMIT 1")) {
            throw new \RuntimeException('대표 계정이 이미 있습니다.');
        }
        Db::insert('users', [
            'login_id' => $loginId,
            'password_hash' => password_hash($password, PASSWORD_DEFAULT),
            'name' => $name,
            'role' => 'ceo',
        ]);
    }
}

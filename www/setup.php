<?php
/**
 * 첫 설치 / 업데이트 후 DB 테이블 갱신 (카페24는 SSH가 없을 수 있어 웹으로 실행)
 * config.php 의 setup_key 가 비어 있으면 동작하지 않습니다. 사용 후 setup_key 를 다시 비우세요.
 */
declare(strict_types=1);
$appDir = is_dir(__DIR__ . '/../app') ? __DIR__ . '/../app' : __DIR__ . '/app';
require $appDir . '/bootstrap.php';

use App\Core\Db;
use App\Core\Migrator;

header('Content-Type: text/html; charset=utf-8');
$key = (string)config('setup_key', '');
$given = (string)($_POST['key'] ?? '');
$msg = [];
if ($key === '' || $key[0] === '[') {
    http_response_code(403);
    exit($key === '' ? '설치 모드가 꺼져 있습니다. (config.php 의 setup_key)' : 'config.php 의 [설치 키] 를 원하는 값으로 바꿔 주세요.');
}
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    if (!hash_equals($key, $given)) {
        http_response_code(403);
        exit('설치 키가 맞지 않습니다.');
    }
    try {
        $ran = Migrator::run();
        $msg[] = $ran ? '테이블 생성/갱신: ' . implode(', ', $ran) : 'DB는 최신 상태입니다.';
        if (!empty($_POST['admin_id']) && !Db::value("SELECT id FROM users WHERE role='ceo' LIMIT 1")) {
            if (mb_strlen((string)$_POST['admin_pw']) < 8) {
                throw new RuntimeException('비밀번호는 8자 이상');
            }
            Migrator::createAdmin((string)$_POST['admin_id'], (string)$_POST['admin_pw'], (string)($_POST['admin_name'] ?: '대표'));
            $msg[] = '대표 계정을 만들었습니다: ' . htmlspecialchars((string)$_POST['admin_id']);
        }
    } catch (Throwable $e) {
        $msg[] = '오류: ' . htmlspecialchars($e->getMessage());
    }
}
?><!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>BP프렌즈 ERP 설치</title>
<body style="font-family:sans-serif;max-width:480px;margin:40px auto;padding:0 16px">
<h1 style="color:#0B2F6B">BP프렌즈 ERP 설치</h1>
<?php foreach ($msg as $m) echo '<p style="padding:10px;background:#EEF3FF;border-radius:8px">' . $m . '</p>'; ?>
<form method="post" style="display:flex;flex-direction:column;gap:10px">
<label>설치 키 <input name="key" type="password" required style="width:100%"></label>
<fieldset><legend>첫 대표 계정 (처음 한 번만)</legend>
<label>아이디 <input name="admin_id" style="width:100%"></label>
<label>비밀번호(8자 이상) <input name="admin_pw" type="password" style="width:100%"></label>
<label>이름 <input name="admin_name" style="width:100%"></label>
</fieldset>
<button style="padding:10px;background:#0B2F6B;color:#fff;border:0;border-radius:8px">실행</button>
</form>
<p style="color:#C2410C">끝나면 config.php 의 setup_key 를 '' 로 비워 주세요.</p>
</body></html>

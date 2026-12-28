<?php
/**
 * 첫 설치 / 업데이트 후 DB 테이블 갱신 (카페24는 SSH가 없을 수 있어 웹으로 실행)
 * 설치 키는 app/config/setup.key 파일에 적습니다. 파일이 없으면 동작하지 않고,
 * 설치가 끝나면 이 화면이 setup.key 를 지웁니다. (업데이트 때 다시 만들어 올리면 됩니다)
 */
declare(strict_types=1);
header('Content-Type: text/html; charset=utf-8');
if (PHP_VERSION_ID < 80000) {
    http_response_code(500);
    exit('PHP 8.0 이상이 필요합니다. 현재 ' . PHP_VERSION . ' — 카페24 관리 화면에서 PHP 버전을 8.x 로 바꿔 주세요.');
}
$appDir = null;
foreach ([__DIR__ . '/app', __DIR__ . '/../app'] as $d) {
    if (is_file($d . '/bootstrap.php')) {
        $appDir = $d;
        break;
    }
}
if ($appDir === null) {
    http_response_code(500);
    exit('app 폴더를 찾을 수 없습니다. (oms/app 에 올렸는지 확인)');
}
require $appDir . '/bootstrap.php';

use App\Core\Db;
use App\Core\Migrator;

$keyFile = APP_ROOT . '/config/setup.key';
$key = (string)config('setup_key', '');
$given = (string)($_POST['key'] ?? '');
$msg = [];
$done = false;
$storage = (string)config('storage_path', '');
$storageOk = $storage !== '' && is_dir($storage) && is_writable($storage);
if ($key === '' || $key[0] === '[') {
    http_response_code(403);
    exit($key === '' ? '설치 모드가 꺼져 있습니다. app/config/setup.key 파일에 설치 키를 적어 올리면 켜집니다.' : 'setup.key 의 [설치 키] 를 원하는 값으로 바꿔 주세요.');
}
if ($_SERVER['REQUEST_METHOD'] === 'POST') {
    if (!hash_equals($key, $given)) {
        http_response_code(403);
        exit('설치 키가 맞지 않습니다.');
    }
    try {
        $ran = Migrator::run();
        $msg[] = $ran ? '테이블 생성/갱신: ' . implode(', ', $ran) : 'DB는 최신 상태입니다.';
        if (!empty($_POST['admin_id']) && !Db::value("SELECT id FROM users WHERE role='head' LIMIT 1")) {
            if (App\Core\Password::error((string)$_POST['admin_pw'])) {
                throw new RuntimeException(App\Core\Password::RULE);
            }
            Migrator::createAdmin((string)$_POST['admin_id'], (string)$_POST['admin_pw'], (string)($_POST['admin_name'] ?: '센터장'));
            $msg[] = '센터장 계정을 만들었습니다: ' . htmlspecialchars((string)$_POST['admin_id']);
        }
        // 센터장 비밀번호 재설정 (로그인 비밀번호를 잊었을 때)
        if (!empty($_POST['reset_pw'])) {
            if (App\Core\Password::error((string)$_POST['reset_pw'])) {
                throw new RuntimeException(App\Core\Password::RULE);
            }
            $head = Db::one("SELECT id, login_id FROM users WHERE role='head' ORDER BY id LIMIT 1");
            if (!$head) {
                throw new RuntimeException('센터장 계정이 없습니다. 위의 첫 센터장 계정 칸으로 만드세요.');
            }
            Db::update('users', ['password_hash' => password_hash((string)$_POST['reset_pw'], PASSWORD_DEFAULT), 'active' => 1], (int)$head['id']);
            Db::query('DELETE FROM api_tokens WHERE user_id = ?', [$head['id']]);
            $msg[] = '센터장 계정 비밀번호를 바꿨습니다. 로그인 아이디: <b>' . htmlspecialchars((string)$head['login_id']) . '</b>';
        }
        // 센터장 계정까지 있으면 설치 완료 → 설치 키 파일 삭제 (아무나 다시 실행하지 못하게)
        if (Db::value("SELECT id FROM users WHERE role='head' LIMIT 1")) {
            $msg[] = (is_file($keyFile) && @unlink($keyFile))
                ? '설치 완료. 설치 키 파일(setup.key)을 지웠습니다.'
                : '설치 완료. <b style="color:#C2410C">app/config/setup.key 를 직접 지워 주세요.</b>';
            $done = true;
        }
    } catch (Throwable $e) {
        $msg[] = '오류: ' . htmlspecialchars($e->getMessage());
    }
}
?><!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>BP프렌즈 OMS 설치</title>
<body style="font-family:sans-serif;max-width:480px;margin:40px auto;padding:0 16px">
<h1 style="color:#0B2F6B">BP프렌즈 OMS 설치</h1>
<p style="padding:10px;border-radius:8px;background:<?= $storageOk ? '#ECFDF3' : '#FFF4ED' ?>">
PHP <?= htmlspecialchars(PHP_VERSION) ?> · 테이블 접두어 <b><?= htmlspecialchars((string)config('table_prefix', '') ?: '(없음)') ?></b><br>
업로드 폴더: <?= $storageOk ? '쓰기 가능' : '<b style="color:#C2410C">없거나 쓸 수 없음</b> — ' . htmlspecialchars($storage ?: '(storage_path 미설정)') . ' 폴더를 만들고 권한을 707 로 바꿔 주세요.' ?>
</p>
<?php foreach ($msg as $m) echo '<p style="padding:10px;background:#EEF3FF;border-radius:8px">' . $m . '</p>'; ?>
<form method="post" style="display:flex;flex-direction:column;gap:10px">
<label>설치 키 <input name="key" type="password" required style="width:100%"></label>
<fieldset><legend>첫 센터장 계정 (처음 한 번만)</legend>
<label>아이디 <input name="admin_id" style="width:100%"></label>
<label>비밀번호(영문·숫자·특수기호 8자 이상) <input name="admin_pw" type="password" style="width:100%"></label>
<label>이름 <input name="admin_name" style="width:100%"></label>
</fieldset>
<fieldset><legend>센터장 비밀번호 재설정 (잊었을 때만)</legend>
<label>새 비밀번호(영문·숫자·특수기호 8자 이상) <input name="reset_pw" type="password" autocomplete="new-password" style="width:100%"></label>
</fieldset>
<button style="padding:10px;background:#0B2F6B;color:#fff;border:0;border-radius:8px">실행</button>
</form>
<?php if ($done): ?><p><a href="./">BP프렌즈 OMS 로그인 화면으로 →</a></p><?php endif; ?>
</body></html>

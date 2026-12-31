<?php
use App\Modules\Core\AuthController;
use App\Modules\Core\CenterController;
use App\Modules\Core\SignupController;
use App\Modules\Core\StaffController;
use App\Modules\Core\UserController;

/** @var App\Core\Router $router */
$router->add('POST', '/auth/login', [AuthController::class, 'login'], 'public');
// 128KB가 넘는 요청은 화면이 나눠 보냄 (Parts)
$router->add('POST', '/parts', function (App\Core\Request $req): array {
    // 가입만 하면 누구나 로그인되므로(임시직) 회사 직원과 사진을 올리는 협력사만: 아무나 조각으로 서버 용량을 채우지 못하게
    if (!App\Core\Auth::isInternal() && !App\Core\Auth::can('transport.attachment.upload')) {
        throw new App\Core\HttpException(403, '권한이 없습니다.');
    }
    App\Core\Parts::put('u' . App\Core\Auth::id(), (string)$req->query('id', ''), (int)$req->query('n', -1), (string)file_get_contents('php://input'));
    return ['ok' => true];
});
$router->add('POST', '/auth/logout', [AuthController::class, 'logout']);
$router->add('GET', '/auth/me', [AuthController::class, 'me']);
$router->add('POST', '/auth/password', [AuthController::class, 'changePassword']);
$router->add('GET', '/auth/signature', [AuthController::class, 'signature']);
$router->add('PUT', '/auth/signature', [AuthController::class, 'saveSignature']);

$router->add('GET', '/users', [UserController::class, 'index'], 'users.manage');
$router->add('POST', '/users', [UserController::class, 'store'], 'users.manage');
$router->add('PUT', '/users/{id}', [UserController::class, 'update'], 'users.manage');
$router->add('POST', '/users/{id}/unlock', [UserController::class, 'unlock'], 'users.manage');

// 직원 등록: 가입 전 직원도 등록하고 가입 승인 때 연결
$router->add('GET', '/staff', [StaffController::class, 'index'], 'users.manage');
$router->add('POST', '/staff', [StaffController::class, 'store'], 'users.manage');
$router->add('PUT', '/staff/company', [StaffController::class, 'company'], 'users.manage');
$router->add('PUT', '/staff/{id}', [StaffController::class, 'update'], 'users.manage');
$router->add('DELETE', '/staff/{id}', [StaffController::class, 'destroy'], 'users.manage');
$router->add('GET', '/staff/{id}/photos', [StaffController::class, 'photos'], 'users.manage');
$router->add('POST', '/staff/{id}/photos', [StaffController::class, 'addPhoto'], 'users.manage');
$router->add('GET', '/staff/{id}/photos/zip', [StaffController::class, 'photoZip'], 'users.manage');
$router->add('GET', '/staff-photos/{id}', [StaffController::class, 'photo'], 'users.manage');
$router->add('DELETE', '/staff-photos/{id}', [StaffController::class, 'deletePhoto'], 'users.manage');

// 앱 회원가입: 신청은 누구나, 승인은 사용자 관리 권한(대표·수석)
$router->add('POST', '/signup', [SignupController::class, 'store'], 'public');
$router->add('GET', '/signup/companies', [SignupController::class, 'companies'], 'users.manage');
$router->add('PUT', '/signup/companies', [SignupController::class, 'saveCompanies'], 'users.manage');
$router->add('GET', '/signups', [SignupController::class, 'index'], 'users.manage');
$router->add('POST', '/signups/{id}/link', [SignupController::class, 'link'], 'users.manage');
$router->add('POST', '/signups/{id}/block', [SignupController::class, 'block'], 'users.manage');
$router->add('POST', '/signups/{id}/allow', [SignupController::class, 'allow'], 'users.manage');
$router->add('POST', '/signups/{id}/release', [SignupController::class, 'release'], 'users.manage');

$router->add('GET', '/centers', [CenterController::class, 'index'], 'master.view');
$router->add('POST', '/centers', [CenterController::class, 'store'], 'master.edit');
$router->add('POST', '/centers/import', [CenterController::class, 'import'], 'master.edit');
$router->add('POST', '/centers/fill-alt', [CenterController::class, 'fillAlt'], 'master.edit');
$router->add('PUT', '/centers/{id}', [CenterController::class, 'update'], 'master.edit');
$router->add('GET', '/centers/{id}/photos', [CenterController::class, 'photos'], 'master.view');
$router->add('POST', '/centers/{id}/photos', [CenterController::class, 'addPhoto'], 'master.edit');
$router->add('GET', '/centers/{id}/photos/zip', [CenterController::class, 'photoZip'], 'master.view');
$router->add('GET', '/center-photos/{id}', [CenterController::class, 'photo'], 'master.view');
$router->add('DELETE', '/center-photos/{id}', [CenterController::class, 'deletePhoto'], 'master.edit');

// 화면에서 쓰는 공개 설정 (비밀값 없음)
$router->add('GET', '/config', function () {
    return [
        'company' => 'BP프렌즈',
        'kakao_js_key' => (string)config('kakao_js_key', ''),
        'sms_enabled' => \App\Core\Sms\SmsSender::enabled(),
    ];
}, 'public');

// 메뉴 숫자 알림을 한 번에 (12-28: 1분마다 세 번 묻던 것을 하나로). 볼 수 없는 것은 null
$router->add('GET', '/alerts', function (App\Core\Request $req): array {
    $can = fn(string $p) => App\Core\Auth::can($p);
    return [
        'submissions' => App\Core\Auth::isInternal() && $can('transport.dispatch.edit') ? (new App\Modules\Transport\MessageController())->pendingSubmissions($req)['items'] : null,
        'overtime' => in_array(App\Core\Auth::user()['role'], ['ceo', 'lead'], true) ? (new App\Modules\Attendance\OvertimeController())->count($req) : null,
        'supplies' => $can('supply.request') ? (new App\Modules\Supply\SupplyController())->count($req) : null,
        // 켜 둔 PC 화면이 새 버전이 나온 것을 알게 (12-29). index.html 은 늘 맨 마지막에 올리므로 이 번호가 바뀌면 다 올라간 것
        'version' => preg_match('/app\.js\?v=(\d+)/', (string)@file_get_contents(dirname((string)$_SERVER['SCRIPT_FILENAME'], 2) . '/index.html'), $m) ? $m[1] : null,
        'backup' => App\Core\Auth::isInternal() && App\Core\Backup::due(),
        'backup_pc' => App\Core\Auth::user()['role'] === 'ceo' && App\Modules\Core\BackupController::pcDue(),
    ];
});

// DB 백업: 하루 한 번 화면이 뒤에서 부름(tick), 목록·내려받기는 대표만 (컨트롤러에서 확인)
$router->add('GET', '/backups', [\App\Modules\Core\BackupController::class, 'index']);
$router->add('POST', '/backups', [\App\Modules\Core\BackupController::class, 'store']);
$router->add('POST', '/backups/tick', [\App\Modules\Core\BackupController::class, 'tick']);
$router->add('GET', '/backups/file', [\App\Modules\Core\BackupController::class, 'download']);

// 권한 관리: 대표만 수정 (컨트롤러에서 확인)
$router->add('PUT', '/permissions', [\App\Modules\Core\PermissionController::class, 'save'], 'users.manage');

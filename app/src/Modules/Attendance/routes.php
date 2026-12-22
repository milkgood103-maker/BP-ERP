<?php
use App\Modules\Attendance\AttendanceController;
use App\Modules\Attendance\PunchController;

/** @var App\Core\Router $router */
$router->add('GET', '/attendance', [AttendanceController::class, 'index'], 'attendance.view');
$router->add('GET', '/attendance/settings', [AttendanceController::class, 'settings'], 'attendance.edit');
$router->add('PUT', '/attendance/settings', [AttendanceController::class, 'saveSettings'], 'attendance.edit');
$router->add('POST', '/attendance/key', [AttendanceController::class, 'newKey'], 'attendance.edit');
$router->add('DELETE', '/attendance/key', [AttendanceController::class, 'dropKey'], 'attendance.edit');
$router->add('POST', '/attendance/upload', [AttendanceController::class, 'upload'], 'attendance.edit');
// 구글 시트의 Apps Script 가 보냄: 로그인 대신 연결 키로 확인
$router->add('POST', '/attendance/push', [AttendanceController::class, 'push'], 'public');

// 앱에서 출퇴근 찍기: 로그인한 직원 본인 것만 (컨트롤러에서 외부 계정은 막음)
$router->add('GET', '/attendance/me', [PunchController::class, 'me']);
$router->add('POST', '/attendance/consent', [PunchController::class, 'consent']);
$router->add('POST', '/attendance/punch', [PunchController::class, 'punch']);
$router->add('POST', '/attendance/punch/{id}/reason', [PunchController::class, 'reason']);
$router->add('GET', '/attendance/requests', [PunchController::class, 'requests'], 'attendance.edit');
$router->add('POST', '/attendance/requests/{id}', [PunchController::class, 'decide'], 'attendance.edit');
$router->add('GET', '/attendance/sites', [PunchController::class, 'sites'], 'attendance.edit');
$router->add('POST', '/attendance/sites', [PunchController::class, 'saveSite'], 'attendance.edit');
$router->add('PUT', '/attendance/sites/rule', [PunchController::class, 'saveRule'], 'attendance.edit');
$router->add('PUT', '/attendance/sites/{id}', [PunchController::class, 'saveSite'], 'attendance.edit');

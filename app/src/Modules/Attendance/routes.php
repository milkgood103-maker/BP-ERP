<?php
use App\Modules\Attendance\AttendanceController;

/** @var App\Core\Router $router */
$router->add('GET', '/attendance', [AttendanceController::class, 'index'], 'attendance.view');
$router->add('GET', '/attendance/settings', [AttendanceController::class, 'settings'], 'attendance.edit');
$router->add('PUT', '/attendance/settings', [AttendanceController::class, 'saveSettings'], 'attendance.edit');
$router->add('POST', '/attendance/key', [AttendanceController::class, 'newKey'], 'attendance.edit');
$router->add('DELETE', '/attendance/key', [AttendanceController::class, 'dropKey'], 'attendance.edit');
$router->add('POST', '/attendance/upload', [AttendanceController::class, 'upload'], 'attendance.edit');
// 구글 시트의 Apps Script 가 보냄: 로그인 대신 연결 키로 확인
$router->add('POST', '/attendance/push', [AttendanceController::class, 'push'], 'public');

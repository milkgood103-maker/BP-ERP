<?php
use App\Modules\Attendance\AttendanceController;
use App\Modules\Attendance\LeaveController;
use App\Modules\Attendance\OvertimeController;
use App\Modules\Attendance\PunchController;

/** @var App\Core\Router $router */
$router->add('GET', '/attendance', [AttendanceController::class, 'index'], 'attendance.view');
$router->add('PUT', '/attendance/days', [AttendanceController::class, 'saveDays'], 'attendance.edit');
$router->add('PUT', '/attendance/hours', [AttendanceController::class, 'saveHours'], 'attendance.edit');
$router->add('GET', '/attendance/assign', [AttendanceController::class, 'assigned'], 'attendance.edit');
$router->add('PUT', '/attendance/assign', [AttendanceController::class, 'assign'], 'attendance.edit');
$router->add('GET', '/attendance/usage', [AttendanceController::class, 'usage'], 'attendance.view');
$router->add('PUT', '/attendance/usage', [AttendanceController::class, 'saveUsage'], 'attendance.edit');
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
$router->add('POST', '/attendance/consent/point', [PunchController::class, 'consentPoint']);
$router->add('POST', '/attendance/punch', [PunchController::class, 'punch']);
$router->add('POST', '/attendance/punch/{id}/reason', [PunchController::class, 'reason']);
$router->add('GET', '/attendance/requests', [PunchController::class, 'requests'], 'attendance.edit');
$router->add('POST', '/attendance/requests/{id}', [PunchController::class, 'decide'], 'attendance.edit');
$router->add('GET', '/attendance/sites', [PunchController::class, 'sites'], 'attendance.edit');
$router->add('GET', '/attendance/shifts', [PunchController::class, 'shifts'], 'attendance.edit');
$router->add('PUT', '/attendance/shifts', [PunchController::class, 'saveShifts'], 'attendance.edit');
$router->add('POST', '/attendance/sites', [PunchController::class, 'saveSite'], 'attendance.edit');
$router->add('PUT', '/attendance/sites/rule', [PunchController::class, 'saveRule'], 'attendance.edit');
$router->add('PUT', '/attendance/sites/{id}', [PunchController::class, 'saveSite'], 'attendance.edit');

// 연차·휴가 신청: 본인 것은 누구나, 승인·날수 고치기는 수석·대표 (컨트롤러에서 확인)
$router->add('GET', '/attendance/leave', [LeaveController::class, 'index']);
$router->add('POST', '/attendance/leave', [LeaveController::class, 'create']);
$router->add('POST', '/attendance/leave/adjust', [LeaveController::class, 'adjust']);
$router->add('DELETE', '/attendance/leave/adjust/{id}', [LeaveController::class, 'dropAdjust']);
$router->add('POST', '/attendance/leave/{id}', [LeaveController::class, 'decide']);

// 추가 근무·휴일 근무 신청: 본인 것은 누구나, 승인은 수석·대표 (컨트롤러에서 확인)
$router->add('GET', '/attendance/overtime', [OvertimeController::class, 'index']);
$router->add('GET', '/attendance/overtime/count', [OvertimeController::class, 'count']);
$router->add('POST', '/attendance/overtime', [OvertimeController::class, 'create']);
$router->add('PUT', '/attendance/overtime/start', [OvertimeController::class, 'saveStart'], 'attendance.edit');
$router->add('POST', '/attendance/overtime/{id}', [OvertimeController::class, 'decide']);

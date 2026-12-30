<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

/**
 * 협력사 입력 링크 (로그인 없음, 링크 토큰으로만 접근)
 * 협력사가 차량번호·기사명·기사 연락처·비고·안내 단가를 입력 → 배차에 바로 반영
 * → 직원 화면에 "협력사 입력 도착" 알림 → 직원이 고객사 단톡방에 공유
 */
class PublicLinkController
{
    public function show(Request $req): array
    {
        [$link, $d] = $this->load($req->param('token'));
        return [
            'carrier_name' => PartnerController::official('carrier', $link['carrier_id'], $link['carrier_name']),
            'expires_at' => $link['expires_at'],
            'submitted_at' => $link['submitted_at'],
            'dispatch' => [
                'dispatch_no' => $d['dispatch_no'],
                'load_at' => $d['load_at'],
                'load_now' => (int)($d['load_now'] ?? 0),
                'unload_now' => (int)($d['unload_now'] ?? 0),
                'origin' => $d['origin'],
                'origin_address' => $d['origin_address'],
                'waypoint_addresses' => DispatchController::waypointAddresses($d['waypoints'] ?? '', $d['waypoint_addresses'] ?? ''),
                'destination_address' => $d['destination_address'],
                // 일회성 장소의 현장 담당자·연락처 (모두에게 보임, 12-21 사용자 결정)
                'origin_contact' => DispatchController::contactText($d['origin_contact_name'] ?? null, $d['origin_contact_phone'] ?? null),
                'destination_contact' => DispatchController::contactText($d['destination_contact_name'] ?? null, $d['destination_contact_phone'] ?? null),
                'waypoint_contacts' => array_map(fn($c) => DispatchController::contactText($c['name'], $c['phone']), DispatchController::waypointContacts($d['waypoints'] ?? '', $d['waypoint_contacts'] ?? '')),
                'waypoints' => DispatchController::waypointList($d['waypoints'] ?? ''),
                'destination' => $d['destination'],
                'requested_arrival_at' => $d['requested_arrival_at'],
                'vehicle_type' => $d['vehicle_type'],
                'body_type' => $d['body_type'],
                'pallets' => $d['pallets'],
                'handling' => $d['handling'],
                'distance_km' => $d['distance_km'],
            ],
            // 이미 입력한 값이 있으면 다시 보여 줌 (수정 가능)
            'values' => $link['submitted_at'] ? [
                'driver_name' => $d['driver_name'],
                'driver_phone' => $d['driver_phone'],
                'plate_no' => $d['plate_no'],
                'note' => $d['carrier_note'] ?? null,
                'entry_at' => $d['entry_at'] ?? null,
                'amount' => (int)DispatchController::linkAmount($d),
            ] : null,
            'vehicles' => Db::all('SELECT plate_no, vehicle_type, driver_name, driver_phone FROM vehicles WHERE carrier_id = ? AND active = 1 ORDER BY plate_no', [$link['carrier_id']]),
        ];
    }

    public function submit(Request $req): array
    {
        [$link, $d] = $this->load($req->param('token'));
        if ((int)$link['submit_count'] >= 20) {
            throw new HttpException(429, '수정 횟수를 넘었습니다. 담당자에게 연락해 주세요.');
        }
        $in = $req->input();
        $data = [
            'driver_name' => Input::str($in, 'driver_name', 50),
            'driver_phone' => Input::str($in, 'driver_phone', 30),
            'plate_no' => Input::str($in, 'plate_no', 30),
            'carrier_note' => Input::str($in, 'note', 300),
            'purchase_amount' => Input::int($in, 'amount'),
            'entry_at' => Input::datetime($in, 'entry_at'), // 입차 예정 시간 (상차지)
        ];
        // 수송협력사 링크면 안내 단가는 수송 운임으로 저장 (우리 매입 = 1차 협력사 단가는 안 바뀜)
        $haulLink = !empty($d['haul_carrier_id']) && (int)$d['haul_carrier_id'] === (int)$link['carrier_id'];
        // 도착 예정은 예전 링크 화면에서만 옴 (지금 화면은 차량번호·기사명·연락처·비고·안내 단가)
        if (array_key_exists('eta_at', $in)) {
            $data['eta_at'] = Input::datetime($in, 'eta_at');
        }
        // 차량번호만 필수 (12-21 사용자 요청). 나머지 칸을 비워 보내면 저장돼 있던 값은 그대로 둠(빈칸으로 지우지 않음)
        // 12-26 사용자: 입차 예정 시간도 필수
        Input::required($data, ['plate_no' => '차량번호', 'entry_at' => '입차 예정 시간']);
        foreach (['driver_name', 'driver_phone', 'carrier_note', 'purchase_amount'] as $k) {
            if ($data[$k] === null) {
                unset($data[$k]);
            }
        }
        $errors = [];
        if (isset($data['driver_phone']) && !preg_match('/^0\d{1,2}-?\d{3,4}-?\d{4}$/', preg_replace('/\s/', '', $data['driver_phone']))) {
            $errors['driver_phone'] = '연락처를 확인하세요 (예: 010-1234-5678).';
        }
        if (isset($data['purchase_amount']) && ($data['purchase_amount'] < 0 || $data['purchase_amount'] > 100000000)) {
            $errors['purchase_amount'] = '안내 단가를 확인하세요.';
        }
        if (substr((string)$data['entry_at'], 0, 10) < date('Y-m-d', strtotime($d['load_at'] . ' -1 day'))) {
            $errors['entry_at'] = '입차 예정 시간을 확인하세요 (상차일보다 너무 이릅니다).';
        }
        if (!empty($data['eta_at']) && $data['eta_at'] < $d['load_at']) {
            $errors['eta_at'] = '도착 예정이 상차 시간보다 빠릅니다.';
        }
        if ($errors) {
            throw HttpException::validation($errors);
        }
        if ($haulLink && array_key_exists('purchase_amount', $data)) {
            $data['haul_amount'] = $data['purchase_amount'] ?: null;
            unset($data['purchase_amount']);
        }
        if (Db::value('SELECT ym FROM settlement_closings WHERE ym = ?', [substr($d['load_at'], 0, 7)])) {
            throw new HttpException(409, '정산이 마감된 배차입니다. 담당자에게 연락해 주세요.');
        }
        // 확정한 정산의 운임은 링크로도 못 바꿈. 운임을 안 바꾸면 차량·기사 정보는 받음 (12-27)
        $money = array_diff_assoc(array_map('intval', array_intersect_key($data, ['purchase_amount' => 1, 'haul_amount' => 1])), array_map('intval', array_intersect_key($d, ['purchase_amount' => 1, 'haul_amount' => 1])));
        $joins = !$haulLink && (int)$d['carrier_id'] !== (int)$link['carrier_id'];
        if (($money || $joins) && (new DispatchController())->confirmedNames(($joins ? ['carrier_id' => $link['carrier_id']] : []) + $d)) {
            throw new HttpException(409, $joins ? '정산이 확정된 배차입니다. 담당자에게 연락해 주세요.' : '정산이 확정된 배차라 안내 단가는 바꿀 수 없습니다. 단가를 비우면 차량·기사 정보는 저장됩니다. 단가는 담당자에게 연락해 주세요.');
        }
        $now = date('Y-m-d H:i:s');
        $update = $data + ($haulLink ? [] : ['carrier_id' => (int)$link['carrier_id']]) + [
            'carrier_submitted_at' => $now,
            'updated_at' => $now,
        ];
        // 같은 수송사 차량이면 차량 기준정보와 연결
        $vid = Db::value('SELECT id FROM vehicles WHERE carrier_id = ? AND REPLACE(plate_no, " ", "") = ? AND active = 1', [$link['carrier_id'], str_replace(' ', '', $data['plate_no'])]);
        $update['vehicle_id'] = $vid ? (int)$vid : null;
        if ($d['status'] === 'waiting') {
            $update['status'] = 'assigned';
            $update['assigned_at'] = $now;
        }
        Db::transaction(function () use ($d, $update, $link, $now) {
            Db::update('dispatches', $update, (int)$d['id']);
            Db::query('UPDATE dispatch_links SET submitted_at = ?, submit_count = submit_count + 1 WHERE id = ?', [$now, $link['id']]);
            $diff = \App\Core\Audit::diff($d, $update);
            unset($diff['updated_at'], $diff['carrier_submitted_at']);
            Audit::log('transport', 'dispatch', (int)$d['id'], 'carrier_input', ['by' => $link['carrier_name'] . ' (링크)'] + $diff);
            DispatchController::autoFinish((int)$d['id'], $d); // 완료 조건이 "차량등록시 자동완료"인 배차
        });
        return ['ok' => true, 'message' => '등록되었습니다. 감사합니다.'];
    }

    private function load(string $token): array
    {
        if (!preg_match('/^[A-Za-z0-9_-]{16,64}$/', $token)) {
            throw new HttpException(404, '링크가 올바르지 않습니다.');
        }
        $link = Db::one(
            'SELECT l.*, c.name AS carrier_name FROM dispatch_links l JOIN carriers c ON c.id = l.carrier_id WHERE l.token = ?',
            [$token]
        );
        if (!$link || $link['revoked']) {
            throw new HttpException(404, '사용할 수 없는 링크입니다. 담당자에게 새 링크를 요청하세요.');
        }
        if ($link['expires_at'] < date('Y-m-d H:i:s')) {
            throw new HttpException(410, '기간이 지난 링크입니다. 담당자에게 새 링크를 요청하세요.');
        }
        $d = Db::one('SELECT * FROM dispatches WHERE id = ?', [$link['dispatch_id']]);
        // 고객사 안내를 보내 완료가 된 뒤에도 차량이 바뀔 수 있어 완료 배차는 입력 받음 (12-21)
        if (!$d || $d['status'] === 'cancelled') {
            throw new HttpException(410, '취소된 배차입니다.');
        }
        // 링크를 보낸 뒤 다른 협력사로 배정이 바뀌면 이 링크는 못 씀 (다른 협력사 정보가 보이거나 배정이 바뀌지 않게)
        // 수송협력사가 있으면 수송협력사 링크만, 없으면 1차 협력사 링크만
        $expect = DispatchController::linkCarrierId($d);
        if ($expect && $expect !== (int)$link['carrier_id']) {
            throw new HttpException(410, '다른 협력사로 배정된 배차입니다. 담당자에게 확인해 주세요.');
        }
        return [$link, $d];
    }
}

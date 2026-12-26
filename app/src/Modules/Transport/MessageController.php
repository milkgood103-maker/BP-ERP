<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Core\Sms\SmsSender;

/**
 * 배차 정보 보내기
 *  - 카톡: 공유하기(채팅방 선택)는 화면에서 실행, 서버는 문구 생성과 발송 기록만
 *  - 문자: 문자 업체 API 로 서버에서 발송
 *  - 협력사 입력 링크 생성, 협력사 입력 도착 알림
 */
class MessageController
{
    private const AUDIENCES = ['customer', 'driver', 'carrier', 'warehouse']; // warehouse = 입출고 담당자 [배차확정] (보내도 상태는 그대로)

    public function text(Request $req): array
    {
        $d = (new DispatchController())->find($req->id());
        $audience = in_array($req->query('audience'), self::AUDIENCES, true) ? $req->query('audience') : 'customer';
        $c = Db::one('SELECT contact_name, contact_phone FROM customers WHERE id = ?', [$d['customer_id']]);
        // 받는 협력사: 수송협력사가 있으면 수송협력사, 없으면 1차 협력사
        $sendTo = DispatchController::linkCarrierId($d);
        $ca = $sendTo ? Db::one('SELECT contact_name, contact_phone FROM carriers WHERE id = ?', [$sendTo]) : null;
        $phones = $audience === 'carrier' ? self::carrierPhones($sendTo, $ca['contact_phone'] ?? null) : [];
        // 밖으로 나가는 문구에는 약칭 대신 상호명 (12-23 사용자)
        $text = MessageText::build(['customer_name' => PartnerController::official('customer', $d['customer_id'], $d['customer_name'])] + $d, $audience);
        // 협력사 요청서 맨 아래에 입력 링크 (차량번호·기사명·연락처·비고·안내 단가 → 이 배차에 바로 등록)
        // 협력사가 아직 안 정해진 배차는 보내기 창에서 고른 협력사(carrier_id)로 링크를 만듦. 입력이 들어오면 그 협력사로 배정됨
        $linkCarrier = $sendTo ?: (int)($req->query('carrier_id') ?? 0);
        if ($linkCarrier && !Db::value('SELECT id FROM carriers WHERE id = ? AND active = 1', [$linkCarrier])) {
            $linkCarrier = 0;
        }
        if ($audience === 'carrier' && $d['status'] !== 'cancelled') {
            $text .= "\n\n* 입력 링크 (차량번호·기사명·연락처·비고·안내 단가)\n"
                . ($linkCarrier ? self::linkUrl(self::ensureLink($d, $linkCarrier)) : '(보낼 협력사를 고르면 링크가 붙습니다)');
        }
        if ($audience === 'carrier' && !$sendTo && $linkCarrier) {
            $phones = self::carrierPhones($linkCarrier, Db::value('SELECT contact_phone FROM carriers WHERE id = ?', [$linkCarrier]) ?: null);
        }
        return [
            'audience' => $audience,
            'text' => $text,
            // 문자 받을 번호 기본값
            'phones' => array_values(array_filter([[
                'customer' => $c['contact_phone'] ?? null,
                'driver' => $d['driver_phone'],
                'carrier' => null,
                'warehouse' => null,
            ][$audience]])) ?: $phones,
            'sms_enabled' => SmsSender::enabled(),
            'carrier_id' => $d['carrier_id'] ? (int)$d['carrier_id'] : null,
            'send_carrier_id' => $sendTo,
        ];
    }

    /** 협력사 문자 번호: 거래처 담당자 중 카톡·문자 수신 → 없으면 대표 담당자 → 수송사 연락처 */
    private static function carrierPhones(?int $carrierId, ?string $fallback): array
    {
        if (!$carrierId) {
            return [];
        }
        $rows = Db::all(
            'SELECT c.phone, c.recv_kakao FROM partner_contacts c JOIN partners p ON p.id = c.partner_id
             WHERE p.carrier_id = ? AND c.phone IS NOT NULL AND c.phone <> \'\' ORDER BY c.is_primary DESC, c.sort, c.id',
            [$carrierId]
        );
        $recv = array_column(array_filter($rows, fn($r) => (int)$r['recv_kakao'] === 1), 'phone');
        $list = $recv ?: array_slice(array_column($rows, 'phone'), 0, 1);
        if (!$list && $fallback) {
            $list = [$fallback];
        }
        return array_values(array_unique($list));
    }

    public function sendSms(Request $req): array
    {
        $d = (new DispatchController())->find($req->id());
        $in = $req->input();
        $text = trim((string)($in['text'] ?? ''));
        $to = array_filter(array_map('trim', is_array($in['to'] ?? null) ? $in['to'] : explode(',', (string)($in['to'] ?? ''))));
        if ($text === '' || !$to) {
            throw HttpException::validation(['to' => '받는 번호와 내용을 입력하세요.']);
        }
        if (count($to) > 20) {
            throw HttpException::validation(['to' => '한 번에 20명까지 보낼 수 있습니다.']);
        }
        $r = SmsSender::send($to, $text, 'BP프렌즈 ' . $d['dispatch_no']);
        $this->log((int)$d['id'], SmsSender::isLong($text) ? 'lms' : 'sms', (string)($in['audience'] ?? ''), implode(',', $to), $text, $r['success'], $r['message']);
        if (!$r['success']) {
            throw new HttpException(502, '문자 발송 실패: ' . $r['message']);
        }
        return ['ok' => true, 'status' => self::advance($d, (string)($in['audience'] ?? ''))];
    }

    /** 카톡 공유하기는 화면에서 실행되므로, 실행 후 기록만 남김 */
    public function logShare(Request $req): array
    {
        $d = (new DispatchController())->find($req->id());
        $aud = (string)$req->get('audience', '');
        $this->log((int)$d['id'], 'kakao_share', $aud, null, (string)$req->get('text', ''), true, null);
        return ['ok' => true, 'status' => self::advance($d, $aud)];
    }

    /**
     * 보내면 상태가 넘어감 (12-21 사용자 요청): 협력사에 보내면 배차 대기 → 상차 대기, 고객사에 보내면 → 완료.
     * 협력사가 없거나 취소·정산 마감 배차는 그대로. 바뀐 상태 이름 (안 바뀌면 null)
     */
    private static function advance(array $d, string $audience): ?string
    {
        $to = match (true) {
            $audience === 'carrier' && $d['status'] === 'waiting' => 'assigned',
            $audience === 'customer' && in_array($d['status'], ['waiting', 'assigned', 'in_transit'], true) => 'delivered',
            default => null,
        };
        if (!$to || !$d['carrier_id'] || !Auth::can('transport.dispatch.edit')
            || Db::value('SELECT ym FROM settlement_closings WHERE ym = ?', [substr((string)$d['load_at'], 0, 7)])) {
            return null;
        }
        $data = ['status' => $to, 'updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')];
        if ($to === 'assigned') {
            $data['assigned_at'] = $data['updated_at'];
        }
        Db::update('dispatches', $data, (int)$d['id']);
        Audit::log('transport', 'dispatch', (int)$d['id'], 'status', ['status' => [$d['status'], $to], 'by' => $audience === 'carrier' ? '협력사 발송' : '고객사 발송']);
        return DispatchController::STATUSES[$to];
    }

    public function logs(Request $req): array
    {
        $d = (new DispatchController())->find($req->id());
        return ['items' => Db::all(
            'SELECT m.channel, m.audience, m.recipients, m.success, m.result, m.created_at, u.name AS sent_by_name
             FROM message_logs m LEFT JOIN users u ON u.id = m.sent_by WHERE m.dispatch_id = ? ORDER BY m.id DESC LIMIT 50',
            [$d['id']]
        )];
    }

    /** 그 협력사에 쓸 수 있는 링크가 있으면 그대로, 없으면 새로 만듦 (토큰 반환) */
    private static function ensureLink(array $d, int $carrierId): string
    {
        $token = Db::value(
            'SELECT token FROM dispatch_links WHERE dispatch_id = ? AND carrier_id = ? AND revoked = 0 AND expires_at > NOW() ORDER BY id DESC LIMIT 1',
            [$d['id'], $carrierId]
        );
        if ($token) {
            return (string)$token;
        }
        $token = rtrim(strtr(base64_encode(random_bytes(18)), '+/', '-_'), '=');
        Db::transaction(function () use ($d, $carrierId, $token) {
            Db::query('UPDATE dispatch_links SET revoked = 1 WHERE dispatch_id = ? AND revoked = 0', [$d['id']]);
            Db::insert('dispatch_links', [
                'dispatch_id' => $d['id'],
                'carrier_id' => $carrierId,
                'token' => $token,
                'expires_at' => date('Y-m-d H:i:s', time() + 86400 * (int)config('link_days', 3)),
                'created_by' => Auth::id(),
            ]);
        });
        return $token;
    }

    /** 협력사 입력 링크 만들기 (이전 링크는 무효화) */
    public function createCarrierLink(Request $req): array
    {
        $d = (new DispatchController())->find($req->id());
        // 배정된 협력사(수송협력사가 있으면 수송협력사)가 있으면 그쪽으로만 링크를 만듦
        $carrierId = DispatchController::linkCarrierId($d) ?? Input::int($req->input(), 'carrier_id');
        $carrier = $carrierId ? Db::one('SELECT id, name FROM carriers WHERE id = ? AND active = 1', [$carrierId]) : null;
        if (!$carrier) {
            throw HttpException::validation(['carrier_id' => '링크를 보낼 수송사를 선택하세요.']);
        }
        if ($d['status'] === 'delivered' || $d['status'] === 'cancelled') {
            throw HttpException::validation(['status' => '완료·취소된 배차는 링크를 만들 수 없습니다.']);
        }
        $token = rtrim(strtr(base64_encode(random_bytes(18)), '+/', '-_'), '=');
        Db::transaction(function () use ($d, $carrier, $token) {
            Db::query('UPDATE dispatch_links SET revoked = 1 WHERE dispatch_id = ? AND revoked = 0', [$d['id']]);
            Db::insert('dispatch_links', [
                'dispatch_id' => $d['id'],
                'carrier_id' => $carrier['id'],
                'token' => $token,
                'expires_at' => date('Y-m-d H:i:s', time() + 86400 * (int)config('link_days', 3)),
                'created_by' => Auth::id(),
            ]);
        });
        Audit::log('transport', 'dispatch', (int)$d['id'], 'link', ['carrier' => $carrier['name']]);
        return [
            'url' => self::linkUrl($token),
            'carrier_name' => $carrier['name'],
            'share_text' => MessageText::carrierRequest($d),
        ];
    }

    public function activeLink(Request $req): array
    {
        $d = (new DispatchController())->find($req->id());
        $l = Db::one(
            'SELECT l.*, c.name AS carrier_name FROM dispatch_links l JOIN carriers c ON c.id = l.carrier_id
             WHERE l.dispatch_id = ? AND l.revoked = 0 AND l.expires_at > NOW() ORDER BY l.id DESC LIMIT 1',
            [$d['id']]
        );
        if (!$l) {
            return ['link' => null];
        }
        return ['link' => [
            'url' => self::linkUrl($l['token']),
            'carrier_id' => (int)$l['carrier_id'],
            'carrier_name' => $l['carrier_name'],
            'expires_at' => $l['expires_at'],
            'submitted_at' => $l['submitted_at'],
            'share_text' => MessageText::carrierRequest($d),
        ]];
    }

    /** 협력사가 입력했지만 아직 직원이 확인(고객사 공유)하지 않은 배차 — 알림 배지용 */
    public function pendingSubmissions(Request $req): array
    {
        return ['items' => Db::all(
            'SELECT d.id, d.dispatch_no, d.load_at, d.origin, d.destination, d.eta_at, d.plate_no, d.driver_name, d.carrier_submitted_at,
                    c.name AS customer_name, ca.name AS carrier_name
             FROM dispatches d JOIN customers c ON c.id = d.customer_id LEFT JOIN carriers ca ON ca.id = d.carrier_id
             WHERE d.carrier_submitted_at IS NOT NULL AND (d.submission_checked_at IS NULL OR d.submission_checked_at < d.carrier_submitted_at)
             ORDER BY d.carrier_submitted_at DESC LIMIT 50'
        )];
    }

    public function checkSubmission(Request $req): array
    {
        $d = (new DispatchController())->find($req->id());
        Db::query('UPDATE dispatches SET submission_checked_at = NOW(), submission_checked_by = ? WHERE id = ?', [Auth::id(), $d['id']]);
        return ['ok' => true];
    }

    public static function linkUrl(string $token): string
    {
        return rtrim((string)config('base_url'), '/') . '/p/?t=' . $token;
    }

    private function log(int $dispatchId, string $channel, string $audience, ?string $to, string $body, bool $ok, ?string $result): void
    {
        Db::insert('message_logs', [
            'dispatch_id' => $dispatchId,
            'channel' => $channel,
            'audience' => in_array($audience, self::AUDIENCES, true) ? $audience : null,
            'recipients' => $to ? mb_substr($to, 0, 500) : null,
            'body' => mb_substr($body, 0, 2000),
            'success' => $ok ? 1 : 0,
            'result' => $result ? mb_substr($result, 0, 500) : null,
            'sent_by' => Auth::id(),
        ]);
    }
}

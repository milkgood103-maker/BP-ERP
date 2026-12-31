<?php
declare(strict_types=1);

namespace App\Modules\Inout;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Parts;
use App\Core\Request;
use App\Modules\Settlement\SettlementController;

/**
 * 구글 캘린더 → 입출고. 캘린더를 공개하지 않고 구글 쪽(www/assets/js/inout-script.js)에서 보냄.
 * 이름에 "입고"나 "출고"가 든 캘린더의 일정이 한 줄씩 들어오고, 날짜·시간은 늘 구글을 따름.
 * 제목에서 읽은 칸은 사람이 고치지 않은 동안만 제목을 따라 바뀜.
 * 반대로 고른 고객사 하나의 입고 중 ERP 에서 등록한 것은 고객사가 보는 캘린더로 보냄(feed, 12-30 사용자).
 * 보낸 일정에는 표시(bpErp)를 달아 구글 쪽 코드가 되돌려 보내지 않으므로 두 건이 되지 않음. 구글에서 온 줄은 되보내지 않음
 */
class SyncController
{
    private const MAX_EVENTS = 5000;
    private static ?array $cache = null;

    public static function allowed(): bool
    {
        return in_array(Auth::user()['role'] ?? '', ['ceo', 'lead'], true) && Auth::can('inout.edit');
    }

    public static function state(): array
    {
        $s = self::all();
        $out = self::out();
        return [
            'connected' => !empty($s['key_hash']), 'at' => $s['push_at'] ?? null, 'import' => self::importing(),
            'stale' => self::importing() && !empty($s['push_at']) && time() - strtotime($s['push_at']) > 3600,
            'out' => $out ? $out + ['at' => $s['out_at'] ?? null, 'error' => $s['out_error'] ?? null] : null,
        ];
    }

    /** 구글에서 가져오기를 켜 두었는지 (기본 켜짐) */
    public static function importing(): bool
    {
        return (self::cached()['import'] ?? '1') !== '0';
    }

    /** 날짜·시간을 구글이 정하는 줄인지 */
    public static function locked(array $r): bool
    {
        return $r['source'] !== null && $r['removed_at'] === null && self::importing();
    }

    /** 구글로 보낼 고객사와 캘린더. 정하지 않았으면 null */
    private static function out(): ?array
    {
        $s = self::cached();
        $id = $s['out_calendar'] ?? null;
        $name = $s['out_customer'] ?? null;
        return $id && $name ? ['id' => $id, 'customer' => $name, 'calendar' => self::calendars($s)[$id]['name'] ?? ''] : null;
    }

    /** 구글로 보내는 줄: 고른 고객사의 입고 중 ERP 에서 등록한 것만 */
    public static function outgoing(array $r): bool
    {
        $out = self::out();
        return $out && $r['kind'] === 'in' && $r['source'] === null && $r['customer_name'] !== null && Title::plain($r['customer_name']) === Title::plain($out['customer']);
    }

    /** 고객사가 보는 제목. 단가·청구 방식·메모·센터는 넣지 않음 */
    public static function title(array $r): string
    {
        $n = (int)$r['unit_qty'];
        $unit = $r['unit'] === null ? '' : trim($r['spec'] . ' ' . ($r['unit'] === 'container' ? '컨테이너' : ($r['spec'] === null ? '차량' : ''))) . ($n > 1 ? " {$n}대" : '');
        $parts = [$r['item'] ?? '입고', $unit, $r['pallets'] ? number_format((int)$r['pallets']) . '파레트' : '', $r['boxes'] ? number_format((int)$r['boxes']) . '박스' : '', $r['handling'] === 'hand' ? '수작업' : ''];
        return ($r['status'] === 'cancel' ? '[취소] ' : '') . implode(' / ', array_filter($parts, fn($p) => $p !== ''));
    }

    /**
     * 구글 쪽 코드가 5분마다 물어 캘린더를 ERP 와 같게 맞춤. 보낸 것을 따로 적어 두지 않고 늘 있어야 할 일정 전체를 주므로
     * 중간에 끊겨도 다음 번에 맞춰짐. ?done=1 은 맞춘 결과 {error}
     */
    public function feed(Request $req): array
    {
        InoutController::ready();
        self::checkKey();
        if ($req->query('done')) {
            self::put(['out_at' => date('Y-m-d H:i:s'), 'out_error' => Input::str($req->input(), 'error', 300)]);
            return ['ok' => true];
        }
        $out = self::out();
        if (!$out) {
            return ['ok' => true, 'calendar' => null];
        }
        $from = date('Y-m-d', strtotime('-30 days'));
        $to = date('Y-m-d', strtotime('+365 days'));
        $rows = array_filter(Db::all("SELECT * FROM inouts WHERE kind = 'in' AND source IS NULL AND work_date BETWEEN ? AND ? ORDER BY work_date, id", [$from, $to]), [self::class, 'outgoing']);
        return ['ok' => true, 'calendar' => $out['id'], 'from' => $from, 'to' => $to, 'events' => array_values(array_map(fn($r) => [
            'id' => (string)$r['id'], 'date' => $r['work_date'], 'time' => $r['work_time'], 'title' => self::title($r),
        ], $rows))];
    }

    public function show(Request $req): array
    {
        $this->guard();
        $cals = self::calendars(self::all());
        $n = array_column(Db::all('SELECT source, COUNT(*) AS n FROM inouts WHERE source IS NOT NULL AND removed_at IS NULL GROUP BY source'), 'n', 'source');
        return ['sync' => self::state(), 'calendars' => array_map(fn($id, $c) => ['id' => $id, 'count' => (int)($n[$id] ?? 0)] + $c, array_keys($cals), $cals)];
    }

    /** 캘린더마다 기본 고객사·센터. 비어 있는 줄에도 바로 넣음 */
    public function save(Request $req): array
    {
        $this->guard();
        $in = (array)$req->get('calendars');
        return Db::transaction(function () use ($in, $req) {
            $cals = self::calendars(self::all(true));
            $filled = 0;
            foreach ($cals as $id => $c) {
                if (!is_array($in[$id] ?? null)) {
                    continue;
                }
                foreach (['customer' => 'customer_name', 'center' => 'center'] as $k => $col) {
                    $v = Input::str($in[$id], $k, 100);
                    $v = $cals[$id][$k] = $k === 'center' ? \App\Modules\Core\Names::center($v, $k, $c['name'] . ' 센터', $c[$k] ?? null) : \App\Modules\Core\Names::partner($v, $k, $c['name'] . ' 고객사', $c[$k] ?? null, SettlementController::customers());
                    if ($v !== null) {
                        $filled += Db::query("UPDATE inouts SET $col = ? WHERE source = ? AND $col IS NULL AND removed_at IS NULL", [$v, $id])->rowCount();
                    }
                }
            }
            $id = Input::str((array)$req->get('out'), 'calendar', 191);
            $name = \App\Modules\Core\Names::partner(Input::str((array)$req->get('out'), 'customer', 100), 'out_customer', '구글로 보낼 고객사', self::all()['out_customer'] ?? null, SettlementController::customers());
            if ($id !== null && (($cals[$id]['kind'] ?? '') !== 'in' || $name === null)) {
                throw new HttpException(422, $name === null ? '구글로 보낼 고객사를 골라 주세요.' : '받을 입고 캘린더를 목록에서 골라 주세요.');
            }
            $set = ['calendars' => json_encode($cals, JSON_UNESCAPED_UNICODE), 'import' => $req->get('import') ? '1' : '0', 'out_calendar' => $id, 'out_customer' => $name];
            self::put($set);
            Audit::log('inout', 'calendar', null, 'update', $set);
            return ['filled' => $filled];
        });
    }

    public function newKey(Request $req): array
    {
        $this->guard();
        $key = bin2hex(random_bytes(24));
        self::put(['key_hash' => hash('sha256', $key)]);
        Audit::log('inout', 'key', null, 'create');
        return ['key' => $key];
    }

    public function dropKey(Request $req): array
    {
        $this->guard();
        self::put(['key_hash' => null]);
        Audit::log('inout', 'key', null, 'delete');
        return ['ok' => true];
    }

    /** {from, to, calendars: [{id, name, events: [{id, date, time, title, note}]}]} 를 나눠 받음 */
    public function push(Request $req): array
    {
        InoutController::ready();
        self::checkKey();
        if (!self::importing()) {
            return ['ok' => true, 'off' => true]; // 가져오기를 끈 동안은 받아도 넣지 않음
        }
        $id = (string)$req->query('id', '');
        $of = (int)$req->query('of', 1);
        Parts::put('inout', $id, $n = (int)$req->query('n', -1), (string)file_get_contents('php://input'));
        if ($n < $of - 1) {
            return ['ok' => true];
        }
        $in = json_decode((string)file_get_contents(Parts::join('inout', $id, $of)), true);
        $from = self::day($in['from'] ?? null);
        $to = self::day($in['to'] ?? null);
        if (!$from || !$to || !is_array($in['calendars'] ?? null) || !$in['calendars']) {
            throw new HttpException(422, '보낸 자료를 읽지 못했습니다.');
        }
        return Db::transaction(fn() => $this->store($from, $to, $in['calendars']), 3);
    }

    private function store(string $from, string $to, array $list): array
    {
        $set = self::all(true); // 두 번 겹쳐 와도 차례로 처리
        $cals = self::calendars($set);
        $now = date('Y-m-d H:i:s');
        $events = [];
        foreach ($list as $c) {
            $cid = is_array($c) ? Input::str($c, 'id', 191) : null;
            $name = $cid !== null ? (string)Input::str($c, 'name', 100) : '';
            $kind = str_contains($name, '입고') ? 'in' : (str_contains($name, '출고') ? 'out' : null);
            if ($kind === null || !is_array($c['events'] ?? null)) {
                continue;
            }
            $cals[$cid] = ['name' => $name, 'kind' => $kind] + ($cals[$cid] ?? ['customer' => null, 'center' => null]);
            $events[$cid] = [];
            foreach ($c['events'] as $e) {
                $date = is_array($e) ? self::day($e['date'] ?? null) : null;
                $title = $date ? Input::str($e, 'title', 300) : null;
                $eid = $date ? Input::str($e, 'id', 400) : null;
                if ($title === null || $eid === null) {
                    continue;
                }
                $time = Input::str($e, 'time', 5);
                $events[$cid][sha1("$cid|$eid")] = ['date' => $date, 'time' => $time !== null && preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $time) ? $time : null, 'title' => $title, 'note' => Input::str($e, 'note', 500)];
            }
        }
        if (!$events) {
            throw new HttpException(422, '이름에 "입고"나 "출고"가 들어 있는 캘린더가 없습니다.');
        }
        if (array_sum(array_map('count', $events)) > self::MAX_EVENTS) {
            throw new HttpException(422, '한 번에 ' . number_format(self::MAX_EVENTS) . '건까지 받을 수 있습니다.');
        }
        $known = SettlementController::names([...SettlementController::customers(), ...array_column(Db::all('SELECT DISTINCT customer_name AS n FROM inouts WHERE customer_name IS NOT NULL AND removed_at IS NULL'), 'n')]);
        // "/ 고객사 / 품목" 모양의 제목에서 이름을 먼저 모아, 같은 고객사를 다르게 적은 제목에서도 찾음
        foreach ($events as $cid => $rows) {
            foreach (($cals[$cid]['customer'] ?? null) === null ? $rows : [] as $e) {
                $name = Title::parse($e['title'], $known)['customer_name'];
                if ($name !== null && !in_array($name, $known, true)) {
                    $known[] = $name;
                }
            }
        }
        $known = SettlementController::names($known);

        $sum = ['added' => 0, 'changed' => 0, 'removed' => 0];
        foreach ($events as $cid => $rows) {
            $cal = $cals[$cid];
            $have = array_column(Db::all('SELECT * FROM inouts WHERE source = ?', [$cid]), null, 'ext_key');
            foreach ($rows as $key => $e) {
                $old = $have[$key] ?? null;
                $base = ['work_date' => $e['date'], 'g_title' => $e['title'], 'g_note' => $e['note'], 'removed_at' => null];
                if ($old && $old['g_title'] === $e['title']) {
                    $p = json_decode((string)$old['g_data'], true) ?: [];
                    $base['work_time'] = $e['time'] ?? ($p['time'] ?? null);
                } else {
                    $p = Title::parse($e['title'], $known, $cal['customer']);
                    $base['work_time'] = $e['time'] ?? $p['time'];
                    $base['g_data'] = json_encode($p, JSON_UNESCAPED_UNICODE);
                    $was = $old ? (json_decode((string)$old['g_data'], true) ?: []) : [];
                    foreach (Title::FIELDS as $f) {
                        if (!$old || (string)$old[$f] === (string)($was[$f] ?? '')) {
                            $base[$f] = $p[$f];
                        }
                    }
                }
                if ($old) {
                    $diff = Audit::diff($old, $base);
                    if ($diff) {
                        Db::update('inouts', $base + ['updated_at' => $now], (int)$old['id']);
                        Audit::log('inout', 'inout', (int)$old['id'], 'google', $diff);
                        $sum['changed']++;
                    }
                    continue;
                }
                // 처음 들어올 때 이미 지난 일정은 끝난 것으로 봄
                Db::insert('inouts', $base + ['kind' => $p['kind'] ?? $cal['kind'], 'center' => $cal['center'], 'status' => $e['date'] < date('Y-m-d') ? 'done' : 'plan', 'source' => $cid, 'ext_key' => $key]);
                $sum['added']++;
            }
            $gone = array_filter($have, fn($r) => !isset($rows[$r['ext_key']]) && $r['removed_at'] === null && $r['work_date'] >= $from && $r['work_date'] <= $to);
            foreach ($gone as $r) {
                Db::update('inouts', ['removed_at' => $now], (int)$r['id']);
                Audit::log('inout', 'inout', (int)$r['id'], 'google_removed');
                $sum['removed']++;
            }
        }
        self::put(['calendars' => json_encode($cals, JSON_UNESCAPED_UNICODE), 'push_at' => $now]);
        return $sum;
    }

    private static function checkKey(): void
    {
        $hash = self::all()['key_hash'] ?? null;
        if (!$hash || !hash_equals($hash, hash('sha256', $_SERVER['HTTP_X_ERP_KEY'] ?? ''))) {
            throw new HttpException(403, '연결 키가 맞지 않습니다. ERP 입출고 관리의 [구글 캘린더 연결]에서 새 코드를 받아 주세요.');
        }
    }

    /** 한 요청 안에서 줄마다 다시 읽지 않게 */
    private static function cached(): array
    {
        return self::$cache ??= self::all();
    }

    private static function calendars(array $set): array
    {
        return json_decode((string)($set['calendars'] ?? ''), true) ?: [];
    }

    private static function all(bool $lock = false): array
    {
        return array_column(Db::all('SELECT name, value FROM inout_settings' . ($lock ? ' FOR UPDATE' : '')), 'value', 'name');
    }

    private static function put(array $data): void
    {
        self::$cache = null;
        foreach ($data as $k => $v) {
            Db::query('INSERT INTO inout_settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', [$k, $v]);
        }
    }

    private static function day($v): ?string
    {
        return is_string($v) && preg_match('/^(20\d\d)-(\d\d)-(\d\d)$/', $v, $m) && checkdate((int)$m[2], (int)$m[3], (int)$m[1]) ? $v : null;
    }

    private function guard(): void
    {
        InoutController::guard();
        if (!self::allowed()) {
            throw new HttpException(403, '구글 캘린더 연결은 대표와 수석매니저만 할 수 있습니다.');
        }
    }
}

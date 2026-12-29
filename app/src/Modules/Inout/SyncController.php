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
 * 제목에서 읽은 칸은 사람이 고치지 않은 동안만 제목을 따라 바뀜
 */
class SyncController
{
    private const MAX_EVENTS = 5000;

    public static function allowed(): bool
    {
        return in_array(Auth::user()['role'] ?? '', ['ceo', 'lead'], true) && Auth::can('inout.edit');
    }

    public static function state(): array
    {
        $s = self::all();
        return ['connected' => !empty($s['key_hash']), 'at' => $s['push_at'] ?? null, 'stale' => !empty($s['push_at']) && time() - strtotime($s['push_at']) > 3600];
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
        return Db::transaction(function () use ($in) {
            $cals = self::calendars(self::all(true));
            $filled = 0;
            foreach ($cals as $id => $c) {
                if (!is_array($in[$id] ?? null)) {
                    continue;
                }
                foreach (['customer' => 'customer_name', 'center' => 'center'] as $k => $col) {
                    $v = $cals[$id][$k] = Input::str($in[$id], $k, 100);
                    if ($v !== null) {
                        $filled += Db::query("UPDATE inouts SET $col = ? WHERE source = ? AND $col IS NULL AND removed_at IS NULL", [$v, $id])->rowCount();
                    }
                }
            }
            self::put(['calendars' => json_encode($cals, JSON_UNESCAPED_UNICODE)]);
            Audit::log('inout', 'calendar', null, 'update', $cals);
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
        $hash = self::all()['key_hash'] ?? null;
        $key = $_SERVER['HTTP_X_ERP_KEY'] ?? '';
        if (!$hash || !hash_equals($hash, hash('sha256', $key))) {
            throw new HttpException(403, '연결 키가 맞지 않습니다. ERP 입출고 관리의 [구글 캘린더 연결]에서 새 코드를 받아 주세요.');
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

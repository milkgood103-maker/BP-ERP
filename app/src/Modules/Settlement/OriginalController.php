<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Request;
use App\Modules\Crew\Photos;
use App\Modules\Payroll\StaffPrivate;

/**
 * 올린 정산서의 원본 파일 (12-31 사용자 "정산서를 전체 저장", "백업이 가능하게 하고 자동 삭제보다는 선택 삭제").
 *  - 받는 분 이름·전화번호·주소가 그대로 들어 있어 암호화해 storage/originals 에 두고, 웹 주소로는 열리지 않음
 *  - 올리기는 settle.edit, 목록·내려받기·삭제는 settle.original (대표·수석매니저). 내려받기와 삭제는 이력에 남김
 *  - 내려받는 파일은 풀린 원본. 저절로 지우지 않음. 정산을 지워도 원본은 남고, 원본을 지워도 정산은 그대로
 *  - 내용이 같은 파일은 하나만 보관하고 정산 여러 건이 함께 가리킴
 */
class OriginalController
{
    private const EXTS = ['xlsx', 'csv'];
    private const MAX_BYTES = 15 * 1024 * 1024; // 화면(core.js sendFiles)과 같게
    private const MAX_IDS = 500;

    public function index(Request $req): array
    {
        self::guard();
        $links = [];
        foreach (Db::all('SELECT id, original_id, ym, category, customer_list, partner_name, status FROM partner_settlements WHERE original_id IS NOT NULL ORDER BY id') as $s) {
            $links[$s['original_id']][] = ['to' => "partner-settlements/{$s['id']}", 'ym' => $s['ym'], 'text' => self::settleLabel($s)];
        }
        foreach (Db::all("SELECT id, original_id, ym, carrier_name, kind, side FROM carrier_bills WHERE original_id IS NOT NULL AND status = 'ready' ORDER BY id") as $b) {
            $links[$b['original_id']][] = ['to' => "carrier-bills/{$b['id']}", 'ym' => $b['ym'], 'text' => self::billLabel($b)];
        }
        $items = array_map(fn($o) => ['id' => (int)$o['id'], 'ym' => $o['ym'], 'label' => $o['label'], 'name' => $o['original_name'], 'size' => (int)$o['size_bytes'], 'by' => $o['by_name'],
            'at' => $o['created_at'], 'downloaded_at' => $o['downloaded_at'], 'links' => $links[$o['id']] ?? []],
            Db::all('SELECT o.*, u.name AS by_name FROM settlement_originals o LEFT JOIN users u ON u.id = o.uploaded_by ORDER BY o.ym DESC, o.id DESC'));
        $log = array_map(fn($l) => ['at' => $l['created_at'], 'by' => $l['name'], 'action' => $l['action']] + array_intersect_key(json_decode((string)$l['detail'], true) ?: [], ['count' => 1, 'files' => 1]),
            Db::all("SELECT l.created_at, l.action, l.detail, u.name FROM audit_logs l LEFT JOIN users u ON u.id = l.user_id WHERE l.module = 'settlement' AND l.entity = 'original' AND l.action IN ('download', 'delete') ORDER BY l.id DESC LIMIT 30"));
        return ['items' => $items, 'log' => $log];
    }

    /** 원본 보관. 정산 만들기(settlements)나 청구데이터(bill)를 올린 뒤 화면이 이어서 보냄. 전에 올린 정산에 나중에 넣을 때도 씀 */
    public function store(Request $req): array
    {
        self::guard();
        $f = $req->files('file')[0] ?? throw HttpException::validation(['file' => '보관할 파일이 없습니다.']);
        $name = trim((string)preg_replace('~[\\\\/:*?"<>|\x00-\x1f]+~u', ' ', (string)$f['name'])) ?: '정산서.xlsx';
        $ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
        if ($f['error'] !== UPLOAD_ERR_OK || $f['size'] > self::MAX_BYTES || !$f['size']) {
            throw HttpException::validation(['file' => '15MB 이하 파일만 보관할 수 있습니다.']);
        }
        if (!in_array($ext, self::EXTS, true) || ($ext === 'xlsx' && file_get_contents($f['tmp_name'], false, null, 0, 2) !== 'PK')) {
            throw HttpException::validation(['file' => '정산서로 올린 엑셀(.xlsx)이나 .csv 파일만 보관할 수 있습니다.']);
        }
        [$table, $rows, $ym, $label] = self::target($req);
        $sha = hash_file('sha256', $f['tmp_name']);
        foreach ($rows as $r) {
            if ($r['original_id'] && Db::value('SELECT sha256 FROM settlement_originals WHERE id = ?', [$r['original_id']]) !== $sha) {
                throw new HttpException(409, '이 정산에는 보관한 원본이 이미 있습니다.');
            }
        }
        $o = Db::one('SELECT * FROM settlement_originals WHERE sha256 = ?', [$sha]);
        $new = null;
        if (!$o || !is_file(self::dir() . '/' . $o['stored_name'])) {
            $new = date('Y') . '/' . bin2hex(random_bytes(16)) . '.bin';
            StaffPrivate::sealFile($f['tmp_name'], self::dir(date('Y')) . '/' . basename($new), 'settlement-original:' . $sha);
        }
        try {
            $id = Db::transaction(function () use ($o, $new, $ym, $label, $name, $f, $sha, $table, $rows) {
                if (!$o) {
                    $id = Db::insert('settlement_originals', ['ym' => $ym, 'label' => mb_substr($label, 0, 300), 'original_name' => mb_substr($name, -255), 'stored_name' => $new, 'size_bytes' => (int)$f['size'],
                        'crc' => hexdec(hash_file('crc32b', $f['tmp_name'])), 'sha256' => $sha, 'uploaded_by' => Auth::id()]);
                } else {
                    $id = (int)$o['id'];
                    if ($new) {
                        Db::update('settlement_originals', ['stored_name' => $new], $id);
                    }
                }
                $in = array_column($rows, 'id');
                Db::query("UPDATE $table SET original_id = ? WHERE id IN (" . implode(',', array_fill(0, count($in), '?')) . ')', [$id, ...$in]);
                Audit::log('settlement', 'original', $id, 'create', ['file' => $name, 'size' => (int)$f['size'], 'label' => $label, 'same' => (bool)$o]);
                return $id;
            });
        } catch (\Throwable $e) {
            if ($new) {
                @unlink(self::dir() . "/$new");
            }
            throw $e;
        }
        return ['id' => $id, 'twins' => self::twins($table, $rows, $id)];
    }

    /** 고른 원본을 풀어서 내려보냄. 하나면 그 파일, 여러 개면 정산월 폴더로 나눈 압축 파일 */
    public function download(Request $req): void
    {
        self::guard();
        $list = self::picked($req);
        foreach ($list as $o) { // 압축 파일을 보내는 도중에 끊기지 않게 먼저 확인
            if (!is_file(self::dir() . '/' . $o['stored_name'])) {
                throw new HttpException(404, "{$o['original_name']}: 서버에 보관한 파일이 없습니다. 이 파일을 빼고 다시 받아 주세요.");
            }
        }
        StaffPrivate::ready();
        self::log('download', $list);
        @set_time_limit(300);
        $write = fn($o) => fn() => StaffPrivate::openFile(self::dir() . '/' . $o['stored_name'], 'settlement-original:' . $o['sha256']);
        if (count($list) === 1) {
            $o = $list[0];
            foreach (StaffPrivate::readFile(self::dir() . '/' . $o['stored_name'], 'settlement-original:' . $o['sha256']) as $_) {
                // 깨진 파일이면 보내기 전에 오류로 알림
            }
            while (ob_get_level() > 0) {
                ob_end_clean();
            }
            header('Content-Type: application/octet-stream');
            header('X-Content-Type-Options: nosniff');
            header('Content-Length: ' . $o['size_bytes']);
            header('Cache-Control: no-store');
            header("Content-Disposition: attachment; filename*=UTF-8''" . rawurlencode($o['original_name']));
            $write($o)();
        } else {
            $files = $used = [];
            foreach ($list as $o) {
                $as = $base = $o['ym'] . '/' . $o['original_name'];
                for ($n = 2; isset($used[mb_strtolower($as)]); $n++) {
                    $as = preg_replace('~(\.[^./]*)?$~u', " ($n)$1", $base, 1);
                }
                $used[mb_strtolower($as)] = true;
                $files[] = ['name' => $as, 'at' => strtotime($o['created_at']), 'size' => (int)$o['size_bytes'], 'crc' => (int)$o['crc'], 'write' => $write($o)];
            }
            Photos::zip($files);
        }
        // 끝까지 보낸 뒤에만 "내려받음"으로 표시 (중간에 끊기면 여기까지 오지 않음)
        if ($req->get('look')) { // 화면이 합친 칸을 보려고 읽은 것 (백업으로 받은 것이 아님)
            return;
        }
        Db::query('UPDATE settlement_originals SET downloaded_at = NOW() WHERE id IN (' . implode(',', array_fill(0, count($list), '?')) . ')', array_column($list, 'id'));
    }

    /** 고른 원본만 지움. 정산 내용은 그대로 */
    public function destroy(Request $req): array
    {
        self::guard();
        $list = self::picked($req);
        $ids = array_column($list, 'id');
        $in = implode(',', array_fill(0, count($ids), '?'));
        Db::transaction(function () use ($ids, $in, $list) {
            foreach (['partner_settlements', 'carrier_bills'] as $t) {
                Db::query("UPDATE $t SET original_id = NULL WHERE original_id IN ($in)", $ids);
            }
            Db::query("DELETE FROM settlement_originals WHERE id IN ($in)", $ids);
            self::log('delete', $list);
        });
        foreach ($list as $o) {
            @unlink(self::dir() . '/' . $o['stored_name']);
        }
        return ['ok' => true, 'count' => count($list)];
    }

    /** 백업 화면용. 177 전이면 null @return ?array{count:int,size:int,fresh:int} */
    public static function summary(): ?array
    {
        try {
            $r = Db::one('SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes), 0) AS size, COALESCE(SUM(downloaded_at IS NULL), 0) AS fresh FROM settlement_originals');
            return ['count' => (int)$r['n'], 'size' => (int)$r['size'], 'fresh' => (int)$r['fresh']];
        } catch (\PDOException $e) {
            return null;
        }
    }

    // ───────── 도우미 ─────────

    /** 원본을 이을 정산 @return array{0:string,1:array,2:string,3:string} [표, 줄, 정산월, 이름] */
    private static function target(Request $req): array
    {
        $ids = array_slice(array_values(array_unique(array_filter(array_map('intval', explode(',', (string)$req->get('settlements', '')))))), 0, 100);
        if ($ids) {
            $rows = Db::all('SELECT id, ym, category, customer_list, partner_name, original_id FROM partner_settlements WHERE id IN (' . implode(',', array_fill(0, count($ids), '?')) . ') ORDER BY id', $ids);
            if (count($rows) === count($ids)) {
                return ['partner_settlements', $rows, $rows[0]['ym'], implode(' / ', array_map([self::class, 'settleLabel'], $rows))];
            }
        } elseif ($b = Db::one("SELECT * FROM carrier_bills WHERE id = ? AND status = 'ready'", [(int)$req->get('bill')])) {
            if (in_array($b['side'], CarrierBillController::sides(), true)) {
                return ['carrier_bills', [$b], $b['ym'], self::billLabel($b)];
            }
        }
        throw new HttpException(404, '원본을 이을 정산을 찾을 수 없습니다.');
    }

    /** 이름만 바꿔 다시 올린 같은 파일: 같은 달, 같은 고객사·카테고리(청구데이터는 같은 업체)의 다른 정산 */
    private static function twins(string $table, array $rows, int $original): array
    {
        $out = [];
        foreach ($rows as $r) {
            if ($table === 'partner_settlements') {
                $same = Db::all('SELECT id, category, customer_list, partner_name FROM partner_settlements WHERE original_id = ? AND id <> ? AND ym = ? AND customer_list = ? AND category <=> ?', [$original, $r['id'], $r['ym'], $r['customer_list'], $r['category']]);
                array_push($out, ...array_map([self::class, 'settleLabel'], $same));
            } else {
                $same = Db::all("SELECT id, carrier_name, kind, side FROM carrier_bills WHERE original_id = ? AND id <> ? AND ym = ? AND side = ? AND status = 'ready'", [$original, $r['id'], $r['ym'], $r['side']]);
                array_push($out, ...array_map([self::class, 'billLabel'], $same));
            }
        }
        return array_values(array_unique($out));
    }

    private static function settleLabel(array $s): string
    {
        return implode(' · ', array_filter([$s['customer_list'], SettlementController::SECTIONS[(string)$s['category']] ?? null, $s['partner_name']]));
    }

    private static function billLabel(array $b): string
    {
        return implode(' · ', [$b['carrier_name'], '청구데이터', $b['side'] === 'sell' ? '매출' : '매입']);
    }

    private static function picked(Request $req): array
    {
        $ids = $req->get('ids');
        $ids = is_array($ids) ? array_values(array_unique(array_filter(array_map(fn($x) => is_scalar($x) ? (int)$x : 0, $ids)))) : [];
        if (!$ids || count($ids) > self::MAX_IDS) {
            throw HttpException::validation(['ids' => $ids ? '한 번에 ' . self::MAX_IDS . '개까지 고를 수 있습니다.' : '파일을 골라 주세요.']);
        }
        $list = Db::all('SELECT * FROM settlement_originals WHERE id IN (' . implode(',', array_fill(0, count($ids), '?')) . ') ORDER BY ym DESC, id DESC', $ids);
        if (count($list) !== count($ids)) {
            throw new HttpException(409, '그사이 지워진 파일이 있습니다. 화면을 새로 고친 뒤 다시 골라 주세요.');
        }
        return $list;
    }

    private static function log(string $action, array $list): void
    {
        Audit::log('settlement', 'original', count($list) === 1 ? (int)$list[0]['id'] : null, $action, ['count' => count($list), 'ids' => array_map('intval', array_column($list, 'id')), 'files' => array_slice(array_column($list, 'original_name'), 0, 20)]);
    }

    private static function guard(): void
    {
        SettlementController::guard();
        try {
            Db::value('SELECT original_id FROM carrier_bills LIMIT 1');
        } catch (\PDOException $e) {
            throw new HttpException(409, '프로그램 업데이트(setup.php 177)를 마친 뒤 쓸 수 있습니다.');
        }
    }

    private static function dir(string $sub = ''): string
    {
        $root = rtrim((string)config('storage_path'), '/') . '/originals';
        $dir = $root . ($sub === '' ? '' : "/$sub");
        if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
            throw new HttpException(500, '저장 폴더를 만들 수 없습니다. storage 폴더의 쓰기 권한을 확인하세요.');
        }
        if (!is_file("$root/.htaccess")) {
            file_put_contents("$root/.htaccess", "Require all denied\n");
        }
        return $dir;
    }
}

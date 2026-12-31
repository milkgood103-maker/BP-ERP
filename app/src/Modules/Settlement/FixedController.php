<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Parts;
use App\Core\Request;
use App\Modules\Profit\ProfitController;
use App\Modules\Transport\AttachmentController;

/**
 * 정산운영 > 고정비 관리 (12-31 사용자): 지게차·파레트·복합기·식대처럼 달마다 나가는 비용.
 * 업체는 거래처 관리에서 협력사 종류 "물류기기"(fixed)로 등록하고, 여기서는 달마다 정산서를 붙이고 단가를 적음.
 * 확정한 것만 손익 관리로 감(ProfitController). 지출 관리(expenses)와는 다른 표라 같은 비용을 두 곳에 적으면 두 번 셈
 */
class FixedController
{
    private const CATEGORIES = ['지게차', '파레트', '복합기', '식대', '정수기', '통신·인터넷', '보안·경비', '청소·폐기물', '소프트웨어', '기타'];
    private const MAX_ROWS = 100;
    private const MAX_FILES = 10;
    private const MAX_BYTES = 15 * 1024 * 1024;
    private const EXTS = ['pdf', 'jpg', 'jpeg', 'png', 'webp', 'heic', 'xlsx', 'xls', 'xlsb', 'xlsm', 'docx', 'doc', 'hwp', 'hwpx'];
    /** 브라우저에서 바로 여는 형식. 나머지는 내려받기만 */
    private const INLINE = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
    /** fixed-layout.js BASE 와 같게 */
    private const COLUMNS = ['category', 'item', 'serial', 'start_on', 'end_on', 'center', 'qty', 'unit', 'price', 'tax', 'amt', 'vat', 'sum', 'note'];
    private const EXTRA = '/^x([1-9]|1[0-2])$/D';
    private const NAME = "COALESCE(NULLIF(p.short_name, ''), p.name)";

    /** 그 달의 업체 목록: 고정비 협력사(거래중) + 그 달에 적은 곳 */
    public function index(Request $req): array
    {
        self::guard();
        $ym = ProfitController::ym((string)$req->query('ym', date('Y-m')));
        $before = date('Y-m', strtotime("$ym-01 -1 month"));
        $bills = $last = [];
        foreach (Db::all("SELECT b.*, (SELECT COUNT(*) FROM fixed_cost_files f WHERE f.bill_id = b.id) AS files,
                (SELECT COUNT(*) FROM fixed_cost_lines l WHERE l.bill_id = b.id AND l.price IS NULL) AS blanks,
                (SELECT GROUP_CONCAT(DISTINCT l.category ORDER BY l.sort SEPARATOR '\n') FROM fixed_cost_lines l WHERE l.bill_id = b.id) AS categories
            FROM fixed_cost_bills b WHERE b.ym IN (?, ?)", [$ym, $before]) as $b) {
            $b['ym'] === $ym ? $bills[(int)$b['partner_id']] = $b : $last[(int)$b['partner_id']] = $b;
        }
        // 운영 수량: 구분마다 수량 합계. 할인(단가 음수)은 물건이 아니라 뺌
        $qty = [];
        foreach (Db::all('SELECT b.ym, b.partner_id, l.category, SUM(l.qty) AS n FROM fixed_cost_lines l JOIN fixed_cost_bills b ON b.id = l.bill_id
            WHERE b.ym IN (?, ?) AND COALESCE(l.price, 0) >= 0 GROUP BY b.ym, b.partner_id, l.category ORDER BY MIN(l.sort)', [$ym, $before]) as $q) {
            $qty[$q['ym']][(int)$q['partner_id']][$q['category']] = (float)$q['n'];
        }
        $rows = [];
        $ids = array_keys($bills) ?: [0];
        $in = implode(',', $ids);
        $seen = [];
        foreach (Db::all('SELECT p.id, ' . self::NAME . " AS name FROM partners p WHERE (p.status = 'active' AND p.is_carrier = 1 AND FIND_IN_SET('fixed', p.carrier_roles)) OR p.id IN ($in) ORDER BY 2, p.id") as $p) {
            $seen[(int)$p['id']] = $p['name'];
        }
        foreach ($bills as $id => $b) {
            $seen[$id] ??= $b['partner_name'];
        }
        foreach ($seen as $id => $name) {
            $b = $bills[$id] ?? null;
            $l = $last[$id] ?? null;
            $rows[] = ['partner_id' => $id, 'name' => $name, 'qty' => (object)($qty[$ym][$id] ?? []), 'last_qty' => (object)($qty[$before][$id] ?? []), 'last' => $l ? (int)$l['supply'] : null, 'categories' => self::names(($b ?? $l)['categories'] ?? '')]
                + ($b ? self::head($b) + ['files' => (int)$b['files'], 'blanks' => (int)$b['blanks']] : ['id' => null, 'status' => 'none']);
        }
        return ['ym' => $ym, 'items' => $rows, 'last_total' => array_sum(array_map(fn($b) => (int)$b['supply'], $last)), 'can_edit' => Auth::can('fixed.edit')];
    }

    /** 한 해: 업체 × 달, 구분 × 달 (공급가) */
    public function year(Request $req): array
    {
        self::guard();
        $year = (string)$req->query('year', date('Y'));
        if (!preg_match('/^20\d\d$/', $year)) {
            throw new HttpException(422, '연도를 확인해 주세요.');
        }
        $between = ["$year-01", "$year-12"];
        $num = fn(array $rows) => array_map(fn($r) => ['won' => (int)$r['won'], 'open' => (int)$r['open']] + $r, $rows);
        return ['year' => $year,
            'partners' => $num(Db::all('SELECT b.partner_id AS k, COALESCE(' . self::NAME . ', b.partner_name) AS name, b.ym, b.supply AS won, b.confirmed_at IS NULL AS open
                FROM fixed_cost_bills b LEFT JOIN partners p ON p.id = b.partner_id WHERE b.ym BETWEEN ? AND ? ORDER BY name, b.partner_id', $between)),
            'categories' => $num(Db::all('SELECT l.category AS k, l.category AS name, b.ym, SUM(l.supply) AS won, MAX(b.confirmed_at IS NULL) AS open
                FROM fixed_cost_lines l JOIN fixed_cost_bills b ON b.id = l.bill_id WHERE b.ym BETWEEN ? AND ? GROUP BY l.category, b.ym ORDER BY l.category', $between)),
            'qty' => array_map(fn($r) => ['n' => (float)$r['n'], 'open' => (int)$r['open']] + $r, Db::all('SELECT l.category, b.partner_id AS k, MAX(COALESCE(' . self::NAME . ', b.partner_name)) AS firm, b.ym, SUM(l.qty) AS n, MAX(b.confirmed_at IS NULL) AS open
                FROM fixed_cost_lines l JOIN fixed_cost_bills b ON b.id = l.bill_id LEFT JOIN partners p ON p.id = b.partner_id
                WHERE b.ym BETWEEN ? AND ? AND COALESCE(l.price, 0) >= 0 GROUP BY l.category, b.partner_id, b.ym ORDER BY l.category, firm, b.partner_id', $between))];
    }

    /** 한 업체의 한 달. 아직 없으면 지난번 품목·단가를 가져와 보여 줌(저장은 안 함) */
    public function show(Request $req): array
    {
        self::guard();
        $ym = ProfitController::ym((string)$req->query('ym', ''));
        $pid = (int)$req->query('partner_id', 0);
        $b = Db::one('SELECT * FROM fixed_cost_bills WHERE ym = ? AND partner_id = ?', [$ym, $pid]);
        $name = Db::value('SELECT ' . self::NAME . ' FROM partners p WHERE p.id = ?', [$pid]) ?: ($b['partner_name'] ?? throw new HttpException(404, '거래처가 없습니다.'));
        $prev = Db::one('SELECT id, ym FROM fixed_cost_bills b WHERE partner_id = ? AND ym < ? AND EXISTS (SELECT 1 FROM fixed_cost_lines l WHERE l.bill_id = b.id) ORDER BY ym DESC LIMIT 1', [$pid, $ym]);
        $old = $prev ? self::lines((int)$prev['id']) : [];
        $used = fn(string $col) => array_column(Db::all("SELECT DISTINCT $col AS x FROM fixed_cost_lines WHERE $col IS NOT NULL ORDER BY 1 LIMIT 300"), 'x');
        return ['ym' => $ym, 'partner_id' => $pid, 'name' => $name, 'layout' => json_decode((string)Db::value('SELECT layout FROM fixed_cost_layouts WHERE partner_id = ?', [$pid]), true), 'prev' => $prev ? ['ym' => $prev['ym'], 'lines' => $old] : null,
            'months' => self::months($pid, $ym), 'can_edit' => Auth::can('fixed.edit'), 'centers' => ProfitController::centers(), 'items' => $used('item'),
            'categories' => array_values(array_unique([...self::CATEGORIES, ...$used('category')]))]
            + ($b ? self::head($b) + ['lines' => self::lines((int)$b['id']), 'files' => self::files((int)$b['id'])] : ['id' => null, 'status' => 'none', 'version' => 0, 'vat_manual' => 0, 'vat' => 0, 'memo' => null, 'lines' => $old, 'files' => []]);
    }

    /** {ym, partner_id, version, lines, vat_manual, vat, memo, confirm} */
    public function save(Request $req): array
    {
        self::guard();
        $in = $req->input();
        $ym = ProfitController::ym((string)Input::str($in, 'ym', 7));
        $pid = (int)($in['partner_id'] ?? 0);
        $lines = self::validate($in['lines'] ?? null);
        $sum = FixedMath::total($lines);
        $manual = Input::bool($in, 'vat_manual');
        if ($manual) {
            $vat = str_replace([',', ' '], '', (string)($in['vat'] ?? ''));
            if (!preg_match('/^-?\d{1,12}$/', $vat)) {
                throw HttpException::validation(['vat' => '부가세를 숫자로 적어 주세요.']);
            }
            $sum['vat'] = (int)$vat;
        }
        $confirm = Input::bool($in, 'confirm');
        if ($confirm) {
            self::ready($lines);
        }
        $id = Db::transaction(function () use ($in, $ym, $pid, $lines, $sum, $manual, $confirm) {
            $p = Db::one('SELECT ' . self::NAME . ' AS name FROM partners p WHERE p.id = ? FOR UPDATE', [$pid]); // 같은 업체를 두 사람이 처음 저장할 때 차례대로
            $b = Db::one('SELECT * FROM fixed_cost_bills WHERE ym = ? AND partner_id = ? FOR UPDATE', [$ym, $pid]);
            if (!$p && !$b) {
                throw new HttpException(404, '거래처가 없습니다.');
            }
            if ((int)($in['version'] ?? 0) !== (int)($b['version'] ?? 0)) {
                throw new HttpException(409, '다른 직원이 먼저 고쳤습니다. 닫았다가 다시 열어 확인해 주세요.');
            }
            if ($b && $b['confirmed_at']) {
                throw new HttpException(409, '확정한 고정비입니다. 확정을 풀고 고쳐 주세요.');
            }
            $data = ['partner_name' => $p['name'] ?? $b['partner_name'], 'vat_manual' => $manual, 'memo' => Input::str($in, 'memo', 500)] + $sum
                + ($confirm ? ['confirmed_at' => date('Y-m-d H:i:s'), 'confirmed_by' => Auth::id()] : []);
            $before = [];
            if ($b) {
                $id = (int)$b['id'];
                $before = self::lines($id);
                Db::update('fixed_cost_bills', $data + ['version' => (int)$b['version'] + 1, 'updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], $id);
                Db::query('DELETE FROM fixed_cost_lines WHERE bill_id = ?', [$id]);
            } else {
                $id = Db::insert('fixed_cost_bills', ['ym' => $ym, 'partner_id' => $pid, 'created_by' => Auth::id()] + $data);
            }
            foreach ($lines as $i => $l) {
                Db::insert('fixed_cost_lines', ['bill_id' => $id, 'sort' => $i, 'supply' => FixedMath::line($l['price'], $l['qty'], $l['tax'])[0]] + $l);
            }
            Audit::log('settlement', 'fixed_cost', $id, $b ? 'update' : 'create', ['ym' => $ym, 'partner' => $data['partner_name'], 'supply' => [(int)($b['supply'] ?? 0), $sum['supply']], 'vat' => $sum['vat'], 'confirm' => $confirm] + ($before ? ['lines_before' => $before] : []));
            return $id;
        });
        return ['id' => $id, 'version' => (int)Db::value('SELECT version FROM fixed_cost_bills WHERE id = ?', [$id])];
    }

    /** 업체의 정산서 양식에 맞춘 머리글 {partner_id, layout: {category, columns: [{k, name, on}]}}. 보여 주는 방식일 뿐이라 확정한 달이 있어도 바꿀 수 있음 (12-31 사용자, 167) */
    public function layout(Request $req): array
    {
        self::guard();
        $in = $req->input();
        $pid = (int)($in['partner_id'] ?? 0);
        $l = is_array($in['layout'] ?? null) ? $in['layout'] : [];
        if (!Db::value('SELECT 1 FROM partners WHERE id = ?', [$pid])) {
            throw new HttpException(404, '거래처가 없습니다.');
        }
        $cols = [];
        foreach (is_array($l['columns'] ?? null) ? $l['columns'] : [] as $c) {
            $k = is_array($c) && is_string($c['k'] ?? null) ? $c['k'] : '';
            if (!in_array($k, self::COLUMNS, true) && !preg_match(self::EXTRA, $k)) {
                throw new HttpException(422, '모르는 칸이 있습니다. 새로고침한 뒤 다시 해 주세요.');
            }
            $name = Input::str($c, 'name', 30) ?? throw HttpException::validation(['columns' => '칸 이름을 적어 주세요.']);
            $cols[$k] = ['k' => $k, 'name' => $name, 'on' => empty($c['on']) ? 0 : 1];
        }
        if (!$cols) {
            throw HttpException::validation(['columns' => '칸을 하나 이상 두어 주세요.']);
        }
        $data = ['category' => Input::str($l, 'category', 30) ?? '', 'columns' => array_values($cols)];
        Db::query('INSERT INTO fixed_cost_layouts (partner_id, layout, updated_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE layout = VALUES(layout), updated_by = VALUES(updated_by)', [$pid, json_encode($data, JSON_UNESCAPED_UNICODE), Auth::id()]);
        Audit::log('settlement', 'fixed_layout', $pid, 'update', $data);
        return ['layout' => $data];
    }

    /** {on: 1 확정 / 0 풀기} */
    public function confirm(Request $req): array
    {
        self::guard();
        $on = Input::bool($req->input(), 'on');
        Db::transaction(function () use ($req, $on) {
            $b = self::find($req->id(), true);
            if ($on === ($b['confirmed_at'] ? 1 : 0)) {
                return;
            }
            if ($on) {
                self::ready(self::lines((int)$b['id']));
            } elseif ($b['paid_on']) {
                throw new HttpException(409, '지급 완료한 달입니다. 지급 완료를 먼저 취소해 주세요.');
            }
            self::touch($b, ['confirmed_at' => $on ? date('Y-m-d H:i:s') : null, 'confirmed_by' => $on ? Auth::id() : null], $on ? 'confirm' : 'release');
        });
        return ['ok' => true];
    }

    /** {paid_on: 날짜, 비우면 취소} */
    public function paid(Request $req): array
    {
        self::guard();
        $on = Input::datetime($req->input(), 'paid_on');
        Db::transaction(function () use ($req, $on) {
            $b = self::find($req->id(), true);
            if (!$b['confirmed_at']) {
                throw new HttpException(409, '확정한 뒤에 지급 완료로 표시할 수 있습니다.');
            }
            self::touch($b, ['paid_on' => $on ? substr($on, 0, 10) : null], 'paid');
        });
        return ['ok' => true];
    }

    public function destroy(Request $req): array
    {
        self::guard();
        $names = Db::transaction(function () use ($req) {
            $b = self::find($req->id(), true);
            if ($b['confirmed_at']) {
                throw new HttpException(409, '확정한 고정비는 지울 수 없습니다. 확정을 먼저 풀어 주세요.');
            }
            $names = array_column(Db::all('SELECT stored_name FROM fixed_cost_files WHERE bill_id = ?', [$b['id']]), 'stored_name');
            Audit::log('settlement', 'fixed_cost', (int)$b['id'], 'delete', ['ym' => $b['ym'], 'partner' => $b['partner_name'], 'supply' => (int)$b['supply'], 'lines' => self::lines((int)$b['id']), 'files' => count($names)]);
            Db::query('DELETE FROM fixed_cost_bills WHERE id = ?', [$b['id']]);
            return $names;
        });
        foreach ($names as $n) {
            @unlink(self::dir() . '/' . $n);
        }
        return ['ok' => true];
    }

    // ───────── 정산서 파일 ─────────

    /** 확정한 뒤에도 붙일 수 있음 (세금계산서가 나중에 오는 때). 지우기는 확정을 풀어야 함 */
    public function addFiles(Request $req): array
    {
        self::guard();
        $id = (int)self::find($req->id())['id'];
        $files = $req->files('files') ?: throw HttpException::validation(['files' => '올릴 파일을 골라 주세요.']);
        if (count($files) + (int)Db::value('SELECT COUNT(*) FROM fixed_cost_files WHERE bill_id = ?', [$id]) > self::MAX_FILES) {
            throw HttpException::validation(['files' => '한 달에 파일을 ' . self::MAX_FILES . '개까지 붙일 수 있습니다.']);
        }
        foreach ($files as &$f) { // 하나라도 못 받는 파일이면 아무것도 저장하지 않음
            $f['ext'] = strtolower(pathinfo((string)$f['name'], PATHINFO_EXTENSION));
            if ($f['error'] !== UPLOAD_ERR_OK || $f['size'] > self::MAX_BYTES) {
                throw HttpException::validation(['files' => $f['name'] . ': 15MB 이하만 올릴 수 있습니다.']);
            }
            if (!in_array($f['ext'], self::EXTS, true)) {
                throw HttpException::validation(['files' => $f['name'] . ': PDF, 엑셀, 워드, 한글, 사진만 올릴 수 있습니다.']);
            }
        }
        unset($f);
        $sub = date('Y');
        if (!is_dir(self::dir() . "/$sub") && !@mkdir(self::dir() . "/$sub", 0775, true) && !is_dir(self::dir() . "/$sub")) {
            throw new HttpException(500, '저장 폴더를 만들 수 없습니다.');
        }
        foreach ($files as $f) {
            $name = "$sub/" . bin2hex(random_bytes(12)) . '.' . $f['ext'];
            $path = self::dir() . "/$name";
            $mime = (new \finfo(FILEINFO_MIME_TYPE))->file($f['tmp_name']) ?: 'application/octet-stream';
            if (!Parts::move($f['tmp_name'], $path)) {
                throw new HttpException(500, '파일 저장에 실패했습니다.');
            }
            AttachmentController::shrinkImage($path, $mime);
            clearstatcache(true, $path);
            Db::insert('fixed_cost_files', ['bill_id' => $id, 'stored_name' => $name, 'original_name' => mb_substr((string)$f['name'], 0, 255), 'mime' => mb_substr($mime, 0, 100), 'size_bytes' => (int)filesize($path), 'uploaded_by' => Auth::id()]);
        }
        Audit::log('settlement', 'fixed_cost', $id, 'attach', ['files' => array_column($files, 'name')]);
        return ['files' => self::files($id)];
    }

    public function file(Request $req): void
    {
        self::guard();
        $f = self::findFile($req->id());
        $path = self::dir() . '/' . $f['stored_name'];
        if (!is_file($path)) {
            throw new HttpException(404, '파일이 없습니다.');
        }
        $inline = in_array($f['mime'], self::INLINE, true);
        header('Content-Type: ' . ($inline ? $f['mime'] : 'application/octet-stream'));
        header('X-Content-Type-Options: nosniff');
        header('Content-Length: ' . filesize($path));
        header('Cache-Control: private, no-store');
        header('Content-Disposition: ' . ($inline ? 'inline' : 'attachment') . "; filename*=UTF-8''" . rawurlencode($f['original_name']));
        readfile($path);
    }

    public function removeFile(Request $req): array
    {
        self::guard();
        $f = self::findFile($req->id());
        if (self::find((int)$f['bill_id'])['confirmed_at']) {
            throw new HttpException(409, '확정한 달의 정산서는 지울 수 없습니다. 확정을 먼저 풀어 주세요.');
        }
        Db::query('DELETE FROM fixed_cost_files WHERE id = ?', [$f['id']]);
        @unlink(self::dir() . '/' . $f['stored_name']);
        Audit::log('settlement', 'fixed_cost', (int)$f['bill_id'], 'detach', ['file' => $f['original_name']]);
        return ['files' => self::files((int)$f['bill_id'])];
    }

    // ───────── 도우미 ─────────

    private static function validate($list): array
    {
        $list = is_array($list) ? array_values($list) : [];
        if (count($list) > self::MAX_ROWS) {
            throw HttpException::validation(['lines' => '한 달에 ' . self::MAX_ROWS . '행까지 적을 수 있습니다.']);
        }
        $out = [];
        $clean = fn($v) => str_replace([',', ' ', '원'], '', (string)$v);
        foreach ($list as $i => $r) {
            $extra = [];
            foreach (is_array($r) && is_array($r['extra'] ?? null) ? array_filter($r['extra'], 'is_scalar') : [] as $k => $v) {
                if (preg_match(self::EXTRA, (string)$k) && ($v = Input::str(['v' => $v], 'v', 100)) !== null) {
                    $extra[$k] = $v;
                }
            }
            $r = is_array($r) ? array_filter($r, 'is_scalar') : [];
            $l = ['category' => Input::str($r, 'category', 30), 'item' => Input::str($r, 'item', 100), 'center' => Input::str($r, 'center', 100), 'unit' => Input::str($r, 'unit', 100), 'note' => Input::str($r, 'note', 200),
                'serial' => Input::str($r, 'serial', 60), 'start_on' => Input::str($r, 'start_on', 10), 'end_on' => Input::str($r, 'end_on', 10),
                'tax' => isset(FixedMath::TAX[$r['tax'] ?? '']) ? $r['tax'] : 'add'];
            [$price, $qty] = [$clean($r['price'] ?? ''), $clean($r['qty'] ?? '')];
            if ($price === '' && $l['item'] === null && $l['note'] === null && $l['category'] === null && $l['serial'] === null && !$extra) {
                continue; // 빈 행
            }
            $at = ($i + 1) . '번째 행: ';
            if ($l['category'] === null) {
                throw HttpException::validation(['lines' => $at . '구분을 적어 주세요. (예: 지게차, 파레트, 복합기, 식대)']);
            }
            foreach (['start_on' => '시작일', 'end_on' => '종료일'] as $k => $n) {
                if ($l[$k] !== null && (!preg_match('/^(20\d\d)-(\d\d)-(\d\d)$/D', $l[$k], $d) || !checkdate((int)$d[2], (int)$d[3], (int)$d[1]))) {
                    throw HttpException::validation(['lines' => $at . $n . '을 확인해 주세요.']);
                }
            }
            if ($l['start_on'] && $l['end_on'] && $l['end_on'] < $l['start_on']) {
                throw HttpException::validation(['lines' => $at . '종료일이 시작일보다 빠릅니다.']);
            }
            if ($price !== '' && !preg_match('/^-?\d{1,11}(\.\d{1,2})?$/', $price)) {
                throw HttpException::validation(['lines' => $at . '단가는 숫자로 적어 주세요. 소수는 둘째 자리까지입니다.']);
            }
            if ($qty !== '' && !preg_match('/^\d{1,9}(\.\d{1,2})?$/', $qty)) {
                throw HttpException::validation(['lines' => $at . '수량은 숫자로 적어 주세요. 소수는 둘째 자리까지입니다.']);
            }
            $l['price'] = $price === '' ? null : (float)$price;
            $l['qty'] = $qty === '' ? 1.0 : (float)$qty;
            if (abs((float)$l['price'] * $l['qty']) >= 1e12) {
                throw HttpException::validation(['lines' => $at . '금액이 너무 큽니다. 단가와 수량을 확인해 주세요.']);
            }
            $l['extra'] = $extra ? json_encode($extra, JSON_UNESCAPED_UNICODE) : null;
            $out[] = $l;
        }
        return $out;
    }

    private static function ready(array $lines): void
    {
        if (!$lines) {
            throw HttpException::validation(['lines' => '확정하려면 품목과 단가를 한 행 이상 적어 주세요.']);
        }
        foreach ($lines as $i => $l) {
            if ($l['price'] === null) {
                throw HttpException::validation(['lines' => ($i + 1) . '번째 행의 단가를 적어야 확정할 수 있습니다.']);
            }
        }
    }

    private static function touch(array $b, array $data, string $what): void
    {
        Db::update('fixed_cost_bills', $data + ['version' => (int)$b['version'] + 1, 'updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], (int)$b['id']);
        Audit::log('settlement', 'fixed_cost', (int)$b['id'], $what, ['ym' => $b['ym'], 'partner' => $b['partner_name']] + $data);
    }

    private static function head(array $b): array
    {
        return ['id' => (int)$b['id'], 'version' => (int)$b['version'], 'supply' => (int)$b['supply'], 'vat' => (int)$b['vat'], 'vat_manual' => (int)$b['vat_manual'], 'memo' => $b['memo'], 'paid_on' => $b['paid_on'],
            'status' => $b['paid_on'] ? 'paid' : ($b['confirmed_at'] ? 'done' : 'open')];
    }

    private static function lines(int $id): array
    {
        return array_map(fn($l) => ['qty' => (float)$l['qty'], 'price' => $l['price'] === null ? null : (float)$l['price'], 'extra' => (object)(json_decode((string)$l['extra'], true) ?: [])] + $l,
            Db::all('SELECT category, item, serial, start_on, end_on, center, qty, unit, price, tax, note, extra FROM fixed_cost_lines WHERE bill_id = ? ORDER BY sort, id', [$id]));
    }

    /** 품목을 불러올 수 있는 이 업체의 다른 달 (12-31 사용자) */
    private static function months(int $pid, string $ym): array
    {
        return array_map(fn($r) => ['ym' => $r['ym'], 'supply' => (int)$r['supply'], 'count' => (int)$r['n'], 'items' => $r['items'], 'open' => (int)$r['open']],
            Db::all("SELECT b.ym, b.supply, b.confirmed_at IS NULL AS open, COUNT(*) AS n, SUBSTRING_INDEX(GROUP_CONCAT(COALESCE(l.item, l.category) ORDER BY l.sort, l.id SEPARATOR ', '), ', ', 3) AS items
                FROM fixed_cost_bills b JOIN fixed_cost_lines l ON l.bill_id = b.id WHERE b.partner_id = ? AND b.ym <> ? GROUP BY b.id, b.ym, b.supply, b.confirmed_at ORDER BY b.ym DESC LIMIT 60", [$pid, $ym]));
    }

    private static function files(int $id): array
    {
        return array_map(fn($f) => ['id' => (int)$f['id'], 'name' => $f['original_name'], 'size' => (int)$f['size_bytes'], 'inline' => in_array($f['mime'], self::INLINE, true)],
            Db::all('SELECT id, original_name, mime, size_bytes FROM fixed_cost_files WHERE bill_id = ? ORDER BY id', [$id]));
    }

    private static function names(?string $v): array
    {
        return array_values(array_filter(explode("\n", (string)$v), 'strlen'));
    }

    private static function find(int $id, bool $lock = false): array
    {
        return Db::one('SELECT * FROM fixed_cost_bills WHERE id = ?' . ($lock ? ' FOR UPDATE' : ''), [$id]) ?: throw new HttpException(404, '없는 고정비입니다.');
    }

    private static function findFile(int $id): array
    {
        return Db::one('SELECT * FROM fixed_cost_files WHERE id = ?', [$id]) ?: throw new HttpException(404, '파일이 없습니다.');
    }

    private static function guard(): void
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        try { // 업로드 뒤 setup.php(169) 전
            Db::value('SELECT serial FROM fixed_cost_lines LIMIT 1');
        } catch (\PDOException $e) {
            throw in_array($e->getCode(), ['42S02', '42S22'], true) ? new HttpException(409, '프로그램 업데이트(setup.php)를 마친 뒤 쓸 수 있습니다.') : $e;
        }
    }

    private static function dir(): string
    {
        return rtrim((string)config('storage_path'), '/') . '/fixed-costs';
    }
}

<?php
declare(strict_types=1);

namespace App\Modules\Quote;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Parts;
use App\Core\Request;
use App\Modules\Transport\AttachmentController;

/**
 * 협력사 견적 (12-29 사용자): 받은 견적을 등록해 두고 단가를 비교, 견적 등록에서 원가로 참조.
 * 우리 원가라 조회부터 quote.cost 가 필요하고, 고객사에 나가는 견적서에는 아무것도 넣지 않음.
 */
class VendorQuoteController
{
    public const STATUSES = ['review' => '검토중', 'chosen' => '채택', 'rejected' => '미채택'];
    /** 처음 보여 주는 분류. 직접 적은 분류도 다음부터 목록에 나옴. 운송비는 수송 단가에서 관리 */
    private const CATEGORIES = ['택배비', '도급비', '인력비', '지게차', '파레트 임대', '창고·보관 임대', '입출고·작업비', '설치비', '시설·장비', '부자재', '시스템', '폐기물 처리', '기타'];
    private const UNITS = ['건', '박스', '개', '파레트', '대/월', '개/월', '평/월', '인/일', '인/월', '시간', '월', '식'];
    private const MAX_ROWS = 300;
    /** 카테고리마다 단가 하나가 한 줄이라 행보다 많음 (170) */
    private const MAX_PRICES = 2000;
    private const MAX_FILES = 10;
    private const MAX_BYTES = 15 * 1024 * 1024;
    private const EXTS = ['pdf', 'jpg', 'jpeg', 'png', 'webp', 'heic', 'xlsx', 'xls', 'xlsb', 'xlsm', 'docx', 'doc', 'pptx', 'hwp', 'hwpx'];
    /** 브라우저에서 바로 여는 형식. 나머지는 내려받기만 */
    private const INLINE = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
    private const VENDOR = "COALESCE(NULLIF(p.short_name, ''), p.name, v.vendor_name)";

    public function meta(Request $req): array
    {
        self::allow();
        $used = fn(string $col) => array_column(Db::all("SELECT $col AS x FROM vendor_quote_items WHERE $col IS NOT NULL GROUP BY $col ORDER BY COUNT(*) DESC LIMIT 300"), 'x');
        $partners = Db::all("SELECT COALESCE(NULLIF(short_name, ''), name) AS name, is_customer, is_carrier, is_operator, is_labor FROM partners WHERE status = 'active' ORDER BY 1");
        return [
            'statuses' => self::STATUSES,
            'categories' => array_values(array_unique(array_merge(self::CATEGORIES, $used('category')))),
            'units' => array_values(array_unique(array_merge(self::UNITS, $used('unit')))),
            'items' => $used('item'),
            'specs' => $used('spec'),
            'kinds' => $used('price_kind'),
            'vendors' => array_values(array_unique(array_merge(
                array_column(array_filter($partners, fn($p) => $p['is_carrier'] || $p['is_operator'] || $p['is_labor']), 'name'),
                array_column($partners, 'name') // 구분이 협력사가 아니어도 등록된 거래처면 뒤쪽에
            ))),
            'customers' => array_values(array_unique(array_column(array_filter($partners, fn($p) => $p['is_customer']), 'name'))),
        ];
    }

    public function index(Request $req): array
    {
        self::allow();
        $where = '1=1';
        $p = [];
        if ($q = trim((string)$req->query('q', ''))) {
            $like = '%' . addcslashes($q, '%_\\') . '%';
            $where .= " AND (CONCAT_WS(' ', " . self::VENDOR . ', v.title, v.customer_name, v.memo) LIKE ? OR EXISTS (SELECT 1 FROM vendor_quote_items i WHERE i.quote_id = v.id AND CONCAT_WS(\' \', i.category, i.item, i.spec, i.price_kind, i.note) LIKE ?))';
            array_push($p, $like, $like);
        }
        if (isset(self::STATUSES[$status = (string)$req->query('status', '')])) {
            $where .= ' AND v.status = ?';
            $p[] = $status;
        }
        if ($cat = trim((string)$req->query('category', ''))) {
            $where .= ' AND EXISTS (SELECT 1 FROM vendor_quote_items i WHERE i.quote_id = v.id AND i.category = ?)';
            $p[] = $cat;
        }
        $rows = Db::all('SELECT v.id, ' . self::VENDOR . " AS vendor, v.title, v.quote_date, v.valid_until, v.customer_name, v.status, u.name AS created_name,
                (SELECT GROUP_CONCAT(DISTINCT i.category ORDER BY i.sort SEPARATOR '\n') FROM vendor_quote_items i WHERE i.quote_id = v.id) AS categories,
                (SELECT COUNT(*) FROM vendor_quote_items i WHERE i.quote_id = v.id) AS item_count,
                (SELECT COUNT(*) FROM vendor_quote_files f WHERE f.quote_id = v.id) AS file_count
            FROM vendor_quotes v LEFT JOIN partners p ON p.id = v.vendor_partner_id LEFT JOIN users u ON u.id = v.created_by
            WHERE $where ORDER BY v.quote_date DESC, v.id DESC LIMIT 500", $p);
        return ['items' => array_map(fn($r) => ['id' => (int)$r['id'], 'categories' => array_values(array_filter(explode("\n", (string)$r['categories']), 'strlen')), 'item_count' => (int)$r['item_count'], 'file_count' => (int)$r['file_count']] + $r, $rows)];
    }

    /** 단가가 적힌 모든 줄 (최근 견적 먼저). 묶고 비교하는 것은 화면(vendor-compare.js). price 는 부가세 별도로 맞춘 값 */
    public function lines(Request $req): array
    {
        self::allow();
        $rows = Db::all('SELECT i.id, i.quote_id, i.category, i.item, i.spec, i.price_kind, i.unit, i.price, i.note, v.vat_included, v.quote_date, v.valid_until, v.status, v.title, v.customer_name, ' . self::VENDOR . ' AS vendor
            FROM vendor_quote_items i JOIN vendor_quotes v ON v.id = i.quote_id LEFT JOIN partners p ON p.id = v.vendor_partner_id
            WHERE i.price IS NOT NULL ORDER BY v.quote_date DESC, v.id DESC, i.sort LIMIT 5000');
        return ['items' => array_map(fn($r) => ['id' => (int)$r['id'], 'quote_id' => (int)$r['quote_id'], 'vat_included' => (int)$r['vat_included'],
            'price' => $r['vat_included'] ? (int)round($r['price'] / 1.1) : $r['price'] + 0] + $r, $rows), 'currents' => CurrentController::all()];
    }

    public function show(Request $req): array
    {
        self::allow();
        $v = self::find($req->id());
        $id = (int)$v['id'];
        return ['id' => $id, 'version' => (int)$v['version'], 'vat_included' => (int)$v['vat_included'],
            'items' => array_map(fn($r) => ['price' => $r['price'] === null ? null : $r['price'] + 0] + $r, Db::all('SELECT category, item, spec, price_kind, unit, price, note FROM vendor_quote_items WHERE quote_id = ? ORDER BY sort, id', [$id])),
            'files' => self::files($id),
        ] + array_intersect_key($v, array_flip(['vendor_name', 'title', 'quote_date', 'valid_until', 'customer_name', 'contact', 'memo', 'status']));
    }

    public function store(Request $req): array
    {
        self::allow('quote.edit');
        [$head, $rows] = self::validate($req->input());
        $id = Db::transaction(function () use ($head, $rows) {
            $id = Db::insert('vendor_quotes', $head + ['created_by' => Auth::id()]);
            self::insertItems($id, $rows);
            Audit::log('quote', 'vendor_quote', $id, 'create', ['vendor' => $head['vendor_name'], 'title' => $head['title'], 'rows' => count($rows)]);
            return $id;
        });
        return ['id' => $id];
    }

    public function update(Request $req): array
    {
        self::allow('quote.edit');
        $id = $req->id();
        $in = $req->input();
        [$head, $rows] = self::validate($in, self::find($id));
        Db::transaction(function () use ($id, $in, $head, $rows) {
            $v = self::find($id, true);
            if ((int)($in['version'] ?? 0) !== (int)$v['version']) {
                throw new HttpException(409, '다른 직원이 먼저 고친 견적입니다. 새로 열어 확인한 뒤 다시 저장하세요.');
            }
            $before = Db::all('SELECT category, item, spec, price_kind, unit, price, note FROM vendor_quote_items WHERE quote_id = ? ORDER BY sort, id', [$id]);
            Db::update('vendor_quotes', $head + ['version' => (int)$v['version'] + 1, 'updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], $id);
            Db::query('DELETE FROM vendor_quote_items WHERE quote_id = ?', [$id]);
            self::insertItems($id, $rows);
            // 바뀌거나 없어진 단가 줄은 이력에 남김
            $flat = fn(array $list) => array_map(fn($r) => json_encode(['price' => $r['price'] === null ? null : (float)$r['price']] + $r, JSON_UNESCAPED_UNICODE), $list);
            $gone = array_values(array_diff($flat($before), $flat($rows)));
            Audit::log('quote', 'vendor_quote', $id, 'update', Audit::diff($v, $head) + ($gone ? ['items_before' => $gone] : []));
        });
        return ['id' => $id];
    }

    public function status(Request $req): array
    {
        self::allow('quote.edit');
        $to = (string)$req->get('status');
        if (!isset(self::STATUSES[$to])) {
            throw HttpException::validation(['status' => '상태가 올바르지 않습니다.']);
        }
        $id = $req->id();
        Db::transaction(function () use ($id, $to) {
            $v = self::find($id, true);
            Db::update('vendor_quotes', ['status' => $to, 'version' => (int)$v['version'] + 1, 'updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], $id);
            Audit::log('quote', 'vendor_quote', $id, 'status', ['status' => [$v['status'], $to]]);
        });
        return ['ok' => true];
    }

    public function destroy(Request $req): array
    {
        self::allow('quote.delete');
        $id = $req->id();
        $v = self::find($id);
        $files = Db::all('SELECT stored_name FROM vendor_quote_files WHERE quote_id = ?', [$id]);
        $items = Db::all('SELECT category, item, spec, price_kind, unit, price, note FROM vendor_quote_items WHERE quote_id = ? ORDER BY sort, id', [$id]);
        Db::query('DELETE FROM vendor_quotes WHERE id = ?', [$id]);
        foreach ($files as $f) {
            @unlink(self::dir() . '/' . $f['stored_name']);
        }
        Audit::log('quote', 'vendor_quote', $id, 'delete', ['vendor' => $v['vendor_name'], 'title' => $v['title'], 'items' => $items]);
        return ['ok' => true];
    }

    /** 받은 견적서 원본 (PDF·엑셀·사진) */
    public function addFiles(Request $req): array
    {
        self::allow('quote.edit');
        $id = (int)self::find($req->id())['id'];
        $files = $req->files('files') ?: throw HttpException::validation(['files' => '올릴 파일을 골라 주세요.']);
        if (count($files) + (int)Db::value('SELECT COUNT(*) FROM vendor_quote_files WHERE quote_id = ?', [$id]) > self::MAX_FILES) {
            throw HttpException::validation(['files' => '한 견적에는 파일을 ' . self::MAX_FILES . '개까지 붙일 수 있습니다.']);
        }
        // 하나라도 못 받는 파일이면 아무것도 저장하지 않음
        foreach ($files as &$f) {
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
            Db::insert('vendor_quote_files', ['quote_id' => $id, 'stored_name' => $name, 'original_name' => mb_substr((string)$f['name'], 0, 255), 'mime' => mb_substr($mime, 0, 100), 'size_bytes' => (int)filesize($path), 'uploaded_by' => Auth::id()]);
        }
        Audit::log('quote', 'vendor_quote', $id, 'attach', ['files' => array_column($files, 'name')]);
        return ['files' => self::files($id)];
    }

    public function file(Request $req): void
    {
        self::allow();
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
        self::allow('quote.edit');
        $f = self::findFile($req->id());
        Db::query('DELETE FROM vendor_quote_files WHERE id = ?', [$f['id']]);
        @unlink(self::dir() . '/' . $f['stored_name']);
        Audit::log('quote', 'vendor_quote', (int)$f['quote_id'], 'detach', ['file' => $f['original_name']]);
        return ['files' => self::files((int)$f['quote_id'])];
    }

    /** @return array{0: array, 1: array<int, array>} */
    private static function validate(array $in, array $was = []): array
    {
        $day = fn(string $k) => ($x = Input::datetime($in, $k)) ? substr($x, 0, 10) : null;
        $head = [
            'vendor_name' => Input::str($in, 'vendor_name', 100),
            'title' => Input::str($in, 'title', 200),
            'quote_date' => $day('quote_date'),
            'valid_until' => $day('valid_until'),
            'vat_included' => Input::bool($in, 'vat_included'),
            'customer_name' => Input::str($in, 'customer_name', 100),
            'contact' => Input::str($in, 'contact', 100),
            'memo' => Input::str($in, 'memo', 1000),
        ];
        Input::required($head, ['vendor_name' => '협력사', 'title' => '제목', 'quote_date' => '견적일']);
        if ($head['valid_until'] && $head['valid_until'] < $head['quote_date']) {
            throw HttpException::validation(['valid_until' => '유효기한이 견적일보다 빠릅니다.']);
        }
        foreach (['vendor_name' => '협력사', 'customer_name' => '관련 고객사'] as $k => $l) { // 등록된 거래처만 (12-31 사용자)
            $head[$k] = \App\Modules\Core\Names::partner($head[$k], $k, $l, $was[$k] ?? null);
        }
        $head['vendor_partner_id'] = Db::value("SELECT id FROM partners WHERE COALESCE(NULLIF(short_name, ''), name) = ? ORDER BY status = 'active' DESC, id LIMIT 1", [$head['vendor_name']]) ?: null;
        $list = is_array($in['items'] ?? null) ? array_values($in['items']) : [];
        $no = fn($r, int $i) => is_array($r) && is_int($r['row'] ?? null) && $r['row'] > 0 ? $r['row'] : $i + 1; // 화면의 행 번호
        if (count($list) > self::MAX_PRICES || count(array_unique(array_map($no, $list, array_keys($list)))) > self::MAX_ROWS) {
            throw HttpException::validation(['items' => '한 견적은 ' . self::MAX_ROWS . '행, 단가 ' . self::MAX_PRICES . '개까지 적을 수 있습니다.']);
        }
        $rows = [];
        foreach ($list as $i => $r) {
            $at = $no($r, $i) . '번째 행: ';
            $r = is_array($r) ? array_filter($r, 'is_scalar') : [];
            $row = ['category' => Input::str($r, 'category', 30), 'item' => Input::str($r, 'item', 100), 'spec' => Input::str($r, 'spec', 100), 'price_kind' => Input::str($r, 'price_kind', 50), 'unit' => Input::str($r, 'unit', 30), 'price' => null, 'note' => Input::str($r, 'note', 300)];
            $price = str_replace([',', ' ', '원'], '', (string)($r['price'] ?? ''));
            if ($price === '' && !array_filter(array_diff_key($row, ['category' => 1, 'unit' => 1, 'price_kind' => 1]))) {
                continue; // 분류·단위·카테고리만 남은 빈 행
            }
            if ($price !== '') {
                if (!preg_match('/^\d{1,11}(\.\d{1,2})?$/', $price)) {
                    throw HttpException::validation(['items' => $at . '단가에는 0 이상의 숫자만 적을 수 있습니다. 숫자가 아니면 조건 칸에 적어 주세요.']);
                }
                $row['price'] = $price + 0;
            }
            if (!$row['category'] || !$row['item']) {
                throw HttpException::validation(['items' => $at . '분류와 품목을 적어 주세요.']);
            }
            $rows[] = $row;
        }
        if (!$rows) {
            throw HttpException::validation(['items' => '받은 단가를 한 행 이상 적어 주세요.']);
        }
        return [$head, $rows];
    }

    private static function insertItems(int $id, array $rows): void
    {
        foreach ($rows as $i => $r) {
            Db::insert('vendor_quote_items', ['quote_id' => $id, 'sort' => $i] + $r);
        }
    }

    private static function files(int $id): array
    {
        return array_map(fn($f) => ['id' => (int)$f['id'], 'name' => $f['original_name'], 'size' => (int)$f['size_bytes'], 'inline' => in_array($f['mime'], self::INLINE, true)],
            Db::all('SELECT id, original_name, mime, size_bytes FROM vendor_quote_files WHERE quote_id = ? ORDER BY id', [$id]));
    }

    private static function allow(?string $also = null): void
    {
        QuoteController::internal();
        Auth::require('quote.cost');
        if ($also) {
            Auth::require($also);
        }
    }

    private static function find(int $id, bool $lock = false): array
    {
        return Db::one('SELECT * FROM vendor_quotes WHERE id = ?' . ($lock ? ' FOR UPDATE' : ''), [$id]) ?: throw new HttpException(404, '협력사 견적을 찾을 수 없습니다.');
    }

    private static function findFile(int $id): array
    {
        return Db::one('SELECT * FROM vendor_quote_files WHERE id = ?', [$id]) ?: throw new HttpException(404, '파일이 없습니다.');
    }

    private static function dir(): string
    {
        return rtrim((string)config('storage_path'), '/') . '/vendor-quotes';
    }
}

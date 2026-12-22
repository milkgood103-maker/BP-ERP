<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Core\CenterController;
use App\Modules\Quote\QuoteController;

/**
 * 정산관리 (12-22 사용자): 협력사가 보낸 정산본을 올려 계약 하불 단가와 비교하고, 오차를 처리한 뒤 확정.
 *  - 엑셀은 브라우저가 읽어 줄만 보냄. 원본 파일·전화번호·상세 주소는 저장하지 않음
 *  - 금액이 모두 하불 단가라 settle.* 와 함께 contract.cost 권한이 있어야 볼 수 있음
 *  - 확인 중(draft)에는 열 때마다 지금 계약으로 다시 비교, 확정하면 그때 결과를 저장해 고정
 */
class SettlementController
{
    public const SECTIONS = ['install' => '설치비', 'transport' => '운송비(용차)', 'handling' => '입출고비(상하차)', 'storage' => '보관비(창고)', 'parcel' => '택배비', 'etc' => '기타'];
    private const TEXT = ['date', 'order_no', 'order_no2', 'recipient', 'address', 'item_code', 'item', 'type', 'order_type', 'status', 'center', 'team', 'from', 'to', 'ton', 'kind', 'load', 'size', 'note'];
    private const NUM = ['qty', 'rate', 'unit', 'amount', 'cod', 'days', 'ladder', 'lift', 'lower', 'toll', 'region_fee', 'bs', 'other', 'stock', 'per_plt', 'no_amount'];
    private const RESOLVE = ['claim', 'contract', 'exclude'];
    private const MAX_ROWS = 5000;

    /** 정산월 목록 + 합계 */
    public function index(Request $req): array
    {
        self::guard();
        $ym = self::ym($req->query('ym', date('Y-m')));
        $items = [];
        foreach (Db::all('SELECT s.*, u.name AS created_name, c.name AS confirmed_name FROM partner_settlements s LEFT JOIN users u ON u.id = s.created_by LEFT JOIN users c ON c.id = s.confirmed_by WHERE s.ym = ? ORDER BY s.partner_name, s.id', [$ym]) as $s) {
            $sum = $s['status'] === 'confirmed' ? self::fixed($s)[1] : self::evaluate($s)['summary'];
            $sum['stages'] = self::stages($sum['profit']);
            unset($sum['profit']);
            $items[] = self::head($s) + ['summary' => $sum];
        }
        return ['ym' => $ym, 'items' => $items, 'months' => array_column(Db::all('SELECT DISTINCT ym FROM partner_settlements ORDER BY ym DESC LIMIT 60'), 'ym')];
    }

    /** 모든 정산월에서 주문 찾기 (12-22 사용자: 추후 정산을 고칠 때 필요). 낱말이 모두 들어 있는 줄만, 최근 정산월부터 */
    public function search(Request $req): array
    {
        self::guard();
        $fields = ['recipient' => ['recipient'], 'item' => ['item', 'item_code', 'type'], 'order_no' => ['order_no', 'order_no2']];
        $keys = $fields[(string)$req->query('in', 'all')] ?? ['recipient', 'item', 'item_code', 'type', 'order_no', 'order_no2', 'from', 'to', 'note'];
        $words = preg_split('/\s+/u', mb_substr((string)$req->query('q', ''), 0, 100), -1, PREG_SPLIT_NO_EMPTY) ?: [];
        if (!$words) {
            return ['items' => [], 'more' => false];
        }
        // DB 에서는 줄 JSON 전체로 넓게 거르고, 어느 칸에 있는지는 아래에서 확인
        $like = array_map(fn($w) => '%' . addcslashes(substr((string)json_encode($w, JSON_UNESCAPED_UNICODE), 1, -1), '\\%_') . '%', $words);
        $items = [];
        $max = 200;
        for ($offset = 0, $size = 1000; count($items) <= $max; $offset += $size) {
            $rows = Db::all('SELECT r.settlement_id, r.customer_name, r.data, s.ym, s.status FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id
                WHERE ' . implode(' AND ', array_fill(0, count($like), 'r.data LIKE ?')) . " ORDER BY s.ym DESC, s.id DESC, r.sort LIMIT $size OFFSET $offset", $like);
            foreach ($rows as $r) {
                $d = self::json($r['data']);
                $text = implode(' ', array_map(fn($k) => (string)($d[$k] ?? ''), $keys));
                foreach ($words as $w) {
                    if (mb_stripos($text, $w) === false) {
                        continue 2;
                    }
                }
                $route = implode(' → ', array_filter([$d['from'] ?? '', $d['to'] ?? '']));
                $items[] = ['settlement_id' => (int)$r['settlement_id'], 'ym' => $r['ym'], 'status' => $r['status'], 'customer' => $r['customer_name'], 'date' => $d['date'] ?? null,
                    'recipient' => $d['recipient'] ?? null, 'item' => $d['item'] ?? $d['type'] ?? ($route ?: null), 'qty' => $d['stock'] ?? $d['qty'] ?? null, 'order_no' => $d['order_no'] ?? null];
            }
            if (count($rows) < $size) {
                break;
            }
        }
        return ['items' => array_slice($items, 0, $max), 'more' => count($items) > $max];
    }

    /** 올리기 화면에 필요한 것: 협력사·고객사 이름, 저장한 양식, 이어 둔 고객사 이름 */
    public function setup(Request $req): array
    {
        self::guard();
        $short = "COALESCE(NULLIF(short_name, ''), name)";
        $tiers = [];
        for ($i = 1; $i <= 4; $i++) {
            $tiers = array_merge($tiers, array_column(Db::all("SELECT DISTINCT tier{$i}_name AS n FROM contract_sections WHERE tier{$i}_name IS NOT NULL"), 'n'));
        }
        return [
            'partners' => self::names(array_merge($tiers, array_column(Db::all("SELECT DISTINCT $short AS n FROM partners WHERE status = 'active' AND (is_carrier = 1 OR is_operator = 1)"), 'n'))),
            'customers' => self::customers(),
            'formats' => array_map(fn($f) => ['id' => (int)$f['id'], 'name' => $f['name'], 'partner_name' => $f['partner_name'], 'config' => (object)self::json($f['config'])],
                Db::all('SELECT * FROM settlement_formats ORDER BY updated_at DESC, id DESC')),
            'customer_maps' => (object)array_column(Db::all("SELECT src, target FROM settlement_maps WHERE kind = 'customer'"), 'target', 'src'),
        ];
    }

    /** 보관비 줄의 센터: 파일에 적힌 이름을 등록된 센터와 맞추고, 파일에 없으면 지난 정산본의 센터. 모르는 이름은 메모 칸에 남기고 사람이 고름 */
    private static function center(array $data, array $centers, string $last): array
    {
        $raw = $data['center'] ?? '';
        unset($data['center']);
        $hit = $raw === '' ? ($centers[Calc::squash($last)] ?? null) : ($centers[Calc::squash($raw)] ?? null);
        if ($hit !== null) {
            return $data + ['center' => $hit];
        }
        return $raw === '' ? $data : ['note' => mb_substr(implode(' · ', array_filter([$data['note'] ?? '', "파일의 센터: $raw"], 'strlen')), 0, 200)] + $data;
    }

    /** 이 고객사의 가장 최근 보관비 정산본이 센터 한 곳이면 그 센터, 아니면 '' */
    private static function lastCenter(string $customer): string
    {
        $id = Db::value("SELECT s.id FROM partner_settlements s WHERE EXISTS (SELECT 1 FROM partner_settlement_rows r WHERE r.settlement_id = s.id AND r.section = 'storage' AND r.customer_name = ?) ORDER BY s.ym DESC, s.id DESC LIMIT 1", [$customer]);
        $names = $id ? array_unique(array_map(fn($r) => (string)(self::json($r['data'])['center'] ?? ''), Db::all("SELECT data FROM partner_settlement_rows WHERE settlement_id = ? AND section = 'storage' AND customer_name = ?", [$id, $customer]))) : [];
        return count($names) === 1 ? reset($names) : '';
    }

    public function deleteFormat(Request $req): array
    {
        self::guard();
        $f = Db::one('SELECT * FROM settlement_formats WHERE id = ?', [$req->id()]);
        if (!$f) {
            throw new HttpException(404, '양식을 찾을 수 없습니다.');
        }
        Db::query('DELETE FROM settlement_formats WHERE id = ?', [$f['id']]);
        Audit::log('settlement', 'format', (int)$f['id'], 'delete', ['name' => $f['name'], 'partner' => $f['partner_name'], 'config' => self::json($f['config'])]);
        return ['ok' => true];
    }

    public function store(Request $req): array
    {
        self::guard();
        $in = $req->input();
        $ym = self::ym($in['ym'] ?? '');
        $partner = Input::str($in, 'partner_name', 100);
        if (!$partner) {
            throw HttpException::validation(['partner_name' => '정산본을 보낸 협력사를 고르세요.']);
        }
        $list = is_array($in['rows'] ?? null) ? array_values($in['rows']) : [];
        if (!$list) {
            throw HttpException::validation(['rows' => '정산본에서 읽은 줄이 없습니다. 시트와 열 지정을 확인해 주세요.']);
        }
        if (count($list) > self::MAX_ROWS) {
            throw HttpException::validation(['rows' => '한 번에 ' . number_format(self::MAX_ROWS) . '줄까지 올릴 수 있습니다. 파일을 나눠 올려 주세요.']);
        }
        if (empty($in['force']) && Db::value('SELECT id FROM partner_settlements WHERE ym = ? AND partner_name = ? AND file_name <=> ?', [$ym, $partner, Input::str($in, 'file_name', 200)])) {
            throw new HttpException(409, '같은 달, 같은 협력사로 이름이 같은 파일이 이미 올라와 있습니다.');
        }
        // 고객사 이름: 화면에서 이어 준 것 → 전에 이어 둔 것 → 이름이 같은 고객사
        $known = [];
        foreach (self::customers() as $n) {
            $known[Calc::plain($n)] ??= $n;
        }
        $given = is_array($in['customer_map'] ?? null) ? $in['customer_map'] : [];
        $saved = array_column(Db::all("SELECT src, target FROM settlement_maps WHERE kind = 'customer'"), 'target', 'src');
        $rows = $customers = $learn = $unknown = $lastCenter = [];
        $centers = [];
        foreach (CenterController::labels() as $n) {
            $centers[Calc::squash($n)] = $n;
        }
        foreach ($list as $i => $r) {
            $r = is_array($r) ? $r : [];
            $section = (string)($r['section'] ?? '');
            if (!isset(self::SECTIONS[$section])) {
                throw HttpException::validation(['rows' => ($i + 1) . '번째 줄의 정산 항목이 올바르지 않습니다.']);
            }
            $raw = (string)Input::str($r, 'customer', 100);
            $pick = is_string($given[$raw] ?? null) ? $given[$raw] : ($saved[$raw] ?? $raw);
            $name = $known[Calc::plain($pick)] ?? null;
            if ($name === null) {
                $unknown[$raw === '' ? '(빈칸)' : $raw] = true;
                continue;
            }
            if ($raw !== '' && Calc::plain($raw) !== Calc::plain($name)) {
                $learn[$raw] = $name;
            }
            $customers[$name] = true;
            $data = self::clean($r, $i + 1);
            if ($section === 'storage') {
                $data = self::center($data, $centers, $lastCenter[$name] ??= self::lastCenter($name));
            }
            $rows[] = [$i, $section, $name, $data['order_no'] ?? null, json_encode((object)$data, JSON_UNESCAPED_UNICODE)];
        }
        if ($unknown) {
            throw HttpException::validation(['customer_map' => '정산본의 고객사 이름을 ERP 고객사와 이어 주세요: ' . implode(', ', array_slice(array_keys($unknown), 0, 10))]);
        }
        $format = self::format($in['format'] ?? null);
        $id = Db::transaction(function () use ($in, $ym, $partner, $rows, $customers, $learn, $format) {
            $formatId = null;
            if ($format) {
                Db::query('INSERT INTO settlement_formats (partner_name, name, config, updated_by, updated_at) VALUES (?,?,?,?,NOW())
                    ON DUPLICATE KEY UPDATE config = VALUES(config), updated_by = VALUES(updated_by), updated_at = NOW()', [$partner, $format['name'], $format['config'], Auth::id()]);
                $formatId = (int)Db::value('SELECT id FROM settlement_formats WHERE partner_name = ? AND name = ?', [$partner, $format['name']]);
            }
            foreach ($learn as $src => $name) {
                self::saveMap('customer', '', '', (string)$src, $name);
            }
            $id = Db::insert('partner_settlements', [
                'ym' => $ym, 'partner_name' => $partner, 'customer_list' => mb_substr(implode(', ', array_keys($customers)), 0, 1000),
                'file_name' => Input::str($in, 'file_name', 200), 'format_id' => $formatId, 'sheet_supply' => Input::num($in, 'sheet_supply'),
                'memo' => Input::str($in, 'memo', 1000), 'created_by' => Auth::id(),
            ]);
            foreach (array_chunk($rows, 200) as $part) {
                $p = [];
                foreach ($part as $r) {
                    array_push($p, $id, ...$r);
                }
                Db::query('INSERT INTO partner_settlement_rows (settlement_id, sort, section, customer_name, order_no, data) VALUES ' . implode(',', array_fill(0, count($part), '(?,?,?,?,?,?)')), $p);
            }
            Audit::log('settlement', 'partner_settlement', $id, 'create', ['ym' => $ym, 'partner' => $partner, 'rows' => count($rows)]);
            return $id;
        });
        return ['id' => $id];
    }

    public function show(Request $req): array
    {
        self::guard();
        $s = self::find($req->id());
        if ($s['status'] === 'confirmed') {
            [$rows, $sum] = self::fixed($s, true);
            $r = ['rows' => $rows, 'summary' => $sum, 'choices' => (object)[]];
        } else {
            $r = self::evaluate($s);
            $r['choices'] = (object)$r['choices'];
        }
        $short = [];
        foreach (self::contracts(array_values(array_unique(array_column($r['rows'], 'customer')))) as $list) {
            foreach (array_merge(...array_map(fn($c) => $c['items']['install'] ?? [], $list)) as $it) {
                $short[Calc::label('install', $it['data'])] = Calc::short('install', $it['data']);
            }
        }
        $storage = in_array('storage', array_column($r['rows'], 'section'), true);
        return self::head($s) + $r + ['short' => (object)$short, 'centers' => $storage ? CenterController::options() : [], 'sections' => self::SECTIONS, 'regions' => Calc::REGIONS];
    }

    /** 오차 처리·권역·메모·보관 청구 수량·보관 센터 {ids, resolve?, note?, region?, qty?, center?}. 보낸 칸만 바꿈 */
    public function updateRows(Request $req): array
    {
        self::guard();
        $in = $req->input();
        $ids = array_values(array_unique(array_map('intval', is_array($in['ids'] ?? null) ? $in['ids'] : [])));
        if (!$ids || count($ids) > self::MAX_ROWS) {
            throw HttpException::validation(['ids' => '처리할 주문을 고르세요.']);
        }
        $resolve = $in['resolve'] ?? null;
        if ($resolve !== null && $resolve !== '' && !in_array($resolve, self::RESOLVE, true)) {
            throw HttpException::validation(['resolve' => '처리 방법을 고르세요.']);
        }
        $region = $in['region'] ?? null;
        if ($region !== null && $region !== '' && !isset(Calc::REGIONS[$region])) {
            throw HttpException::validation(['region' => '권역을 고르세요.']);
        }
        $center = array_key_exists('center', $in) ? (string)Input::str($in, 'center', 200) : null;
        if ($center !== null && $center !== '' && !in_array($center, CenterController::labels(), true)) {
            throw HttpException::validation(['center' => '센터 등록에 있는 센터를 골라 주세요.']);
        }
        $qty = array_key_exists('qty', $in) ? Input::num($in, 'qty') : null;
        if ($qty !== null && (!is_numeric(str_replace(',', '', (string)$in['qty'])) || $qty < 0 || $qty > 1e7)) {
            throw HttpException::validation(['qty' => '청구 수량은 0 이상의 숫자로 적어 주세요.']);
        }
        Db::transaction(function () use ($req, $in, $ids, $resolve, $region, $qty, $center) {
            $s = self::draft($req->id());
            $rows = array_filter(self::rows((int)$s['id']), fn($r) => in_array((int)$r['id'], $ids, true));
            if (count($rows) !== count($ids)) {
                throw new HttpException(409, '정산본이 바뀌었습니다. 새로 열어 확인해 주세요.');
            }
            if ($resolve === 'contract') {
                foreach (self::evaluate($s)['rows'] as $r) {
                    if (in_array($r['id'], $ids, true) && $r['calc']['expected'] === null) {
                        throw HttpException::validation(['resolve' => '계약 금액을 알 수 없는 주문이 있습니다. 먼저 계약 단가를 이어 주세요.']);
                    }
                }
            }
            $noClaim = array_column(array_filter($rows, fn($r) => Calc::noClaim(self::json($r['data']))), null, 'id');
            if ($resolve === 'claim' && $noClaim) {
                throw HttpException::validation(['resolve' => '청구 금액이 없는 정산본은 [청구대로]로 처리할 수 없습니다. [계약 단가로]나 [제외]를 눌러 주세요.']);
            }
            if (array_key_exists('qty', $in) && array_filter($rows, fn($r) => $r['section'] !== 'storage' || !isset($noClaim[$r['id']]))) {
                throw HttpException::validation(['qty' => '청구 수량은 금액이 없는 보관비에만 적을 수 있습니다.']);
            }
            if ($center !== null && array_filter($rows, fn($r) => $r['section'] !== 'storage')) {
                throw HttpException::validation(['center' => '센터는 보관비에만 정할 수 있습니다.']);
            }
            $log = [];
            foreach ($rows as $r) {
                $set = [];
                if ($resolve !== null) {
                    $set['resolve_as'] = $resolve ?: null;
                }
                if (array_key_exists('note', $in)) {
                    $set['note'] = Input::str($in, 'note', 300);
                }
                if ($region !== null) {
                    $data = self::json($r['data']);
                    unset($data['region']);
                    $set['data'] = json_encode((object)($data + ($region ? ['region' => $region] : [])), JSON_UNESCAPED_UNICODE);
                }
                if (array_key_exists('qty', $in)) {
                    $data = self::json($set['data'] ?? $r['data']);
                    unset($data['qty']);
                    $set['data'] = json_encode((object)($data + ($qty === null ? [] : ['qty' => $qty])), JSON_UNESCAPED_UNICODE);
                }
                if ($center !== null) {
                    $data = self::json($set['data'] ?? $r['data']);
                    unset($data['center']);
                    $set['data'] = json_encode((object)($data + ($center === '' ? [] : ['center' => $center])), JSON_UNESCAPED_UNICODE);
                }
                if ($d = Audit::diff($r, $set)) {
                    Db::update('partner_settlement_rows', $set, (int)$r['id']);
                    $log[$r['id']] = isset($d['data']) ? array_filter(['region' => $region, 'qty' => $qty, 'center' => $center], fn($x) => $x !== null) + array_diff_key($d, ['data' => 1]) : $d;
                }
            }
            if ($log) {
                self::touch($s);
                Audit::log('settlement', 'partner_settlement', (int)$s['id'], 'rows', $log);
            }
        });
        return ['ok' => true];
    }

    /** 정산본의 품목(또는 배송구분)을 계약 줄과 이음. 다음 달에도 그대로 씀 {kind, customer, section, src, target} */
    public function map(Request $req): array
    {
        self::guard();
        $in = $req->input();
        Db::transaction(function () use ($req, $in) {
            $s = self::draft($req->id());
            $kind = (string)($in['kind'] ?? '');
            $customer = (string)Input::str($in, 'customer', 100);
            $section = $kind === 'delivery' ? 'delivery' : (string)($in['section'] ?? '');
            $src = (string)Input::str($in, 'src', 500);
            $target = (string)Input::str($in, 'target', 700);
            if (!in_array($kind, ['item', 'delivery'], true) || $src === '') {
                throw HttpException::validation(['src' => '이을 품목을 다시 골라 주세요.']);
            }
            if ($target === '') {
                Db::query('DELETE FROM settlement_maps WHERE kind = ? AND customer_name = ? AND section = ? AND src_hash = ?', [$kind, $customer, $section, self::hash($src)]);
            } else {
                if (!in_array($target, self::evaluate($s)['choices']["$customer|$section"] ?? [], true)) {
                    throw HttpException::validation(['target' => '계약에 없는 단가 항목입니다. 새로 열어 다시 골라 주세요.']);
                }
                self::saveMap($kind, $customer, $section, $src, $target);
            }
            self::touch($s);
            Audit::log('settlement', 'partner_settlement', (int)$s['id'], 'map', ['kind' => $kind, 'customer' => $customer, 'section' => $section, 'src' => $src, 'target' => $target]);
        });
        return ['ok' => true];
    }

    /** 보관 품목의 파렛트 적재 기준 {customer, items: [{center, item_code, item, per_plt, area}]}. 센터마다 따로, 다음 달에도 그대로 씀 */
    public function storageItems(Request $req): array
    {
        self::guard();
        $in = $req->input();
        $customer = (string)Input::str($in, 'customer', 100);
        $items = array_slice(is_array($in['items'] ?? null) ? array_values($in['items']) : [], 0, self::MAX_ROWS);
        $save = [];
        foreach ($items as $it) {
            $it = is_array($it) ? $it : [];
            $row = ['center' => Input::str($it, 'center', 200), 'item_code' => Input::str($it, 'item_code', 200), 'item_name' => Input::str($it, 'item', 200)];
            if (($hash = self::storageHash($row['item_code'], $row['item_name'], $row['center'])) === null) {
                throw HttpException::validation(['item' => '품목코드나 품목명이 없는 품목입니다.']);
            }
            foreach (['per_plt' => ['1파렛트 적재량', 1e7], 'area' => ['파렛트당 평수', 1000]] as $k => [$label, $max]) {
                $v = is_scalar($it[$k] ?? null) ? str_replace([',', ' '], '', (string)$it[$k]) : '';
                if ($v !== '' && (!is_numeric($v) || (float)$v <= 0 || (float)$v > $max)) {
                    throw HttpException::validation([$k => "{$label}: 0보다 큰 숫자로 적어 주세요."]);
                }
                $row[$k] = $v === '' ? null : round((float)$v, $k === 'area' ? 3 : 2);
            }
            $save[$hash] = $row;
        }
        if (!$save) {
            throw HttpException::validation(['items' => '저장할 품목이 없습니다.']);
        }
        Db::transaction(function () use ($req, $customer, $save) {
            $s = self::draft($req->id());
            if (!Db::value("SELECT id FROM partner_settlement_rows WHERE settlement_id = ? AND customer_name = ? AND section = 'storage' LIMIT 1", [$s['id'], $customer])) {
                throw HttpException::validation(['customer' => '이 정산본에 없는 고객사입니다.']);
            }
            foreach ($save as $hash => $r) {
                Db::query('INSERT INTO settlement_storage_items (customer_name, center_name, item_hash, item_code, item_name, per_plt, area, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,?,NOW())
                    ON DUPLICATE KEY UPDATE item_code = VALUES(item_code), item_name = VALUES(item_name), per_plt = VALUES(per_plt), area = VALUES(area), updated_by = VALUES(updated_by), updated_at = NOW()',
                    [$customer, $r['center'], $hash, $r['item_code'], $r['item_name'], $r['per_plt'], $r['area'], Auth::id()]);
            }
            self::touch($s);
            Audit::log('settlement', 'partner_settlement', (int)$s['id'], 'storage_items', ['customer' => $customer, 'items' => array_values($save)]);
        });
        return ['ok' => true];
    }

    private static function storageHash(?string $code, ?string $name, ?string $center = null): ?string
    {
        $key = Calc::squash($code) !== '' ? $code : $name;
        return Calc::squash($key) === '' ? null : self::hash(Calc::squash($center) === '' ? (string)$key : "center|$center|$key");
    }

    /** 확정 / 확정 해제 {confirmed, version} */
    public function confirm(Request $req): array
    {
        self::guard();
        $on = (bool)$req->get('confirmed');
        if (!$on) {
            Auth::require('settle.unconfirm');
        }
        Db::transaction(function () use ($req, $on) {
            $s = self::find($req->id(), true);
            if ((int)$req->get('version') !== (int)$s['version']) {
                throw new HttpException(409, '다른 직원이 먼저 고쳤습니다. 새로 열어 확인한 뒤 다시 눌러 주세요.');
            }
            if (($s['status'] === 'confirmed') === $on) {
                return;
            }
            if ($on) {
                $r = self::evaluate($s);
                if ($r['summary']['pending']) {
                    throw HttpException::validation(['rows' => "처리하지 않은 오차가 {$r['summary']['pending_orders']}건 있습니다. 모두 처리한 뒤 확정해 주세요."]);
                }
                foreach ($r['rows'] as $row) {
                    Db::query('UPDATE partner_settlement_rows SET calc = ? WHERE id = ?', [json_encode($row['calc'], JSON_UNESCAPED_UNICODE), $row['id']]);
                }
                $set = ['status' => 'confirmed', 'summary' => json_encode($r['summary'], JSON_UNESCAPED_UNICODE), 'confirmed_by' => Auth::id(), 'confirmed_at' => date('Y-m-d H:i:s')];
            } else {
                Db::query('UPDATE partner_settlement_rows SET calc = NULL WHERE settlement_id = ?', [$s['id']]);
                $set = ['status' => 'draft', 'summary' => null, 'confirmed_by' => null, 'confirmed_at' => null];
            }
            Db::update('partner_settlements', $set + ['version' => (int)$s['version'] + 1], (int)$s['id']);
            Audit::log('settlement', 'partner_settlement', (int)$s['id'], $on ? 'confirm' : 'unconfirm', ['settled' => ($on ? $r['summary'] : self::json($s['summary']))['settled'] ?? null]);
        });
        return ['ok' => true];
    }

    public function destroy(Request $req): array
    {
        self::guard();
        Db::transaction(function () use ($req) {
            $s = self::draft($req->id());
            $n = (int)Db::value('SELECT COUNT(*) FROM partner_settlement_rows WHERE settlement_id = ?', [$s['id']]);
            Db::query('DELETE FROM partner_settlements WHERE id = ?', [$s['id']]);
            Audit::log('settlement', 'partner_settlement', (int)$s['id'], 'delete', ['ym' => $s['ym'], 'partner' => $s['partner_name'], 'customers' => $s['customer_list'], 'file' => $s['file_name'], 'rows' => $n]);
        });
        return ['ok' => true];
    }

    /** 모든 줄을 지금 계약과 비교 @return array{rows:array,summary:array,choices:array} */
    private static function evaluate(array $s): array
    {
        $partner = $s['partner_name'];
        $rows = self::rows((int)$s['id']);
        $contracts = self::contracts(array_values(array_unique(array_column($rows, 'customer_name'))));
        $maps = self::maps();
        $dups = self::duplicates($s, $rows);
        $monthEnd = date('Y-m-t', strtotime($s['ym'] . '-01'));
        $pallets = [];
        if (in_array('storage', array_column($rows, 'section'), true)) {
            foreach (Db::all('SELECT customer_name, item_hash, per_plt, area FROM settlement_storage_items') as $p) {
                $pallets[$p['customer_name']][$p['item_hash']] = array_map('floatval', array_filter(['per_plt' => $p['per_plt'], 'area' => $p['area']], fn($x) => $x !== null));
            }
        }
        $centers = array_flip(CenterController::labels(true));
        $out = $choices = [];
        foreach ($rows as $r) {
            $data = self::json($r['data']);
            if ($r['section'] === 'storage' && !isset($centers[$data['center'] ?? ''])) { // 센터 등록에서 이름이 바뀌었으면 다시 고르게
                unset($data['center']);
            }
            $section = $r['section'];
            $customer = $r['customer_name'];
            if ($section === 'storage' && Calc::noClaim($data)) { // 이 센터의 적재 기준 → 센터 없이 적어 둔 공통 기준 → 파일의 적재량
                $saved = fn(?string $center) => $pallets[$customer][self::storageHash($data['item_code'] ?? null, $data['item'] ?? null, $center) ?? ''] ?? [];
                $data = $saved($data['center'] ?? null) + $saved(null) + $data;
            }
            $target = fn(string $kind, string $sec, string $src): ?string => $maps["$kind|$customer|$sec|" . self::hash($src)] ?? null;
            $usable = self::usable($contracts[$customer] ?? [], $section, $partner, $data['date'] ?? $monthEnd);
            $contract = $usable[0] ?? null;
            if (count($usable) > 1) { // 같은 기간 계약이 여럿이면 이 품목이 있는 계약
                foreach ($usable as $c) {
                    if (Calc::match($section, $data, $c['items'][$section] ?? [], $target('item', $section, Calc::source($section, $data)))) {
                        $contract = $c;
                        break;
                    }
                }
            }
            $calc = Calc::row($section, $data, $partner, $contract, $target);
            if ($dup = $dups[$r['id']] ?? null) {
                $calc['issues'][] = 'dup';
                $calc['dup'] = $dup;
            }
            $calc['settled'] = Calc::settled($calc, $r['resolve_as']);
            $calc['contract_id'] = $contract['id'] ?? null;
            if ($section === 'storage' && $contract && isset($data['center'])) {
                $named = array_filter(array_map(fn($it) => trim((string)($it['data']['center'] ?? '')), $contract['items']['storage'] ?? []), 'strlen');
                $lost = array_diff($named, array_keys($centers));
                if ($lost && !in_array($data['center'], $named, true)) { // 조용히 공통 단가로 계산하지 않게
                    $calc['issues'][] = 'ctcenter';
                    $calc['why'] = '계약 보관비의 센터 "' . implode(', ', $lost) . '" 은(는) 센터 등록에 없는 이름입니다. 계약에서 다시 골라 주세요';
                    $calc['settled'] = Calc::settled($calc, $r['resolve_as']);
                }
            }
            if ($why = self::why($calc, $contract, $contracts[$customer] ?? [], $section, $partner, $data['date'] ?? $monthEnd)) {
                $calc['contract_id'] = $why[1];
                $calc['why'] = $why[0];
            }
            $calc['structure'] = $contract['chains'][$section]['structure'] ?? null;
            foreach ($usable as $c) {
                foreach ([$section, 'delivery'] as $sec) {
                    if ($sec === $section || $section === 'install') {
                        $choices["$customer|$sec"][$c['id']] ??= array_map(fn($it) => Calc::label($sec, $it['data']), $c['items'][$sec] ?? []);
                    }
                }
            }
            $out[] = self::rowOut($r, $calc);
        }
        return ['rows' => $out, 'summary' => self::summary($out), 'choices' => array_map(fn($by) => array_values(array_unique(array_filter(array_merge(...array_values($by)), 'strlen'))), $choices)];
    }

    /** 계약 단가가 나오지 않는 까닭과 고칠 계약 (12-22 사용자 "계약단가도 안나오고"). 단가가 나왔으면 null @return array{0:string,1:?int}|null */
    private static function why(array $calc, ?array $contract, array $contracts, string $section, string $partner, string $date): ?array
    {
        $label = self::SECTIONS[$section];
        if ($contract) {
            return match (true) {
                in_array('item', $calc['issues'], true) && empty($contract['items'][$section]) => ["계약의 {$label} 항목에 단가 줄이 없습니다", $contract['id']],
                in_array('price', $calc['issues'], true) => ["계약의 {$label} 항목에 {$partner} 단가가 비어 있습니다", $contract['id']],
                default => null,
            };
        }
        if (!in_array('contract', $calc['issues'], true)) {
            return null;
        }
        if (!$contracts) {
            return ['이 고객사 이름으로 등록한 계약이 없습니다', null];
        }
        $mine = array_values(array_filter($contracts, fn($c) => Calc::level($c, $section, $partner) !== null));
        if (!$mine) {
            return ["계약은 있지만 {$label} 항목의 1~4차 협력사에 {$partner} 업체가 없습니다", $contracts[0]['id']];
        }
        $late = array_values(array_filter($mine, fn($c) => $c['start_date'] > $date));
        return count($late) === count($mine) ? ['계약의 적용 시작일(' . min(array_column($late, 'start_date')) . ")이 정산 기준일({$date})보다 늦습니다", $late[count($late) - 1]['id']] : ['이 정산월에 쓸 수 있는 계약이 없습니다. 이미 종료된 계약입니다', $mine[0]['id']];
    }

    /** 그 날짜에 쓸 수 있는 계약. 기간 안 → 기간은 지났지만 종료하지 않은 계약(갱신 협의 중) 순서, 가장 앞선 묶음만 */
    private static function usable(array $contracts, string $section, string $partner, string $date): array
    {
        $best = [];
        foreach ($contracts as $c) {
            if ($c['start_date'] > $date || Calc::level($c, $section, $partner) === null) {
                continue;
            }
            $over = $c['end_date'] && $c['end_date'] < $date;
            if ($over && ($c['status'] === 'ended' || $c['replaced'])) {
                continue;
            }
            $best[$over ? 2 : ($c['status'] === 'ended' ? 1 : 0)][] = $c;
        }
        ksort($best);
        return reset($best) ?: [];
    }

    /** 확정한 정산본: 저장해 둔 결과. 주문건수가 없던 때(v155까지) 확정한 것은 저장한 줄로 합계만 다시 냄 @return array{0:array,1:array} */
    private static function fixed(array $s, bool $withRows = false): array
    {
        $sum = self::json($s['summary']);
        $old = !isset($sum['orders']);
        $rows = $withRows || $old ? array_map(fn($r) => self::rowOut($r, self::json($r['calc'])), self::rows((int)$s['id'])) : [];
        return [$rows, $old ? self::summary($rows) : $sum];
    }

    /** 목록용: 계약사(0)와 1~4차 협력사가 받는 금액·손익 합계. 이 협력사까지 내려오는 단계만 @return array<array{level:int,names:string[],amount:float,gain:?float}> */
    private static function stages(array $profit): array
    {
        $out = [];
        foreach ($profit as $p) {
            foreach ($p['orders'] > $p['unknown_orders'] || array_filter($p['amounts']) ? $p['levels'] : [] as $i => $level) {
                $s = &$out[$level];
                $s ??= ['level' => $level, 'names' => [], 'amount' => 0.0, 'gain' => null];
                $s['names'][$p['names'][$i]] = true;
                $s['amount'] += $p['amounts'][$i];
                if (isset($p['amounts'][$i + 1])) {
                    $s['gain'] = ($s['gain'] ?? 0) + $p['amounts'][$i] - $p['amounts'][$i + 1];
                }
                unset($s);
            }
        }
        ksort($out);
        return array_map(fn($s) => ['names' => array_map('strval', array_keys($s['names']))] + $s, array_values($out));
    }

    private static function summary(array $rows): array
    {
        $sum = ['rows' => count($rows), 'claim' => 0.0, 'expected' => 0.0, 'unknown' => 0, 'orders' => 0, 'no_claim_orders' => 0, 'pending_orders' => 0, 'diff_orders' => 0, 'unknown_orders' => 0, 'settled' => 0.0, 'cod' => 0.0, 'pending' => 0, 'diff_rows' => 0, 'diff' => 0.0, 'issues' => [], 'sections' => [], 'profit' => []];
        $claimCod = 0.0;
        $orders = []; // 주문건수: 주문번호가 같은 줄은 한 건, 주문번호가 없는 줄은 줄마다 한 건
        foreach ($rows as $r) {
            $c = $r['calc'];
            $order = $r['customer'] . '|' . ($r['data']->order_no ?? '#' . $r['id']);
            $orders['orders'][$order] = true;
            if ($c['expected'] === null) {
                $orders['unknown_orders'][$order] = true;
            }
            if ($c['claim'] === null) {
                $orders['no_claim_orders'][$order] = true;
            }
            if ($c['settled'] === null) {
                $orders['pending_orders'][$order] = true;
            }
            if (in_array('diff', $c['issues'], true)) {
                $orders['diff_orders'][$order] = true;
            }
            $cod = (float)($r['data']->cod ?? 0);
            $claimCod += $cod;
            $sum['claim'] += $c['claim'];
            $c['expected'] === null ? $sum['unknown']++ : $sum['expected'] += $c['expected'];
            if (in_array('diff', $c['issues'], true)) {
                $sum['diff_rows']++;
                $sum['diff'] += $c['diff'];
            }
            foreach ($c['issues'] as $i) {
                $sum['issues'][$i] = ($sum['issues'][$i] ?? 0) + 1;
            }
            $sec = &$sum['sections'][$r['section']];
            $sec ??= ['rows' => 0, 'claim' => 0.0, 'settled' => 0.0];
            $sec['rows']++;
            $sec['claim'] += $c['claim'];
            $sec['settled'] += $c['settled'] ?? 0;
            unset($sec);
            if ($c['settled'] === null) {
                $sum['pending']++;
            } else {
                $sum['settled'] += $c['settled'];
            }
            if ($r['resolve'] === 'exclude') {
                continue; // 제외한 줄은 착불비도 정산에서 뺌
            }
            $sum['cod'] += $cod;
            // 단계별 손익: 받는 금액 − 주는 금액. 이 협력사에게 주는 금액은 확정 금액
            $names = array_column($c['levels'], 'name');
            $key = $r['customer'] . '|' . $r['section'] . '|' . implode('>', $names);
            $p = &$sum['profit'][$key];
            $p ??= ['customer' => $r['customer'], 'section' => $r['section'], 'names' => $names, 'levels' => array_column($c['levels'], 'level'), 'orders' => [], 'unknown_orders' => [], 'amounts' => array_fill(0, count($names), 0.0), 'rows' => 0, 'unknown' => 0];
            $p['rows']++;
            $p['orders'][$order] = true;
            $amounts = array_column($c['levels'], 'amount');
            if ($amounts) {
                $amounts[count($amounts) - 1] = $c['settled'] ?? $c['claim'];
            }
            if (!$amounts || in_array(null, $amounts, true)) {
                $p['unknown']++;
                $p['unknown_orders'][$order] = true;
            } else {
                foreach ($amounts as $i => $v) {
                    $p['amounts'][$i] += $v;
                }
            }
            unset($p);
        }
        foreach ($orders as $k => $set) {
            $sum[$k] = count($set);
        }
        $sum['profit'] = array_map(fn($p) => ['orders' => count($p['orders']), 'unknown_orders' => count($p['unknown_orders'])] + $p, array_values($sum['profit']));
        $sum['claim_total'] = Calc::totals($sum['claim'], $claimCod);
        $sum['settled_total'] = Calc::totals($sum['settled'], $sum['cod']);
        return $sum;
    }

    /** 같은 주문이 이 정산본 안이나 이 협력사의 다른 정산본에 또 있는지 @return array<int,string> 줄 번호 => 어디에 있는지 */
    private static function duplicates(array $s, array $rows): array
    {
        $key = fn($r) => implode('|', [$r['customer_name'], $r['section'], $r['order_no'], Calc::squash(Calc::source($r['section'], $d = self::json($r['data']))), implode('|', array_map(fn($std, $raw) => $std ?? Calc::squash($raw), Calc::delivery($d), [$d['order_type'] ?? '', $d['status'] ?? '']))]);
        $seen = $out = [];
        foreach (Db::all('SELECT r.section, r.customer_name, r.order_no, r.data, s.ym FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id
            WHERE s.partner_name = ? AND s.id <> ? AND COALESCE(r.resolve_as, \'\') <> \'exclude\' AND r.order_no IN (SELECT m.order_no FROM partner_settlement_rows m WHERE m.settlement_id = ? AND m.order_no IS NOT NULL)', [$s['partner_name'], $s['id'], $s['id']]) as $r) {
            $seen[$key($r)] = str_replace('-', '년 ', $r['ym']) . '월 정산본';
        }
        foreach ($rows as $r) {
            if ($r['order_no'] === null) {
                continue;
            }
            $k = $key($r);
            if (isset($seen[$k])) {
                $out[$r['id']] = $seen[$k];
            } elseif ($r['resolve_as'] !== 'exclude') { // 제외한 줄은 다른 줄의 중복 근거가 되지 않음
                $seen[$k] = '이 정산본의 순번 ' . ((int)$r['sort'] + 1);
            }
        }
        return $out;
    }

    /** 고객사별 계약(구조·단가 포함), 최근 시작 먼저 @return array<string, array> */
    private static function contracts(array $customers): array
    {
        if (!$customers) {
            return [];
        }
        $in = implode(',', array_fill(0, count($customers), '?'));
        $list = [];
        foreach (Db::all("SELECT c.id, c.customer_name, c.contract_name, c.start_date, c.end_date, c.status, EXISTS (SELECT 1 FROM contracts n WHERE n.prev_contract_id = c.id) AS replaced
            FROM contracts c WHERE c.customer_name IN ($in) ORDER BY c.start_date DESC, c.id DESC", $customers) as $c) {
            $list[(int)$c['id']] = ['id' => (int)$c['id'], 'chains' => [], 'items' => []] + $c;
        }
        if (!$list) {
            return [];
        }
        $ids = implode(',', array_keys($list));
        foreach (Db::all("SELECT * FROM contract_sections WHERE contract_id IN ($ids)") as $s) {
            $list[(int)$s['contract_id']]['chains'][$s['section']] = ['structure' => $s['structure'],
                'tiers' => array_values(array_filter([$s['tier1_name'], $s['tier2_name'], $s['tier3_name'], $s['tier4_name']], fn($x) => $x !== null))];
        }
        foreach (Db::all("SELECT contract_id, section, data, subs FROM contract_items WHERE contract_id IN ($ids) ORDER BY sort, id") as $r) {
            $list[(int)$r['contract_id']]['items'][$r['section']][] = ['data' => self::json($r['data']), 'subs' => self::json($r['subs'])];
        }
        $out = [];
        foreach ($list as $c) {
            $out[$c['customer_name']][] = $c;
        }
        return $out;
    }

    /** 정산본 한 줄 정리: 아는 칸만. 주소는 권역 확인에 필요한 앞부분만 남김 */
    private static function clean(array $r, int $no): array
    {
        $out = [];
        foreach (self::TEXT as $k) {
            $v = is_scalar($r[$k] ?? null) ? trim(preg_replace('/\s+/u', ' ', (string)$r[$k])) : '';
            if ($k === 'address') {
                $v = implode(' ', array_slice(explode(' ', $v), 0, 3));
            }
            if ($v !== '') {
                $out[$k] = mb_substr($v, 0, $k === 'order_no' ? 100 : 200);
            }
        }
        if (isset($out['date']) && !(preg_match('/^(\d{4})-(\d\d)-(\d\d)$/', $out['date'], $m) && checkdate((int)$m[2], (int)$m[3], (int)$m[1]))) {
            throw HttpException::validation(['rows' => "{$no}번째 줄의 날짜를 읽지 못했습니다. ({$out['date']})"]);
        }
        foreach (self::NUM as $k) {
            $v = is_scalar($r[$k] ?? null) ? str_replace([',', ' '], '', (string)$r[$k]) : '';
            if ($v === '') {
                continue;
            }
            if (!is_numeric($v) || abs((float)$v) > 1e11) {
                throw HttpException::validation(['rows' => "{$no}번째 줄에 숫자가 아닌 금액이나 수량이 있습니다. ({$v})"]);
            }
            $out[$k] = round((float)$v, 4) + 0;
        }
        return $out;
    }

    /** 저장할 양식 {name, config} */
    private static function format($in): ?array
    {
        if (!is_array($in) || !is_array($in['config'] ?? null)) {
            return null;
        }
        $name = Input::str($in, 'name', 100);
        $json = json_encode($in['config'], JSON_UNESCAPED_UNICODE);
        if (!$name || strlen($json) > 30000) {
            throw HttpException::validation(['format' => '양식 이름을 적어 주세요.']);
        }
        return ['name' => $name, 'config' => $json];
    }

    private static function saveMap(string $kind, string $customer, string $section, string $src, string $target): void
    {
        Db::query('INSERT INTO settlement_maps (kind, customer_name, section, src_hash, src, target, updated_by, updated_at) VALUES (?,?,?,?,?,?,?,NOW())
            ON DUPLICATE KEY UPDATE target = VALUES(target), updated_by = VALUES(updated_by), updated_at = NOW()', [$kind, $customer, $section, self::hash($src), $src, $target, Auth::id()]);
    }

    private static function maps(): array
    {
        $out = [];
        foreach (Db::all("SELECT kind, customer_name, section, src_hash, target FROM settlement_maps WHERE kind <> 'customer'") as $m) {
            $out["{$m['kind']}|{$m['customer_name']}|{$m['section']}|{$m['src_hash']}"] = $m['target'];
        }
        return $out;
    }

    private static function hash(string $src): string
    {
        return sha1(Calc::squash($src));
    }

    private static function rows(int $id): array
    {
        return Db::all('SELECT * FROM partner_settlement_rows WHERE settlement_id = ? ORDER BY sort, id', [$id]);
    }

    private static function rowOut(array $r, array $calc): array
    {
        $data = self::json($r['data']);
        return ['id' => (int)$r['id'], 'no' => (int)$r['sort'] + 1, 'section' => $r['section'], 'customer' => $r['customer_name'], 'data' => (object)$data,
            'src' => Calc::source($r['section'], $data), 'delivery_src' => trim(($data['order_type'] ?? '') . ' | ' . ($data['status'] ?? ''), ' |'),
            'resolve' => $r['resolve_as'], 'note' => $r['note'], 'calc' => $calc];
    }

    private static function head(array $s): array
    {
        return ['id' => (int)$s['id'], 'version' => (int)$s['version'], 'sheet_supply' => $s['sheet_supply'] === null ? null : (float)$s['sheet_supply']]
            + array_intersect_key($s, array_flip(['ym', 'partner_name', 'customer_list', 'file_name', 'status', 'memo', 'created_at', 'confirmed_at', 'created_name', 'confirmed_name']));
    }

    /** 거래처 고객사 + 계약에 있는 고객사 */
    public static function customers(): array
    {
        return self::names(array_column(Db::all("SELECT DISTINCT customer_name AS n FROM contracts UNION SELECT DISTINCT COALESCE(NULLIF(short_name, ''), name) FROM partners WHERE is_customer = 1"), 'n'));
    }

    /** 같은 업체(띄어쓰기·대소문자·(주) 차이)는 하나만, 가나다순 */
    public static function names(array $list): array
    {
        $out = [];
        foreach ($list as $n) {
            $out[Calc::plain($n)] ??= $n;
        }
        $out = array_values($out);
        sort($out);
        return $out;
    }

    private static function touch(array $s): void
    {
        Db::update('partner_settlements', ['version' => (int)$s['version'] + 1], (int)$s['id']);
    }

    private static function draft(int $id): array
    {
        $s = self::find($id, true);
        if ($s['status'] === 'confirmed') {
            throw new HttpException(409, '확정한 정산본입니다. 확정을 해제한 뒤 고칠 수 있습니다.');
        }
        return $s;
    }

    private static function find(int $id, bool $lock = false): array
    {
        $s = Db::one('SELECT * FROM partner_settlements WHERE id = ?' . ($lock ? ' FOR UPDATE' : ''), [$id]);
        if (!$s) {
            throw new HttpException(404, '정산본을 찾을 수 없습니다.');
        }
        return $s;
    }

    private static function ym($v): string
    {
        if (!is_string($v) || !preg_match('/^20\d\d-(0[1-9]|1[0-2])$/', $v)) {
            throw HttpException::validation(['ym' => '정산월을 고르세요.']);
        }
        return $v;
    }

    private static function guard(): void
    {
        QuoteController::internal();
        Auth::require('contract.cost');
        try { // 업로드 뒤 setup.php(050) 전: 서버 오류 대신 안내
            Db::value('SELECT 1 FROM partner_settlements LIMIT 1');
            Db::value('SELECT 1 FROM settlement_storage_items WHERE center_name IS NULL LIMIT 1'); // 051, 053
        } catch (\PDOException $e) {
            if (in_array($e->getCode(), ['42S02', '42S22'], true)) {
                throw new HttpException(409, '프로그램 업데이트(setup.php)를 마친 뒤 쓸 수 있습니다.');
            }
            throw $e;
        }
    }

    private static function json(?string $s): array
    {
        return json_decode((string)$s, true) ?: [];
    }
}

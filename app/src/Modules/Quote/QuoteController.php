<?php
declare(strict_types=1);

namespace App\Modules\Quote;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Core\Names;
use App\Modules\Transport\LookupController;
use App\Modules\Transport\OptionController;
use App\Modules\Settlement\Calc;

/**
 * 견적 등록 (12-22 사용자, 엑셀 참조). 내부 직원만.
 * 차수 = 같은 고객사·계약사·제목의 견적 순서. 확정(won)된 견적은 수정·삭제 불가, 새 차수로 만듦.
 * 원가 칸은 quote.cost 권한이 없으면 내려주지 않고, 저장할 때는 원래 값을 유지함.
 */
class QuoteController
{
    public const STATUSES = ['draft' => '작성중', 'sent' => '발송', 'won' => '확정', 'lost' => '미채택'];

    public function meta(Request $req): array
    {
        self::internal();
        $cost = Auth::can('quote.cost');
        return [
            'sections' => Sections::describe(Sections::SECTIONS, $cost),
            'preset_kinds' => Sections::describe(PresetController::kinds(), $cost),
            'presets' => PresetController::all($cost),
            // 택배 원가 창에서 세변합을 적으면 운임타입을 채움. 택배 원가는 원가 권한만 보므로 그 밖엔 보내지 않음
            'parcel_deduct' => $cost ? PresetController::PARCEL_DEDUCT : null,
            'lotte_types' => $cost ? ['under' => Calc::LOTTE, 'max' => Calc::LOTTE_MAX] : null,
            'headers' => (object)Sections::labels(PresetController::headers(), $cost),
            'titles' => self::titles(),
            'statuses' => self::STATUSES,
            'tons' => OptionController::names('ton'),
            'partners' => Db::all("SELECT id, COALESCE(NULLIF(short_name, ''), name) AS name, name AS full_name, address, is_customer, is_carrier
                                   FROM partners WHERE status = 'active' ORDER BY 2"),
            // 약칭 → 상호명 (거래종료 포함). 견적서·메일·파일 이름에는 상호명 (12-23 사용자: 약칭은 내부에서만)
            'full_names' => (object)array_column(Db::all("SELECT COALESCE(NULLIF(short_name, ''), name) AS name, name AS full_name FROM partners ORDER BY status = 'active', id DESC"), 'full_name', 'name'),
            // 같은 센터명이 여럿이면 name 은 "센터명 (운영사)" (배차와 같게), base 는 원래 센터명 (12-31 사용자)
            'centers' => LookupController::distinct(Db::all('SELECT c.id, c.name, c.name AS base, c.address, c.address_detail, c.address_alt, c.sido, c.sigungu, c.dong, COALESCE(o.short_name, o.name) AS operator
                FROM centers c LEFT JOIN partners o ON o.id = c.operator_id WHERE c.active = 1 ORDER BY c.name, c.id'), fn($r) => $r['operator']),
        ];
    }

    /** 고를 제목: 기준에 넣어 둔 것 먼저, 그다음 이미 쓴 제목 (최근 순) @return string[] */
    private static function titles(): array
    {
        $preset = array_column(PresetController::all(false)['title'] ?? [], 'text');
        $used = array_column(Db::all('SELECT title FROM quotes GROUP BY title ORDER BY MAX(id) DESC LIMIT 200'), 'title');
        return array_values(array_unique(array_merge($preset, $used)));
    }

    public function index(Request $req): array
    {
        self::internal();
        $where = '1=1';
        $p = [];
        if ($q = trim((string)$req->query('q', ''))) {
            $where .= " AND CONCAT_WS(' ', q.customer_name, q.contract_name, q.title, q.quote_no) LIKE ?";
            $p[] = '%' . addcslashes($q, '%_\\') . '%';
        }
        if (isset(self::STATUSES[$status = (string)$req->query('status', '')])) {
            $where .= ' AND q.status = ?';
            $p[] = $status;
        }
        if (isset(Sections::SECTIONS[$section = (string)$req->query('section', '')])) {
            $where .= ' AND FIND_IN_SET(?, q.section_order)';
            $p[] = $section;
        }
        // 마지막 차수만: 같은 고객사·계약사·제목에 더 높은 차수가 없는 것
        if ($req->query('latest')) {
            $where .= ' AND NOT EXISTS (SELECT 1 FROM quotes n WHERE n.customer_name = q.customer_name AND n.contract_name = q.contract_name AND n.title = q.title AND n.revision > q.revision)';
        }
        $rows = Db::all("SELECT q.id, q.quote_no, q.quote_date, q.revision, q.customer_name, q.contract_name, q.title, q.section_order, q.status, u.name AS created_name
                         FROM quotes q LEFT JOIN users u ON u.id = q.created_by WHERE $where ORDER BY q.quote_date DESC, q.id DESC LIMIT 500", $p);
        $contracts = self::contractIds(array_column($rows, 'id'));
        foreach ($rows as &$r) {
            $r['id'] = (int)$r['id'];
            $r['revision'] = (int)$r['revision'];
            $r['contract_id'] = $contracts[$r['id']] ?? null;
            $r['sections'] = self::split($r['section_order']);
            unset($r['section_order']);
        }
        unset($r);
        return ['items' => $rows];
    }

    /** 고객사별 단가표 (12-22 사용자): 확정 견적의 고객사 단가. 같은 견적은 확정된 마지막 차수만, 원가는 내려주지 않음 */
    public function won(Request $req): array
    {
        self::internal();
        $rows = Db::all("SELECT q.id, q.quote_no, q.quote_date, q.revision, q.customer_name, q.contract_name, q.title, q.section_order, q.labels FROM quotes q WHERE q.status = 'won'
            AND NOT EXISTS (SELECT 1 FROM quotes n WHERE n.status = 'won' AND n.customer_name = q.customer_name AND n.contract_name = q.contract_name AND n.title = q.title AND n.revision > q.revision)
            ORDER BY q.customer_name, q.quote_date DESC, q.id DESC");
        $items = [];
        if ($rows) {
            foreach (Db::all('SELECT quote_id, section, data FROM quote_items WHERE quote_id IN (' . implode(',', array_map(fn($r) => (int)$r['id'], $rows)) . ') ORDER BY section, sort, id') as $r) {
                if ($def = Sections::SECTIONS[$r['section']] ?? null) {
                    $data = json_decode((string)$r['data'], true) ?: [];
                    $items[(int)$r['quote_id']][$r['section']][] = (object)array_diff_key($data, array_flip(Sections::costKeys($def)));
                }
            }
        }
        $contracts = self::contractIds(array_column($rows, 'id'));
        return ['defs' => Sections::describe(Sections::SECTIONS, false), 'items' => array_map(fn($q) => [
            'id' => (int)$q['id'],
            'sections' => self::split($q['section_order']),
            'labels' => (object)Sections::labels(json_decode((string)$q['labels'], true), false),
            'rows' => (object)($items[(int)$q['id']] ?? []),
            'contract_id' => $contracts[(int)$q['id']] ?? null,
        ] + array_intersect_key($q, array_flip(['quote_no', 'quote_date', 'revision', 'customer_name', 'contract_name', 'title'])), $rows)];
    }

    /**
     * 수송 단가에서 [견적·계약에서 가져오기] (12-31 사용자: 계약구조까지 다 불러오기). 고객사 하나의 운송비 견적과 계약
     * 견적으로 만든 계약이 있으면 계약 하나만 내려줌 (줄·고객사 단가는 견적에서 복사된 것이고, 1~5차 협력사와 단가는 계약에만 있음). 미채택 견적은 뺌
     * 구간·단가 줄이 없는 계약도 계약사·협력사 이름을 가져오도록 rows 를 비워 내려줌 (이때는 그 견적도 함께 내려줌)
     * chain = 1차부터 협력사 [{label, name, carrier_id}], rows[].subs = 그 차례의 단가. 볼 권한이 없는 단가는 빼고 hidden 으로 알림
     */
    public function transport(Request $req): array
    {
        self::internal();
        $partner = Db::one("SELECT id, name, COALESCE(NULLIF(short_name, ''), name) AS alias FROM partners WHERE customer_id = ?", [(int)$req->query('customer_id', 0)]);
        if (!$partner) {
            return ['items' => []];
        }
        $contracts = Auth::can('contract.view') ? \App\Modules\Contract\ContractController::transportOf($partner) : [];
        $done = array_filter(array_column(array_filter($contracts, fn($c) => $c['rows']), 'quote_id'));
        $rows = Db::all("SELECT q.id, q.quote_no, q.quote_date, q.revision, q.title, q.status, q.remarks, q.contract_partner_id, q.contract_name,
                EXISTS (SELECT 1 FROM quotes n WHERE n.customer_name = q.customer_name AND n.contract_name = q.contract_name AND n.title = q.title AND n.revision > q.revision AND n.status <> 'lost') AS old
            FROM quotes q WHERE q.status <> 'lost' AND (q.customer_partner_id = ? OR (q.customer_partner_id IS NULL AND q.customer_name IN (?, ?)))
                AND EXISTS (SELECT 1 FROM quote_items i WHERE i.quote_id = q.id AND i.section = 'transport')" . ($done ? ' AND q.id NOT IN (' . implode(',', array_map('intval', $done)) . ')' : '') . "
            ORDER BY old, FIELD(q.status, 'won', 'sent', 'draft'), q.quote_date DESC, q.id DESC LIMIT 100", [$partner['id'], $partner['alias'], $partner['name']]);
        $items = $chains = [];
        $cost = Auth::can('quote.cost') && Auth::can('transport.amount.purchase');
        if ($rows) {
            foreach (Db::all("SELECT quote_id, data FROM quote_items WHERE section = 'transport' AND quote_id IN (" . implode(',', array_map(fn($r) => (int)$r['id'], $rows)) . ') ORDER BY sort, id') as $r) {
                $d = json_decode((string)$r['data'], true) ?: [];
                $q = (int)$r['quote_id'];
                $subs = [];
                foreach ($cost ? ['haul1', 'haul2'] : [] as $k) { // 견적의 운송사 1·2 = 실제 운송하는 곳
                    if (($name = trim((string)($d[$k] ?? ''))) === '') {
                        continue;
                    }
                    if (($at = array_search($name, array_column($chains[$q] ?? [], 'name'), true)) === false) {
                        $at = count($chains[$q] ?? []);
                        $chains[$q][] = ['label' => '운송사', 'name' => $name, 'carrier_id' => self::carrierId($name)];
                    }
                    $subs[$at] ??= is_numeric($d["{$k}_price"] ?? null) ? $d["{$k}_price"] + 0 : null;
                }
                $items[$q][] = self::transportRow($d) + ['subs' => (object)$subs];
            }
        }
        $quotes = array_map(fn($q) => [
            'kind' => 'quote', 'id' => (int)$q['id'], 'revision' => (int)$q['revision'], 'old' => (bool)$q['old'], 'status_label' => self::STATUSES[$q['status']] ?? '',
            'contract_partner_id' => $q['contract_partner_id'] !== null ? (int)$q['contract_partner_id'] : null, 'date' => $q['quote_date'], 'hidden' => !$cost,
            'origins' => self::originsOf($q['remarks']), 'chain' => $chains[(int)$q['id']] ?? [], 'rows' => $items[(int)$q['id']] ?? [],
        ] + array_intersect_key($q, array_flip(['quote_no', 'title', 'contract_name'])), $rows);
        // 살아 있는 계약 → 계약 전 견적 → 끝난 계약
        return ['items' => array_merge(array_values(array_filter($contracts, fn($c) => !$c['old'])), $quotes, array_values(array_filter($contracts, fn($c) => $c['old'])))];
    }

    /** 견적·계약의 운송비 줄에서 구간·톤수·고객사 단가 */
    public static function transportRow(array $d): array
    {
        return array_map(fn($v) => is_scalar($v) ? (string)$v : '', array_intersect_key($d, array_flip(['from', 'via', 'dest', 'address', 'ton', 'trip', 'price', 'note'])));
    }

    /** 견적에는 상차지 칸이 없고 비고에 "- 출발지 : 센터명 / 지역" 으로 적힘 (계약도 그대로 이어받음) @return string[] */
    public static function originsOf(?string $remarks): array
    {
        $lines = (array)((json_decode((string)$remarks, true) ?: [])['transport'] ?? []);
        preg_match_all('/출발지\s*[:：]\s*(.+)/u', implode("\n", array_filter($lines, 'is_string')), $m);
        return array_values(array_unique(array_map('trim', $m[1])));
    }

    /** 거래처 이름(약칭·상호) 또는 거래처 번호 → 수송 단가에서 쓰는 협력사 번호. 협력사로 등록되지 않았으면 null */
    public static function carrierId(string $name, ?int $partnerId = null): ?int
    {
        $id = ($partnerId ? Db::value('SELECT carrier_id FROM partners WHERE id = ?', [$partnerId]) : null)
            ?: Db::value("SELECT carrier_id FROM partners WHERE carrier_id IS NOT NULL AND (short_name = ? OR name = ?) ORDER BY status = 'active' DESC, short_name <=> ? DESC, id LIMIT 1", [$name, $name, $name]);
        return $id ? (int)$id : null;
    }

    public function show(Request $req): array
    {
        self::internal();
        $q = self::find($req->id());
        $id = (int)$q['id'];
        $cost = Auth::can('quote.cost');
        $items = [];
        foreach (Db::all('SELECT id, section, data FROM quote_items WHERE quote_id = ? ORDER BY section, sort, id', [$id]) as $r) {
            if (!isset(Sections::SECTIONS[$r['section']])) {
                continue;
            }
            $d = json_decode((string)$r['data'], true) ?: [];
            if (!$cost) {
                $d = array_diff_key($d, array_flip(Sections::costKeys(Sections::SECTIONS[$r['section']])));
            }
            $items[$r['section']][] = ['id' => (int)$r['id']] + $d;
        }
        $out = array_intersect_key($q, array_flip(['quote_no', 'quote_date', 'customer_name', 'contract_name', 'sender_name', 'sender_address', 'title', 'status']));
        return $out + [
            'id' => $id,
            'revision' => (int)$q['revision'],
            'version' => (int)$q['version'],
            'customer_partner_id' => $q['customer_partner_id'] !== null ? (int)$q['customer_partner_id'] : null,
            'contract_partner_id' => $q['contract_partner_id'] !== null ? (int)$q['contract_partner_id'] : null,
            'sections' => self::split($q['section_order']),
            'remarks' => (object)(json_decode((string)$q['remarks'], true) ?: []),
            'labels' => (object)Sections::labels(json_decode((string)$q['labels'], true) ?: [], Auth::can('quote.cost')),
            'items' => (object)$items,
            'contract_id' => self::contractIds([$id])[$id] ?? null,
            'emails' => $q['customer_partner_id'] ? array_column(Db::all("SELECT email FROM partner_contacts WHERE partner_id = ? AND recv_email = 1 AND COALESCE(email, '') <> '' ORDER BY is_primary DESC, sort", [$q['customer_partner_id']]), 'email') : [],
            'revisions' => Db::all('SELECT id, quote_no, revision, quote_date, status FROM quotes WHERE customer_name = ? AND contract_name = ? AND title = ? ORDER BY revision', [$q['customer_name'], $q['contract_name'], $q['title']]),
        ];
    }

    public function store(Request $req): array
    {
        self::internal();
        [$head, $rows] = $this->validate($req->input());
        $id = Db::transaction(function () use ($head, $rows) {
            return self::create($head, $rows);
        });
        return ['id' => $id];
    }

    /** 새 견적 넣기. 차수·견적번호는 여기서 정함 (번호가 겹치면 초까지 붙임) */
    private static function create(array $head, array $rows): int
    {
        $rev = 1 + (int)Db::value('SELECT MAX(revision) FROM quotes WHERE customer_name = ? AND contract_name = ? AND title = ? FOR UPDATE', [$head['customer_name'], $head['contract_name'], $head['title']]);
        $no = date('YmdHi') . "-$rev";
        if (Db::value('SELECT id FROM quotes WHERE quote_no = ?', [$no])) {
            $no = date('YmdHis') . "-$rev";
        }
        try {
            $id = Db::insert('quotes', $head + ['quote_no' => $no, 'revision' => $rev, 'created_by' => Auth::id()]);
        } catch (\PDOException $e) {
            if ($e->getCode() === '23000') {
                throw new HttpException(409, '같은 시각에 다른 견적이 등록됐습니다. 다시 저장해 주세요.');
            }
            throw $e;
        }
        self::insertItems($id, $rows);
        Audit::log('quote', 'quote', $id, 'create', ['quote_no' => $no, 'customer' => $head['customer_name'], 'title' => $head['title']]);
        return $id;
    }

    public function update(Request $req): array
    {
        self::internal();
        $id = $req->id();
        $in = $req->input();
        $old = self::find($id);
        $names = array_map(fn($r) => array_values(array_intersect_key(json_decode((string)$r['data'], true) ?: [], self::FIRMS)), Db::all('SELECT data FROM quote_items WHERE quote_id = ?', [$id]));
        [$head, $rows] = $this->validate($in, Sections::SECTIONS, $old + ['names' => array_merge([], ...$names)]);
        Db::transaction(function () use ($id, $in, $head, $rows) {
            $q = self::find($id, true);
            if ($q['status'] === 'won') {
                throw new HttpException(409, '확정된 견적은 고칠 수 없습니다. [새 차수 만들기]를 쓰거나 확정을 되돌리세요.');
            }
            if ((int)($in['version'] ?? 0) !== (int)$q['version']) {
                throw new HttpException(409, '다른 직원이 먼저 고친 견적입니다. 새로 열어 확인한 뒤 다시 저장하세요.');
            }
            // 원가를 못 보는 직원이 저장하면 같은 줄의 원가는 그대로 둠
            $old = [];
            foreach (Db::all('SELECT id, section, data FROM quote_items WHERE quote_id = ?', [$id]) as $r) {
                $old[(int)$r['id']] = [$r['section'], json_decode((string)$r['data'], true) ?: []];
            }
            if (!Auth::can('quote.cost')) {
                foreach ($rows as $section => &$list) {
                    $keys = array_flip(Sections::costKeys(Sections::SECTIONS[$section]));
                    foreach ($list as &$row) {
                        [$sec, $prev] = $old[$row['id']] ?? ['', []];
                        $row['data'] = array_diff_key($row['data'], $keys) + ($sec === $section ? array_intersect_key($prev, $keys) : []);
                    }
                    unset($row);
                }
                unset($list);
                // 원가 칸 머리글 이름도 그대로 둠
                $keep = Sections::labels(json_decode((string)$q['labels'], true) ?: []);
                $mine = json_decode((string)$head['labels'], true) ?: [];
                foreach ($keep as $sec => $cols) {
                    foreach ($cols as $k => $v) {
                        if (in_array($k, Sections::costKeys(Sections::SECTIONS[$sec]), true)) {
                            $mine[$sec][$k] = $v;
                        }
                    }
                }
                $head['labels'] = $mine ? json_encode($mine, JSON_UNESCAPED_UNICODE) : null;
            }
            $sameGroup = $q['customer_name'] === $head['customer_name'] && $q['contract_name'] === $head['contract_name'] && $q['title'] === $head['title'];
            if (!$sameGroup) {
                // 고객사·계약사·제목이 바뀌면 그 묶음의 차수로 다시 매김 (견적번호의 앞부분은 유지)
                $head['revision'] = 1 + (int)Db::value('SELECT MAX(revision) FROM quotes WHERE customer_name = ? AND contract_name = ? AND title = ? AND id <> ?', [$head['customer_name'], $head['contract_name'], $head['title'], $id]);
                $no = preg_replace('/-\d+$/', '', $q['quote_no']) . '-' . $head['revision'];
                if (!Db::value('SELECT id FROM quotes WHERE quote_no = ? AND id <> ?', [$no, $id])) {
                    $head['quote_no'] = $no;
                }
            }
            Db::update('quotes', $head + ['version' => (int)$q['version'] + 1, 'updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], $id);
            Db::query('DELETE FROM quote_items WHERE quote_id = ?', [$id]);
            self::insertItems($id, $rows);
            // 줄 단가가 바뀐 것도 이력에 남김 (이전 단가 줄 전체)
            $flat = fn(array $list) => array_map(fn($x) => json_encode($x, JSON_UNESCAPED_UNICODE), $list);
            $before = $flat(array_values($old));
            $after = [];
            foreach ($rows as $section => $list) {
                foreach ($list as $r) {
                    $after[] = [$section, $r['data']];
                }
            }
            $diff = Audit::diff($q, $head);
            $removed = array_values(array_diff($before, $flat($after)));
            if ($removed) {
                $diff['items_before'] = $removed;
            }
            Audit::log('quote', 'quote', $id, 'update', $diff);
        });
        return ['id' => $id];
    }

    public function status(Request $req): array
    {
        self::internal();
        $id = $req->id();
        $to = (string)$req->get('status');
        if (!isset(self::STATUSES[$to])) {
            throw HttpException::validation(['status' => '상태가 올바르지 않습니다.']);
        }
        Db::transaction(function () use ($id, $to) {
            $q = self::find($id, true);
            if ($q['status'] === 'won' && $to !== 'won') {
                Auth::require('quote.unconfirm'); // 확정 풀기는 대표·수석만 (12-22 사용자)
                if (self::contractIds([$id])) {
                    throw new HttpException(409, '이 견적으로 등록한 계약이 있어 확정을 풀 수 없습니다. 단가가 바뀌면 [새 차수 만들기]로 새 견적을 만드세요. 잘못 등록했다면 계약을 먼저 지우세요.');
                }
            }
            if ($to !== 'draft' && !Db::value('SELECT COUNT(*) FROM quote_items WHERE quote_id = ?', [$id])) {
                throw HttpException::validation(['status' => '단가를 한 행 이상 적은 뒤 바꿀 수 있습니다.']);
            }
            Db::update('quotes', ['status' => $to, 'version' => (int)$q['version'] + 1, 'updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], $id);
            Audit::log('quote', 'quote', $id, 'status', ['status' => [$q['status'], $to]]);
        });
        return ['ok' => true];
    }

    /**
     * 견적 번호 → 계약 번호. 계약 표(036)가 아직 없으면 빈 배열:
     * 파일 업로드 뒤 setup.php 를 돌리기 전에도 견적 화면이 열리게 함 (계약 기능만 그때까지 없음)
     * @param array<int|string> $ids @return array<int,int>
     */
    private static function contractIds(array $ids): array
    {
        $ids = array_values(array_filter(array_map('intval', $ids)));
        if (!$ids) {
            return [];
        }
        try {
            $rows = Db::all('SELECT quote_id, id FROM contracts WHERE quote_id IN (' . implode(',', $ids) . ')');
        } catch (\PDOException $e) {
            if ($e->getCode() === '42S02') { // 표 없음
                return [];
            }
            throw $e;
        }
        return array_map('intval', array_column($rows, 'id', 'quote_id'));
    }

    /** 새 차수: 내용(원가 포함)을 그대로 복사해 작성중으로 */
    public function revise(Request $req): array
    {
        self::internal();
        $id = $req->id();
        $new = Db::transaction(function () use ($id) {
            $q = self::find($id, true);
            $head = array_intersect_key($q, array_flip(['customer_partner_id', 'customer_name', 'contract_partner_id', 'contract_name', 'sender_name', 'sender_address', 'title', 'section_order', 'remarks', 'labels']));
            $rows = [];
            foreach (Db::all('SELECT section, data FROM quote_items WHERE quote_id = ? ORDER BY section, sort, id', [$id]) as $r) {
                $rows[$r['section']][] = ['data' => json_decode((string)$r['data'], true) ?: []];
            }
            return self::create($head + ['quote_date' => date('Y-m-d'), 'status' => 'draft'], $rows);
        });
        return ['id' => $new];
    }

    public function destroy(Request $req): array
    {
        self::internal();
        $id = $req->id();
        $q = self::find($id);
        if ($q['status'] === 'won') {
            throw new HttpException(409, '확정된 견적은 지울 수 없습니다. 확정을 되돌린 뒤 지우세요.');
        }
        Db::query('DELETE FROM quotes WHERE id = ?', [$id]);
        Audit::log('quote', 'quote', $id, 'delete', ['quote_no' => $q['quote_no'], 'customer' => $q['customer_name'], 'title' => $q['title']]);
        return ['ok' => true];
    }

    /** 줄의 업체 칸. 견적의 운송사 1·2와 택배사 */
    private const FIRMS = ['haul1' => '운송사 1', 'haul2' => '운송사 2', 'courier' => '택배사'];

    /** @param array $was 고치는 견적·계약 (이미 저장된 고객사·계약사 이름과 names = 줄에 있던 업체 이름) @return array{0: array, 1: array<string, array<int, array{id:int,data:array}>>} */
    public function validate(array $in, array $defs = Sections::SECTIONS, array $was = []): array
    {
        $head = [
            'quote_date' => substr((string)(Input::datetime($in, 'quote_date') ?? date('Y-m-d')), 0, 10),
            'customer_name' => Input::str($in, 'customer_name', 100),
            'contract_name' => Input::str($in, 'contract_name', 100),
            'title' => Input::str($in, 'title', 200),
            'sender_name' => Input::str($in, 'sender_name', 100),
            'sender_address' => Input::str($in, 'sender_address', 255),
        ];
        Input::required($head, ['customer_name' => '고객사', 'contract_name' => '계약사', 'title' => '제목']);
        // 등록된 거래처만 (12-31 사용자). 전부터 저장된 이름은 그대로 둠
        foreach (['customer' => '고객사', 'contract' => '계약사'] as $k => $l) {
            $head["{$k}_name"] = Names::partner($head["{$k}_name"], "{$k}_name", $l, $was["{$k}_name"] ?? null);
            $head["{$k}_partner_id"] = Db::value("SELECT id FROM partners WHERE COALESCE(NULLIF(short_name, ''), name) = ? ORDER BY id = ? DESC, status = 'active' DESC, id LIMIT 1",
                [$head["{$k}_name"], (int)($in["{$k}_partner_id"] ?? 0)]) ?: null;
        }
        $order = array_values(array_unique(array_filter(is_array($in['sections'] ?? null) ? $in['sections'] : [], fn($s) => is_string($s) && isset(Sections::SECTIONS[$s]))));
        if (!$order) {
            throw HttpException::validation(['sections' => '견적 항목을 하나 이상 고르세요.']);
        }
        $head['section_order'] = implode(',', $order);
        $rows = [];
        $remarks = [];
        foreach ($order as $s) {
            $def = $defs[$s];
            $list = is_array($in['items'][$s] ?? null) ? array_values($in['items'][$s]) : [];
            if (count($list) > Sections::MAX_ROWS) {
                throw HttpException::validation(['items' => "{$def['label']}: 한 항목은 " . Sections::MAX_ROWS . '행까지 적을 수 있습니다.']);
            }
            $rows[$s] = [];
            foreach ($list as $i => $row) {
                $data = is_array($row) ? Sections::clean($def, $row, $def['label'] . ' ' . ($i + 1) . '번째 행') : [];
                foreach (array_intersect_key(self::FIRMS, $data) as $k => $l) {
                    $also = $k === 'courier' ? $couriers ??= array_column(PresetController::all(true)['parcel'] ?? [], 'courier') : [];
                    $data[$k] = Names::partner($data[$k], 'items', $def['label'] . ' ' . ($i + 1) . "번째 행 $l", $was['names'] ?? [], $also);
                }
                if ($data) {
                    $rows[$s][] = ['id' => (int)($row['id'] ?? 0), 'data' => $data];
                }
            }
            $lines = is_array($in['remarks'][$s] ?? null) ? $in['remarks'][$s] : [];
            $lines = array_values(array_filter(array_map(fn($x) => is_scalar($x) ? mb_substr(trim((string)$x), 0, 300) : '', array_slice($lines, 0, 50)), 'strlen'));
            if ($lines) {
                $remarks[$s] = $lines;
            }
        }
        $head['remarks'] = $remarks ? json_encode($remarks, JSON_UNESCAPED_UNICODE) : null;
        $labels = Sections::labels($in['labels'] ?? null, Auth::can('quote.cost'));
        $head['labels'] = $labels ? json_encode($labels, JSON_UNESCAPED_UNICODE) : null;
        return [$head, $rows];
    }

    public static function insertItems(int $id, array $rows): void
    {
        foreach ($rows as $section => $list) {
            foreach ($list as $i => $r) {
                Db::insert('quote_items', ['quote_id' => $id, 'section' => $section, 'sort' => $i, 'data' => json_encode((object)$r['data'], JSON_UNESCAPED_UNICODE)]);
            }
        }
    }

    public static function internal(): void
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
    }

    private static function split(?string $s): array
    {
        return array_values(array_filter(explode(',', (string)$s), fn($x) => isset(Sections::SECTIONS[$x])));
    }

    private static function find(int $id, bool $lock = false): array
    {
        $q = Db::one('SELECT * FROM quotes WHERE id = ?' . ($lock ? ' FOR UPDATE' : ''), [$id]);
        if (!$q) {
            throw new HttpException(404, '견적을 찾을 수 없습니다.');
        }
        return $q;
    }
}

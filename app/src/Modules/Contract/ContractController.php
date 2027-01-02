<?php
declare(strict_types=1);

namespace App\Modules\Contract;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Quote\PresetController;
use App\Modules\Core\CenterController;
use App\Modules\Core\Names;
use App\Modules\Quote\QuoteController;
use App\Modules\Quote\Sections;
use App\Modules\Settlement\Calc;
use App\Modules\Transport\RateSetController;

/**
 * 계약관리 (12-22 사용자, 엑셀 참조). 내부 직원만.
 *  - 견적 없이 직접 적은 계약(quote_id 없음)은 고객사 단가까지 계약에서 고침
 *  - 확정 견적 1건 = 계약 1건. 고객사 단가(= 계약사 단가)는 견적에서 복사해 고정, 단가가 바뀌면 새 차수 견적 → 새 계약
 *  - 항목마다 정산구조 + 1~5차 협력사(12-31 사용자: 5차까지), 줄마다 하불 단가 1~5차
 *  - 하불 단가·손익은 contract.cost 권한이 없으면 내려주지 않음. 등록·수정은 contract.edit 와 contract.cost 둘 다 필요
 */
class ContractController
{
    /** 정산구조 (엑셀 "정산구조"). 동급 = 같은 단계라 모두 바로 위 업체에게 받음 */
    public const STRUCTURES = [
        'seq' => '순차하불', '1-2' => '1-2차 동급', '1-3' => '1-3차 동급', '1-4' => '1-4차 동급', '1-5' => '1-5차 동급',
        '2-3' => '2-3차 동급', '2-4' => '2-4차 동급', '2-5' => '2-5차 동급', '3-4' => '3-4차 동급', '3-5' => '3-5차 동급', '4-5' => '4-5차 동급',
    ];
    /** 계약에만 있는 칸 (엑셀 계약단가 "정산 항목", 12-22 사용자). 견적에는 없고 계약에서 적음 */
    private const GRADE_COLS = [
        'install' => [['set', '세트구분', 'text', 'print'], ['ship', '배송구분', 'text', 'print'], ['grade', '등급구분', 'text', 'print'], ['settle', '정산등급', 'text', 'print']],
        'parcel' => [['set', '세트구분', 'text', 'print'], ['ship', '배송구분', 'text', 'print'], ['grade', '등급구분', 'text', 'print'], ['settle', '정산등급', 'text', 'print'], // 설치비와 같음 (12-24 사용자 "택배비도 동일")
            ['claim', '기타비용(부가합계)', 'num', '']], // 협력사가 청구하는 추가비 금액, 부가세 포함. 공급가액은 화면에서 ÷ 1.1. 적힌 행은 화면에서 "택배비 추가비용" 표로 나눠 보임 (12-24 사용자)
        // 정산등급마다 추가비 단가가 다르면 줄을 나눠 적음. 비우면 모든 품목 (12-24 사용자 "양중비외 실비도 정산등급을 만드는게")
        'extra' => [['settle', '정산등급', 'text', 'print']],
        // 상차지마다 운송 단가가 다르면 줄을 나눠 적음. 비우면 모든 상차지 (12-27)
        'transport' => [['from', '상차지명', 'text', 'print'], ['via', '경유지명', 'text', 'print']],
        // 청구단위 = 비우면 파일의 수량 그대로, 파레트면 주문수량 ÷ 1파렛트 적재량(올림), 주문 건이면 한 주문에 한 번. 작업 대상을 적은 줄은 내역에 그 말이 있는 출고에만 입출고비와 따로 더하는 작업비 (2027-01-02 사용자)
        'handling' => [['per', '청구단위', 'text', 'print'], ['work', '작업비 대상', 'text', 'print']],
        // 센터마다 보관 단가가 다르면 줄을 나눠 적음. 비우면 모든 센터 (12-22 사용자)
        // 반영평수 = 파렛트 1개를 몇 평으로 청구할지 (12-24 사용자, 엑셀 계약단가 "반영평수"). 보관비 정산이 씀
        // 정산방식 = 월말재고(비워 두면) / 일별 파레트: 날마다의 파레트 수 × 하루 단가 (2027-01-02 사용자)
        'storage' => [['center', '센터', 'text', 'print'], ['method', '정산방식', 'text', 'print'], ['area', '반영평수', 'num', 'print']],
    ];
    /** 하불 단가를 적는 칸 (견적 항목별). 택배비 청구합계는 화면에서 더해서 보여 줌 */
    public const PRICE_KEYS = [
        'install' => ['metro', 'local', 'jeju'], 'parcel' => ['fee', 'work', 'pack'], 'handling' => ['price'], 'storage' => ['price'],
        'transport' => ['price'], 'delivery' => ['pct'], 'extra' => ['price', 'per_floor', 'removal'], 'as' => ['check'],
    ];
    /**
     * 단가 칸 대신 줄의 구분으로 나눈 단가 규칙 (12-24 사용자). 규칙 이름 => [이름, 적용되는 단가 칸(첫 번째가 기본), 줄의 구분에서 찾는 글자]
     * 층당·내림 칸은 구분과 상관없이 그 칸의 규칙을, 청구단가는 구분에 맞는 규칙을 씀. price = 아무 구분에도 안 맞는 줄
     */
    private const RULE_KINDS = [
        'extra' => [
            'ladder' => ['사다리차', ['price'], '사다리'], 'stair' => ['계단배송비', ['price'], '계단|양중'], 'toll' => ['통행료', ['price'], '통행료'],
            'removal' => ['내림서비스', ['removal', 'price'], '내림'], 'per_floor' => ['층당 배송비', ['per_floor', 'price'], '층당'], 'price' => ['그 밖의 실비', ['price'], ''],
        ],
    ];
    /** 단가 말고 협력사마다 따로 적을 수 있는 칸. 반영평수는 협력사와 고객사가 다를 수 있음 (12-24 사용자). 비우면 고객사와 같음 */
    private const TIER_KEYS = ['storage' => ['area']];
    /** 견적으로 만든 계약에 직접 추가한 줄의 표시 (contract_items.data 안). 견적 줄과 달리 품목·고객사 단가도 고치고 지울 수 있음 (12-22 사용자) */
    private const ADDED = '_added';
    /** 기타 정산의 기본 구조 (2027-01-02 사용자). 계약 항목이 아니라 contract_sections 에만 있음. 정산할 때 처음 채우는 값이고 건마다 바꿈. 정하지 않으면 줄이 없음 */
    private const ETC = 'etc';
    /** 사업 구분 (12-22 사용자) => 그 구분에 드는 계약 항목. 도급운영은 항목으로 알 수 없어 직접 고름 */
    private const BIZ = [
        '설치운영' => ['install', 'delivery', 'extra', 'as'], '택배운영' => ['parcel'], '보관운영' => ['handling', 'storage'], '수송운영' => ['transport'], '도급운영' => [],
    ];
    /** 협력사 단계 수. contract_sections 의 tierN_name 칸과 화면 contracts.js 의 TIERS, 정산 검증 STAGES 와 같아야 함 */
    public const TIERS = 5;
    /** 새 계약으로 바뀐 계약인지 (contracts c) */
    private const REPLACED = '(EXISTS (SELECT 1 FROM contracts n WHERE n.prev_contract_id = c.id))';
    /** 규칙의 끝수: 양수 올림, 음수 내림, 1 = 원 단위 반올림 */
    private const ROUNDS = [1, 100, 500, 1000, -100, -500, -1000];

    public function index(Request $req): array
    {
        QuoteController::internal();
        $where = '1=1';
        $p = [];
        if ($q = trim((string)$req->query('q', ''))) {
            $like = '%' . addcslashes($q, '%_\\') . '%';
            $where .= " AND (CONCAT_WS(' ', c.customer_name, c.contract_name, c.title) LIKE ?
                        OR EXISTS (SELECT 1 FROM contract_sections s WHERE s.contract_id = c.id AND CONCAT_WS(' ', s.tier1_name, s.tier2_name, s.tier3_name, s.tier4_name, s.tier5_name) LIKE ?))";
            $p = [$like, $like];
        }
        if (isset(Sections::SECTIONS[$section = (string)$req->query('section', '')])) {
            $where .= ' AND FIND_IN_SET(?, c.section_order)';
            $p[] = $section;
        }
        $biz = (string)$req->query('biz', '');
        $today = date('Y-m-d');
        $ended = "(c.status = 'ended' OR (COALESCE(c.end_date < '$today', 0) AND " . self::REPLACED . '))';
        $state = [
            // 기간이 지난 계약도 [계약 종료]를 누르기 전에는 진행중에 함께 보임 (12-22 사용자: 갱신 협의 중인 계약이 있음)
            'active' => " AND NOT $ended AND c.start_date <= '$today'",
            'expired' => " AND NOT $ended AND c.end_date < '$today'",
            'extended' => " AND NOT $ended AND c.first_end < '$today' AND c.end_date >= '$today'",
            'planned' => " AND NOT $ended AND c.start_date > '$today'",
            'ended' => " AND $ended",
        ][(string)$req->query('state', '')] ?? '';
        $rows = Db::all("SELECT c.*, " . self::REPLACED . " AS replaced
                         FROM contracts c WHERE $where$state ORDER BY c.customer_name, c.start_date DESC, c.id DESC LIMIT 500", $p);
        if (isset(self::BIZ[$biz])) { // 040 전에도 목록이 열리도록 SQL 대신 여기서 고름
            $rows = array_values(array_filter($rows, fn($r) => in_array($biz, self::bizOf($r), true)));
        }
        $chains = $raw = [];
        if ($rows) {
            $ids = array_map(fn($r) => (int)$r['id'], $rows);
            foreach (Db::all('SELECT * FROM contract_sections WHERE contract_id IN (' . implode(',', $ids) . ')') as $s) {
                $raw[(int)$s['contract_id']][] = $s;
                $chains[(int)$s['contract_id']][$s['section']] = array_diff_key(self::chain($s), self::COST_ONLY);
            }
        }
        $items = [];
        $files = self::canEdit() ? ContractFiles::counts() : null; // 계약서는 등록·수정하는 사람에게만
        $skips = $files === null ? [] : DocSend::skips();
        foreach ($rows as $r) {
            $id = (int)$r['id'];
            $sections = [];
            foreach (self::split($r['section_order']) as $s) {
                $sections[] = ['key' => $s] + ($chains[$id][$s] ?? self::chain([]));
            }
            $items[] = ['id' => $id, 'state' => self::state($r), 'sections' => $sections, 'biz' => self::bizOf($r)]
                + array_intersect_key($r, array_flip(['customer_name', 'contract_name', 'title', 'contract_date', 'start_date', 'end_date'])) + self::renewal($r)
                + ($files === null ? [] : ['files' => array_sum($files[$id] ?? []), 'doc_send' => DocSend::listed($r['contract_name'], $raw[$id] ?? [], $skips[$id] ?? [])]);
        }
        return [
            'today' => $today,
            // 종료일이나 연장이 끝나 연장할지 정해야 하는 계약 수 (검색과 상관없이)
            'expired_count' => (int)Db::value("SELECT COUNT(*) FROM contracts c WHERE NOT $ended AND c.end_date < '$today'"),
            'items' => $items,
            'biz_types' => array_keys(self::BIZ),
            'section_labels' => array_map(fn($d) => $d['label'], Sections::SECTIONS),
            // 확정했지만 아직 계약이 없는 견적
            'waiting' => self::canEdit() ? Db::all("SELECT q.id, q.quote_no, q.quote_date, q.revision, q.customer_name, q.contract_name, q.title FROM quotes q
                WHERE q.status = 'won' AND NOT EXISTS (SELECT 1 FROM contracts c WHERE c.quote_id = q.id) ORDER BY q.updated_at DESC, q.id DESC LIMIT 100") : [],
        ];
    }

    public function show(Request $req): array
    {
        QuoteController::internal();
        $c = self::find($req->id());
        $id = (int)$c['id'];
        $out = array_intersect_key($c, array_flip(['customer_name', 'contract_name', 'title', 'contract_date', 'start_date', 'end_date', 'memo'])) + self::renewal($c);
        $send = self::canEdit() ? ['doc_send' => DocSend::listed($c['contract_name'], Db::all('SELECT * FROM contract_sections WHERE contract_id = ?', [$id]), DocSend::skips($id)[$id] ?? [])] : [];
        return $out + $send + self::common() + self::content($c, Auth::can('contract.cost')) + [
            'id' => $id,
            'biz' => self::bizOf($c),
            'version' => (int)$c['version'],
            'today' => date('Y-m-d'),
            'state' => self::state($c),
            'ended' => $c['status'] === 'ended',
            'free' => $c['quote_id'] === null,
            'quote' => $c['quote_id'] ? Db::one('SELECT id, quote_no, quote_date, revision FROM quotes WHERE id = ?', [$c['quote_id']]) : null,
            'prev' => $c['prev_contract_id'] ? Db::one('SELECT id, title, start_date, end_date FROM contracts WHERE id = ?', [$c['prev_contract_id']]) : null,
            'next' => Db::one('SELECT id, title, start_date, end_date FROM contracts WHERE prev_contract_id = ? ORDER BY id DESC LIMIT 1', [$id]),
        ];
    }

    /** 계약의 항목·구조·단가. $cost 가 아니면 하불 단가를 뺌 */
    private static function content(array $c, bool $cost): array
    {
        $items = [];
        foreach (Db::all('SELECT id, section, data, subs FROM contract_items WHERE contract_id = ? ORDER BY section, sort, id', [$c['id']]) as $r) {
            $data = self::json($r['data']);
            $added = isset($data[self::ADDED]);
            unset($data[self::ADDED]);
            $fee = $r['section'] === 'parcel' && Calc::feeName($data) !== null;
            if (!$cost) {
                unset($data['claim']); // 협력사가 청구하는 금액
            }
            $items[$r['section']][] = ['id' => (int)$r['id'], 'data' => (object)$data] + ($fee ? ['fee' => true] : []) + ($added ? ['added' => true] : []) + ($cost ? ['subs' => (object)self::json($r['subs'])] : []);
        }
        $chains = [];
        foreach (Db::all('SELECT * FROM contract_sections WHERE contract_id = ?', [$c['id']]) as $s) {
            $chains[$s['section']] = array_diff_key(self::chain($s), $cost ? [] : self::COST_ONLY);
        }
        return [
            'sections' => self::split($c['section_order']),
            'remarks' => (object)self::json($c['remarks']),
            'labels' => (object)Sections::labels(self::json($c['labels']), false),
            'chains' => (object)$chains,
            'items' => (object)$items,
        ];
    }

    /**
     * 고객사 하나의 운송비 계약 (수송 단가의 [견적·계약에서 가져오기], QuoteController::transport 와 같은 꼴). 하불 단가는 볼 권한이 있을 때만
     * @param array $partner {id, name, alias}
     */
    public static function transportOf(array $partner): array
    {
        $rows = Db::all('SELECT c.*, q.quote_no, q.revision, ' . self::REPLACED . " AS replaced FROM contracts c LEFT JOIN quotes q ON q.id = c.quote_id
            WHERE (c.customer_partner_id = ? OR (c.customer_partner_id IS NULL AND c.customer_name IN (?, ?))) AND (EXISTS (SELECT 1 FROM contract_items i WHERE i.contract_id = c.id AND i.section = 'transport')
                OR EXISTS (SELECT 1 FROM contract_sections s WHERE s.contract_id = c.id AND s.section = 'transport' AND (s.tier1_name IS NOT NULL OR c.contract_partner_id IS NOT NULL OR c.contract_name <> '')))
            ORDER BY c.start_date DESC, c.id DESC LIMIT 100", [$partner['id'], $partner['alias'], $partner['name']]);
        if (!$rows) {
            return [];
        }
        $cost = Auth::can('contract.cost') && Auth::can('transport.amount.purchase');
        $ids = implode(',', array_map(fn($r) => (int)$r['id'], $rows));
        $sections = array_column(Db::all("SELECT * FROM contract_sections WHERE section = 'transport' AND contract_id IN ($ids)"), null, 'contract_id');
        $items = [];
        foreach (Db::all("SELECT contract_id, data, subs FROM contract_items WHERE section = 'transport' AND contract_id IN ($ids) ORDER BY sort, id") as $r) {
            $subs = $cost ? array_filter(self::json($r['subs'])['price'] ?? [], 'is_numeric') : [];
            $items[(int)$r['contract_id']][] = QuoteController::transportRow(self::json($r['data'])) + ['subs' => (object)$subs];
        }
        $labels = ['active' => '계약 진행중', 'extended' => '계약 자동연장', 'planned' => '계약 시작 전', 'expired' => '계약 기간 지남', 'ended' => '계약 종료'];
        // 계약사가 이름으로만 적힌 계약은 같은 이름의 거래처로
        $partnerId = function (array $c): ?int {
            $id = $c['contract_partner_id'] ?? ((string)$c['contract_name'] === '' ? null : Db::value("SELECT id FROM partners WHERE short_name = ? OR name = ? ORDER BY status = 'active' DESC, id LIMIT 1", [$c['contract_name'], $c['contract_name']]));
            return $id ? (int)$id : null;
        };
        return array_map(function ($c) use ($sections, $items, $labels, $cost, $partnerId) {
            $s = $sections[$c['id']] ?? [];
            $chain = [];
            foreach (self::tierNames($s) as $i => $name) {
                $chain[] = ['label' => ($i + 1) . '차', 'name' => $name, 'carrier_id' => QuoteController::carrierId($name, (int)($s['tier' . ($i + 1) . '_id'] ?? 0) ?: null)];
            }
            $state = self::state($c);
            return [
                'kind' => 'contract', 'id' => (int)$c['id'], 'quote_id' => $c['quote_id'] !== null ? (int)$c['quote_id'] : null, 'quote_no' => $c['quote_no'], 'revision' => (int)$c['revision'],
                'old' => $state === 'ended', 'status_label' => $labels[$state], 'title' => $c['title'], 'date' => $c['start_date'], 'contract_name' => $c['contract_name'],
                'contract_partner_id' => $partnerId($c), 'hidden' => !$cost,
                'structure' => self::STRUCTURES[$s['structure'] ?? 'seq'] ?? '', 'origins' => QuoteController::originsOf($c['remarks']), 'chain' => $chain, 'rows' => $items[(int)$c['id']] ?? [],
            ];
        }, $rows);
    }

    /** [계약 등록] 메뉴에서 고를 견적: 아직 계약이 없는 확정 견적 먼저, 그다음 확정 전 견적(마지막 차수만) */
    public function quotes(Request $req): array
    {
        self::requireEdit();
        return ['items' => Db::all("SELECT q.id, q.quote_no, q.quote_date, q.revision, q.customer_name, q.contract_name, q.title, q.status FROM quotes q
            WHERE (q.status = 'won' AND NOT EXISTS (SELECT 1 FROM contracts c WHERE c.quote_id = q.id))
               OR (q.status IN ('draft', 'sent') AND NOT EXISTS (SELECT 1 FROM quotes n WHERE n.customer_name = q.customer_name AND n.contract_name = q.contract_name AND n.title = q.title AND n.revision > q.revision))
            ORDER BY q.status = 'won' DESC, q.quote_date DESC, q.id DESC LIMIT 300")];
    }

    /** 확정 견적으로 만드는 새 계약의 첫 내용. 같은 고객사·계약사의 이전 계약이 있으면 구조와, 같은 줄의 하불 단가를 이어받음 */
    public function draft(Request $req): array
    {
        self::requireEdit();
        $q = self::wonQuote($req->id());
        $olds = Db::all('SELECT c.*, ' . self::REPLACED . ' AS replaced FROM contracts c WHERE c.customer_name = ? AND c.contract_name = ? ORDER BY c.title = ? DESC, c.start_date DESC, c.id DESC', [$q['customer_name'], $q['contract_name'], $q['title']]);
        $sections = self::split($q['section_order']);
        $live = array_values(array_filter($olds, fn($o) => self::state($o) !== 'ended'));
        // 대체할 계약을 미리 고르는 것은 같은 제목의 견적으로 만든 계약이 하나로 정해질 때만. 사업 구분만 같은 계약은 다른 계약일 수 있어 사람이 고름
        $biz = self::bizFrom($sections);
        $same = array_values(array_filter($live, fn($o) => $o['title'] === $q['title']));
        if (count($same) > 1) {
            $same = array_values(array_filter($same, fn($o) => self::bizOf($o) === $biz));
        }
        $same = count($same) === 1 ? $same[0] : null;
        if ($same) {
            $biz = self::bizOf($same);
        }
        // 구조·하불 단가는 대체할 계약, 같은 사업 구분, 최근 계약 차례로 이어받음
        $rank = fn($o) => $same && $o['id'] === $same['id'] ? 0 : (self::bizOf($o) === $biz ? 1 : (array_intersect(self::bizOf($o), $biz) ? 2 : 3));
        usort($olds, fn($a, $b) => $rank($a) <=> $rank($b)); // 같은 순위는 위 SQL 의 차례(같은 제목, 최근) 그대로
        $chains = $prices = $grades = $lanes = [];
        foreach ($olds as $o) {
            foreach (Db::all('SELECT * FROM contract_sections WHERE contract_id = ?', [$o['id']]) as $s) {
                $chains[$s['section']] ??= self::chain($s) + ['from' => (int)$o['id']];
            }
        }
        foreach ($chains as $section => $ch) {
            foreach (Db::all('SELECT data, subs FROM contract_items WHERE contract_id = ? AND section = ? ORDER BY sort, id', [$ch['from'], $section]) as $r) {
                $old = self::json($r['data']);
                $key = self::rowKey($section, $old);
                if ($section === 'transport' && !isset($old[self::ADDED])) { // 하차지·톤수가 같고 상차지가 다른 줄은 적힌 차례대로 이어받음
                    $lanes[$key][] = [self::json($r['subs']), array_intersect_key($old, ['from' => 1, 'via' => 1])];
                }
                $prices[$section][$key] ??= self::json($r['subs']);
                $grades[$section][$key] ??= array_intersect_key($old, array_flip(array_column(self::GRADE_COLS[$section] ?? [], 0)));
            }
        }
        $items = $quoted = $turn = [];
        $newRows = self::quoteRows((int)$q['id']);
        $many = array_count_values(array_map(fn($r) => $r[1] === 'transport' ? self::rowKey($r[1], $r[2]) : '', $newRows));
        foreach ($newRows as [$itemId, $section, $data]) {
            if ($section === 'transport' && (count($lanes[$key = self::rowKey($section, $data)] ?? []) > 1 || $many[$key] > 1)) {
                // 줄 수가 다르면 어느 줄인지 알 수 없어 비워 둠
                [$prices[$section][$key], $grades[$section][$key]] = count($lanes[$key] ?? []) === $many[$key] ? $lanes[$key][$turn[$key] = ($turn[$key] ?? -1) + 1] : [[], []];
            }
            $quoted[$section][self::rowKey($section, $data)] = true;
            $items[$section][] = [
                'id' => $itemId,
                // 정산등급의 첫 값은 품목명 + 규격(세트·설치·단순배송 같은 구분은 구분 칸으로). 이전 계약에 적은 값이 있으면 그대로 이어받음
                'data' => (object)(($grades[$section][self::rowKey($section, $data)] ?? [])
                    + (Calc::splits($section) ? self::firstGrade($data) : []) + self::printable($section, $data)),
                'subs' => (object)($prices[$section][self::rowKey($section, $data)] ?? []),
            ];
        }
        if ($same) { // 대체할 계약에 직접 추가했던 줄도 이어받음. 새 견적에 들어온 줄은 견적을 따름
            $n = 0;
            foreach (Db::all('SELECT section, data, subs FROM contract_items WHERE contract_id = ? ORDER BY section, sort, id', [$same['id']]) as $r) {
                $data = self::json($r['data']);
                if (isset($data[self::ADDED]) && in_array($r['section'], $sections, true) && (implode('', array_intersect_key($data, ['center' => 1, 'method' => 1, 'per' => 1, 'work' => 1, 'set' => 1, 'ship' => 1, 'grade' => 1, 'from' => 1, 'via' => 1])) !== '' || !isset($quoted[$r['section']][self::rowKey($r['section'], $data)]))) {
                    unset($data[self::ADDED]);
                    $items[$r['section']][] = ['id' => --$n, 'data' => (object)$data, 'subs' => (object)self::json($r['subs']), 'added' => true];
                }
            }
        }
        return self::common() + [
            'quote' => ['id' => (int)$q['id'], 'quote_no' => $q['quote_no'], 'quote_date' => $q['quote_date'], 'revision' => (int)$q['revision']],
            'customer_name' => $q['customer_name'],
            'contract_name' => $q['contract_name'],
            'title' => $q['title'],
            'biz' => $biz,
            'contract_date' => date('Y-m-d'),
            'start_date' => date('Y-m-d'),
            'end_date' => null,
            'memo' => null,
            'sections' => $sections,
            'remarks' => (object)self::json($q['remarks']),
            'labels' => (object)Sections::labels(self::json($q['labels']), false),
            'chains' => (object)array_intersect_key($chains, array_flip([...$sections, self::ETC])),
            'items' => (object)$items,
            'replaceable' => array_map(self::brief(...), $live),
            'replace_id' => $same ? (int)$same['id'] : null,
        ];
    }

    /** 견적 없이 직접 적는 새 계약 (12-22 사용자). ?from= 이 있으면 그 계약을 복사해 시작 */
    public function blank(Request $req): array
    {
        self::requireEdit();
        $base = ['customer_name' => '', 'contract_name' => '', 'title' => '', 'biz' => [], 'sections' => [], 'remarks' => (object)[], 'labels' => (object)Sections::labels(PresetController::headers(), false),
            'chains' => (object)[], 'items' => (object)[], 'replaceable' => [], 'replace_id' => null];
        if ($from = (int)$req->query('from', 0)) {
            $o = self::find($from);
            $old = self::content($o, true);
            $base = array_intersect_key($o, array_flip(['customer_name', 'contract_name'])) + $old + [
                'title' => '',
                'biz' => self::bizOf($o),
                'replaceable' => self::state($o) === 'ended' ? [] : [self::brief($o)],
                'replace_id' => self::state($o) === 'ended' ? null : $from,
            ];
        }
        return self::common() + $base + ['free' => true, 'quote' => null, 'contract_date' => date('Y-m-d'), 'start_date' => date('Y-m-d'), 'end_date' => null, 'memo' => null];
    }

    public function store(Request $req): array
    {
        self::requireEdit();
        $in = $req->input();
        $head = self::head($in);
        $quoteId = (int)($in['quote_id'] ?? 0);
        $biz = self::biz($in);
        $free = $quoteId ? null : self::freeContent(['title' => implode('·', $biz ?? []) ?: '직접 등록'] + $in);
        $id = Db::transaction(function () use ($in, $head, $quoteId, $free, $biz) {
            if ($free) {
                [$own, $rows] = $free;
            } else {
                $q = self::wonQuote($quoteId, true);
                $labels = Sections::labels(self::json($q['labels']), false);
                $own = array_intersect_key($q, array_flip(['customer_partner_id', 'customer_name', 'contract_partner_id', 'contract_name', 'title', 'remarks']))
                    + ['section_order' => implode(',', self::split($q['section_order'])), 'labels' => $labels ? json_encode($labels, JSON_UNESCAPED_UNICODE) : null];
                foreach (['customer' => '고객사', 'contract' => '계약사'] as $k => $l) { // 견적의 이름 그대로 이어지므로 맞는지만 봄 (이름을 바꾸면 견적과 달라짐)
                    Names::partner($own["{$k}_name"], "{$k}_name", "견적의 $l");
                    $own["{$k}_partner_id"] ??= self::partnerId((string)$own["{$k}_name"]);
                }
                $rows = self::quoteRows($quoteId);
                array_push($rows, ...self::addedRows($in, self::split($q['section_order']), array_count_values(array_column($rows, 1))));
            }
            $chains = self::chains($in, self::split($own['section_order']));
            $n = (int)Db::value("SELECT MAX(CAST(SUBSTRING_INDEX(contract_no, '-', -1) AS UNSIGNED)) FROM contracts WHERE contract_no LIKE ? FOR UPDATE", ['C' . date('ymd') . '-%']);
            $prev = self::replace((int)($in['replace_id'] ?? 0), $own, $head['start_date']);
            try {
                $id = Db::insert('contracts', $head + $own + [
                    'biz' => implode(',', $biz ?? self::bizFrom(self::split($own['section_order']))),
                    'contract_no' => sprintf('C%s-%02d', date('ymd'), $n + 1),
                    'quote_id' => $quoteId ?: null,
                    'prev_contract_id' => $prev,
                    'created_by' => Auth::id(),
                ]);
            } catch (\PDOException $e) {
                if ($e->getCode() === '23000') {
                    throw new HttpException(409, '같은 시각에 다른 계약이 등록됐습니다. 다시 저장해 주세요.');
                }
                self::needBiz($e);
                throw $e;
            }
            self::saveChains($id, $chains);
            self::insertItems($id, $rows, $in, $chains);
            DocSend::inherit($prev, $id);
            Audit::log('contract', 'contract', $id, 'create', ['quote_id' => $quoteId ?: null, 'customer' => $own['customer_name'], 'title' => $own['title'], 'replaces' => $prev]);
            return $id;
        });
        return ['id' => $id];
    }

    /** 직접 적은 계약의 고객사·계약사·제목·항목·단가. 검사는 견적과 같은 규칙 @return array{0:array,1:array} [계약 칸, 줄 목록(quoteRows 와 같은 모양)] */
    private static function freeContent(array $in, array $was = []): array
    {
        [$h, $sections] = (new QuoteController())->validate($in, self::defs(), $was);
        $labels = Sections::labels(self::json($h['labels']), false);
        $rows = [];
        foreach ($sections as $section => $list) {
            foreach ($list as $r) {
                $rows[] = [$r['id'], $section, $r['data']];
            }
        }
        return [array_intersect_key($h, array_flip(['customer_partner_id', 'customer_name', 'contract_partner_id', 'contract_name', 'title', 'section_order', 'remarks']))
            + ['labels' => $labels ? json_encode($labels, JSON_UNESCAPED_UNICODE) : null], $rows];
    }

    /** 화면에서 고른 사업 구분. 보내지 않았으면(업데이트 전에 열어 둔 화면) null @return string[]|null */
    private static function biz(array $in): ?array
    {
        if (!array_key_exists('biz', $in)) {
            return null;
        }
        $biz = array_values(array_intersect(array_keys(self::BIZ), array_filter((array)$in['biz'], 'is_string')));
        if (!$biz) {
            throw HttpException::validation(['biz' => '사업 구분을 하나 이상 고르세요.']);
        }
        return $biz;
    }

    /** 저장된 사업 구분. 040 전이면 계약 항목으로 알아냄 @return string[] */
    private static function bizOf(array $c): array
    {
        return ($c['biz'] ?? '') !== '' ? explode(',', $c['biz']) : self::bizFrom(self::split($c['section_order']));
    }

    /** @return string[] 계약 항목에 맞는 사업 구분 */
    private static function bizFrom(array $sections): array
    {
        return array_keys(array_filter(self::BIZ, fn($list) => array_intersect($list, $sections)));
    }

    /** 대체할 이전 계약을 고르는 목록의 한 줄 */
    private static function brief(array $c): array
    {
        return ['id' => (int)$c['id'], 'title' => $c['title'], 'biz' => self::bizOf($c), 'start_date' => $c['start_date'], 'end_date' => $c['end_date']];
    }

    /** 업로드 뒤 setup.php(040) 전에 저장하면 서버 오류 대신 안내 */
    private static function needBiz(\PDOException $e): void
    {
        if ($e->getCode() === '42S22') {
            throw new HttpException(409, '프로그램 업데이트(setup.php)를 마친 뒤 저장할 수 있습니다.');
        }
    }

    /** 견적으로 만든 계약에 직접 추가한 줄. $quoted = 항목별 견적 줄 수 @return array<int, array{0:int,1:string,2:array}> quoteRows 와 같은 모양 */
    private static function addedRows(array $in, array $sections, array $quoted): array
    {
        $out = [];
        $defs = self::defs();
        foreach ($sections as $s) {
            $list = is_array($in['added'][$s] ?? null) ? array_values($in['added'][$s]) : [];
            if (count($list) + ($quoted[$s] ?? 0) > Sections::MAX_ROWS) {
                throw HttpException::validation(['items' => "{$defs[$s]['label']}: 한 항목은 " . Sections::MAX_ROWS . '행까지 적을 수 있습니다.']);
            }
            foreach ($list as $i => $row) {
                $data = is_array($row) ? Sections::clean($defs[$s], $row, "{$defs[$s]['label']} 추가한 " . ($i + 1) . '번째 행') : [];
                if ($data) {
                    $out[] = [(int)($row['id'] ?? 0), $s, $data + [self::ADDED => 1]];
                }
            }
        }
        return $out;
    }

    private static function insertItems(int $id, array $rows, array $in, array $chains, int $from = 0): void
    {
        foreach ($rows as $sort => [$rowId, $section, $data]) {
            $subs = self::subs($section, $in['subs'][$rowId] ?? null, $chains[$section]);
            $data = self::center($section, self::grades($section, $data, $in['grades'][$rowId] ?? null));
            Db::insert('contract_items', ['contract_id' => $id, 'section' => $section, 'sort' => $from + $sort, 'data' => json_encode((object)self::printable($section, $data), JSON_UNESCAPED_UNICODE),
                'subs' => $subs ? json_encode($subs, JSON_UNESCAPED_UNICODE) : null]);
        }
    }

    public function update(Request $req): array
    {
        self::requireEdit();
        $id = $req->id();
        $in = $req->input();
        $head = self::head($in);
        Db::transaction(function () use ($id, $in, $head) {
            $c = self::find($id, true);
            if ((int)($in['version'] ?? 0) !== (int)$c['version']) {
                throw new HttpException(409, '다른 직원이 먼저 고친 계약입니다. 새로 열어 확인한 뒤 다시 저장하세요.');
            }
            $biz = self::biz($in) ?? self::bizOf($c);
            $was = implode('·', self::bizOf($c));
            // 직접 등록한 계약의 제목은 사업 구분을 따름. 예전에 적은 제목은 그대로 둠
            $title = $c['title'] === $was ? implode('·', $biz) : $c['title'];
            $free = $c['quote_id'] === null ? self::freeContent(['title' => $title] + $in, $c) : null; // 견적 없는 계약은 고객사 단가까지 고칠 수 있음
            if (!array_key_exists('renewals', $in) && ($c['renewals'] ?? '') !== '') { // 업데이트 전에 열어 둔 화면: 그 화면의 종료일은 연장까지 더한 날
                $head = array_merge($head, $head['end_date'] === $c['end_date'] ? array_intersect_key($c, array_flip(['first_end', 'renewals'])) : ['first_end' => null, 'renewals' => '']);
            }
            $head += ['biz' => implode(',', $biz)] + ($free[0] ?? []);
            $log = Audit::diff($c, $head);
            $before = [];
            foreach (Db::all('SELECT * FROM contract_sections WHERE contract_id = ?', [$id]) as $s) {
                $before[$s['section']] = self::chain($s);
            }
            $chains = self::chains($in, self::split($head['section_order'] ?? $c['section_order']), array_merge([], ...array_column($before, 'tiers')));
            if (isset($chains['parcel'], $before['parcel']['fee_rules']) && !array_key_exists('fee_rules', (array)($in['chains']['parcel'] ?? []))) { // 업데이트 전에 열어 둔 화면
                $chains['parcel'] += self::feeRules($before['parcel']['fee_rules'], count($chains['parcel']['tiers']));
            }
            if (isset($chains['install'], $before['install']['crew_rates']) && !array_key_exists('crew_rates', (array)($in['chains']['install'] ?? []))) {
                $chains['install'] += ['crew_rates' => $before['install']['crew_rates']];
            }
            if (isset($before[self::ETC]) && !array_key_exists(self::ETC, (array)($in['chains'] ?? []))) { // 업데이트 전에 열어 둔 화면
                $chains[self::ETC] = $before[self::ETC];
            }
            if (isset($before[self::ETC]) && !isset($chains[self::ETC])) {
                $log['chains'][self::ETC] = [$before[self::ETC], null];
            }
            foreach ($chains as $section => $ch) {
                if (($before[$section] ?? null) != $ch) {
                    $log['chains'][$section] = [$before[$section] ?? null, $ch];
                }
            }
            try {
                Db::update('contracts', $head + ['version' => (int)$c['version'] + 1, 'updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], $id);
            } catch (\PDOException $e) {
                self::needBiz($e);
                throw $e;
            }
            Db::query('DELETE FROM contract_sections WHERE contract_id = ?', [$id]);
            self::saveChains($id, $chains);
            $items = fn() => Db::all('SELECT id, section, sort, data, subs FROM contract_items WHERE contract_id = ? ORDER BY section, sort, id', [$id]);
            $text = fn($list) => array_map(fn($r) => $r['section'] . ' ' . $r['data'] . ' ' . $r['subs'], $list);
            if ($free) {
                $old = $text($items());
                Db::query('DELETE FROM contract_items WHERE contract_id = ?', [$id]);
                self::insertItems($id, $free[1], $in, $chains);
                if ($removed = array_values(array_diff($old, $text($items())))) {
                    $log['items_before'] = $removed;
                }
            } else {
                $rows = $items();
                if (is_array($in['added'] ?? null)) { // 직접 추가한 줄은 통째로 바꿈. 견적에서 온 줄은 아래에서 하불 단가만
                    $isAdded = fn($r) => isset(self::json($r['data'])[self::ADDED]);
                    $mine = array_filter($rows, $isAdded);
                    $rows = array_filter($rows, fn($r) => !$isAdded($r));
                    $new = self::addedRows($in, self::split($c['section_order']), array_count_values(array_column($rows, 'section')));
                    foreach ($mine as $r) {
                        Db::query('DELETE FROM contract_items WHERE id = ?', [$r['id']]);
                    }
                    self::insertItems($id, $new, $in, $chains, $rows ? max(array_column($rows, 'sort')) + 1 : 0);
                    $now = $text(array_filter($items(), $isAdded));
                    if ($gone = array_values(array_diff($text($mine), $now))) {
                        $log['added_before'] = $gone;
                    }
                    if ($came = array_values(array_diff($now, $text($mine)))) {
                        $log['added'] = $came;
                    }
                }
                foreach ($rows as $r) {
                    $was = self::json($r['data']);
                    $data = self::center($r['section'], self::grades($r['section'], $was, $in['grades'][$r['id']] ?? null));
                    if ($data != $was) {
                        Db::update('contract_items', ['data' => json_encode((object)$data, JSON_UNESCAPED_UNICODE)], (int)$r['id']);
                        $log['grades'][$r['id']] = [array_diff_assoc($was, $data), array_diff_assoc($data, $was)];
                    }
                    $subs = self::subs($r['section'], $in['subs'][$r['id']] ?? null, $chains[$r['section']]);
                    $old = self::json($r['subs']);
                    if ($old != $subs) {
                        Db::update('contract_items', ['subs' => $subs ? json_encode($subs, JSON_UNESCAPED_UNICODE) : null], (int)$r['id']);
                        $log['subs'][$r['id']] = [$old, $subs];
                    }
                }
            }
            Audit::log('contract', 'contract', $id, 'update', $log);
        });
        return ['id' => $id];
    }

    /** 직접 종료 / 다시 진행 */
    public function end(Request $req): array
    {
        QuoteController::internal();
        $id = $req->id();
        $c = self::find($id);
        $to = $req->get('ended') ? 'ended' : 'active';
        Db::update('contracts', ['status' => $to, 'version' => (int)$c['version'] + 1, 'updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], $id);
        Audit::log('contract', 'contract', $id, 'status', ['status' => [$c['status'], $to]]);
        return ['ok' => true];
    }

    /** 종료일이 지난 계약을 정한 년수만큼 연장 (12-24 사용자). 연장이 끝나면 다시 할 수 있고 차수가 올라감 */
    public function renew(Request $req): array
    {
        QuoteController::internal();
        $id = $req->id();
        $years = self::years([$req->get('years')]);
        if (!$years) {
            throw HttpException::validation(['years' => '연장할 년수를 고르세요.']);
        }
        return Db::transaction(function () use ($id, $years) {
            $c = self::find($id, true);
            if (self::state($c) !== 'expired') {
                throw new HttpException(409, '이미 연장했거나 종료한 계약입니다. 새로 열어 확인하세요.');
            }
            $all = array_merge(self::renewal($c)['renewals'], $years);
            $first = $c['first_end'] ?? $c['end_date'];
            $set = ['first_end' => $first, 'renewals' => implode(',', $all), 'end_date' => self::extend($first, $all)];
            Db::update('contracts', $set + ['version' => (int)$c['version'] + 1, 'updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], $id);
            Audit::log('contract', 'contract', $id, 'update', Audit::diff($c, $set));
            return ['ok' => true, 'count' => count($all), 'end_date' => $set['end_date']];
        });
    }

    /** 종료일 다음 날부터 연장 년수를 차례로 더한 마지막 날 */
    private static function extend(string $end, array $years): string
    {
        foreach ($years as $y) {
            $end = date('Y-m-d', strtotime(date('Y-m-d', strtotime("$end +1 day")) . " +$y year -1 day"));
        }
        return $end;
    }

    /** @return int[] 1~5년만, 많아도 20번 */
    private static function years(array $list): array
    {
        return array_slice(array_values(array_filter(array_map(fn($y) => is_scalar($y) ? (int)$y : 0, $list), fn($y) => $y >= 1 && $y <= 5)), 0, 20);
    }

    /** 화면용 연장 정보: 원래 종료일, 연장 년수들, 오늘이 몇 차 연장인지(0 = 아직 연장 전) */
    private static function renewal(array $c): array
    {
        $years = self::years(explode(',', (string)($c['renewals'] ?? '')));
        $no = 0;
        if ($years && $c['first_end']) {
            while ($no < count($years) && date('Y-m-d') > self::extend($c['first_end'], array_slice($years, 0, $no))) {
                $no++;
            }
        }
        return ['first_end' => $c['first_end'] ?? null, 'renewals' => $years, 'renew_no' => $no];
    }

    public function destroy(Request $req): array
    {
        QuoteController::internal();
        $id = $req->id();
        $files = Db::transaction(function () use ($id) {
            $c = self::find($id, true);
            $files = ContractFiles::forget($id);
            DocSend::forget($id);
            // 지운 뒤에도 하불 단가를 확인할 수 있게 이력에 전체를 남김
            $items = array_map(fn($r) => [$r['section'], self::json($r['data']), self::json($r['subs'])], Db::all('SELECT section, data, subs FROM contract_items WHERE contract_id = ? ORDER BY sort', [$id]));
            $chains = array_map(fn($s) => ['section' => $s['section']] + self::chain($s), Db::all('SELECT * FROM contract_sections WHERE contract_id = ?', [$id]));
            Db::query('UPDATE contracts SET prev_contract_id = NULL WHERE prev_contract_id = ?', [$id]);
            Db::query('DELETE FROM contracts WHERE id = ?', [$id]);
            Audit::log('contract', 'contract', $id, 'delete', ['contract_no' => $c['contract_no'], 'quote_id' => $c['quote_id'], 'customer' => $c['customer_name'], 'title' => $c['title'], 'start_date' => $c['start_date'], 'end_date' => $c['end_date'], 'chains' => $chains, 'items' => $items, 'files' => count($files)]);
            return $files;
        });
        ContractFiles::drop($files);
        return ['ok' => true];
    }

    /** 업체 하나의 정산서 발송 여부 {party, send}. 바로 저장함 (2027-01-02 사용자) */
    public function docSend(Request $req): array
    {
        self::requireEdit();
        $in = $req->input();
        return Db::transaction(fn() => ['items' => DocSend::save(self::find($req->id(), true), (string)Input::str($in, 'party', 100), !empty($in['send']))]);
    }

    /** 계약서 첨부 (2027-01-02 사용자) */
    public function files(Request $req): array
    {
        self::requireEdit();
        return ContractFiles::list((int)self::find($req->id())['id']);
    }

    public function addFile(Request $req): array
    {
        self::requireEdit();
        $id = (int)self::find($req->id())['id'];
        ContractFiles::upload($id, $req->files('files') ?: throw HttpException::validation(['files' => '올릴 계약서를 골라 주세요.']), $req->get('thumb'), (bool)$req->get('doc'));
        return ContractFiles::list($id);
    }

    public function fileZip(Request $req): void
    {
        self::requireEdit();
        $c = self::find($req->id());
        $ids = (string)$req->query('ids', '');
        ContractFiles::sendZip((int)$c['id'], $c['customer_name'] . ' 계약서', $ids === '' ? null : array_map('intval', explode(',', $ids)));
    }

    public function file(Request $req): void
    {
        self::requireEdit();
        ContractFiles::send(ContractFiles::one($req->id()));
    }

    public function deleteFile(Request $req): array
    {
        self::requireEdit();
        return ContractFiles::list(ContractFiles::delete($req->id()));
    }

    /** @return array 계약 기본 정보 (고객사·계약사·제목은 견적을 따름) */
    private static function head(array $in): array
    {
        $date = fn($k) => ($v = Input::datetime($in, $k)) ? substr($v, 0, 10) : null;
        $head = ['contract_date' => $date('contract_date'), 'start_date' => $date('start_date'), 'end_date' => $date('end_date'), 'memo' => Input::str($in, 'memo', 1000)];
        Input::required($head, ['start_date' => '적용 시작일']);
        if ($head['end_date'] && $head['end_date'] < $head['start_date']) {
            throw HttpException::validation(['end_date' => '종료일이 시작일보다 빠릅니다.']);
        }
        if (array_key_exists('renewals', $in)) { // 화면의 종료일은 연장 전 원래 종료일
            $years = $head['end_date'] ? self::years((array)$in['renewals']) : [];
            $head['first_end'] = $years ? $head['end_date'] : null;
            $head['renewals'] = implode(',', $years);
            if ($years) {
                $head['end_date'] = self::extend($head['end_date'], $years);
            }
        }
        return $head;
    }

    /** 이전 계약을 새 계약 시작 전날로 끝냄 @return int|null 대체한 계약 */
    private static function replace(int $id, array $own, string $start): ?int
    {
        if (!$id) {
            return null;
        }
        $o = self::find($id, true);
        if ($o['customer_name'] !== $own['customer_name'] || $o['contract_name'] !== $own['contract_name']) {
            throw HttpException::validation(['replace_id' => '같은 고객사·계약사의 계약만 대체할 수 있습니다.']);
        }
        $last = date('Y-m-d', strtotime("$start -1 day"));
        // 시작일이 이전 계약과 같거나 빠르면 겹치는 날이 없으므로 바로 종료 처리
        $set = $last < $o['start_date'] ? ['status' => 'ended'] : ['end_date' => $o['end_date'] ? min($o['end_date'], $last) : $last];
        if (($o['renewals'] ?? '') !== '' && isset($set['end_date']) && $set['end_date'] !== $o['end_date']) {
            $set += ['first_end' => null, 'renewals' => '']; // 새 계약이 이어받아 연장이 도중에 끝남 (이력에는 남음)
        }
        Db::update('contracts', $set + ['version' => (int)$o['version'] + 1, 'updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], $id);
        Audit::log('contract', 'contract', $id, 'update', Audit::diff($o, $set));
        return $id;
    }

    /** 입력한 계약 구조 검사. $was = 이 계약에 이미 저장된 협력사 이름 @return array<string, array{structure:string,tiers:array}> */
    private static function chains(array $in, array $sections, array $was = []): array
    {
        $out = [];
        foreach (is_array($in['chains'][self::ETC] ?? null) ? [...$sections, self::ETC] : $sections as $s) {
            $label = $s === self::ETC ? '기타 정산' : Sections::SECTIONS[$s]['label'];
            $row = is_array($in['chains'][$s] ?? null) ? $in['chains'][$s] : [];
            $structure = (string)($row['structure'] ?? 'seq');
            if (!isset(self::STRUCTURES[$structure])) {
                throw HttpException::validation(['chains' => "$label: 정산구조를 고르세요."]);
            }
            $names = [];
            for ($i = 0; $i < self::TIERS; $i++) {
                $v = $row['tiers'][$i] ?? '';
                $names[] = is_string($v) ? mb_substr(trim($v), 0, 100) : '';
            }
            while ($names && end($names) === '') {
                array_pop($names);
            }
            if (in_array('', $names, true)) {
                throw HttpException::validation(['chains' => "$label: " . (array_search('', $names, true) + 1) . '차 협력사가 비어 있습니다. 앞에서부터 채워 주세요.']);
            }
            foreach ($names as $i => $n) {
                $names[$i] = (string)Names::partner($n, 'chains', $label . ' ' . ($i + 1) . '차 협력사', $was);
            }
            if ($structure !== 'seq' && count($names) < (int)substr($structure, 2)) {
                throw HttpException::validation(['chains' => "$label: " . self::STRUCTURES[$structure] . '이면 ' . substr($structure, 2) . '차 협력사까지 적어야 합니다.']);
            }
            $out[$s] = ['structure' => $structure, 'tiers' => $names] + ($s === 'parcel' ? self::feeRules($row['fee_rules'] ?? null, count($names)) : [])
                + ($s === 'install' ? self::crewRates($row['crew_rates'] ?? null) : []);
        }
        return $out;
    }

    private static function partnerId(string $name): ?int
    {
        return ((int)Db::value("SELECT id FROM partners WHERE COALESCE(NULLIF(short_name, ''), name) = ? ORDER BY status = 'active' DESC, id LIMIT 1", [$name])) ?: null;
    }

    private static function saveChains(int $id, array $chains): void
    {
        foreach ($chains as $section => $ch) {
            $row = ['contract_id' => $id, 'section' => $section, 'structure' => $ch['structure']];
            if (isset($ch['fee_rules'])) {
                $row['fee_rules'] = json_encode($ch['fee_rules']);
            }
            if (isset($ch['crew_rates'])) {
                $row['crew_rates'] = json_encode($ch['crew_rates']);
            }
            foreach ($ch['tiers'] as $i => $name) {
                $n = $i + 1;
                $row["tier{$n}_name"] = $name;
                $row["tier{$n}_id"] = self::partnerId($name);
            }
            try {
                Db::insert('contract_sections', $row);
            } catch (\PDOException $e) {
                if ($e->getCode() === '42S22' && isset($row['tier5_name'])) { // setup.php(182) 전
                    throw HttpException::validation(['chains' => '5차 협력사는 프로그램 업데이트(setup.php)를 마친 뒤 저장할 수 있습니다.']);
                }
                if ($e->getCode() === '42S22' && isset($row['crew_rates'])) { // setup.php(179) 전
                    throw HttpException::validation(['chains' => '설치팀 수수료율은 프로그램 업데이트(setup.php)를 마친 뒤 저장할 수 있습니다.']);
                }
                if ($e->getCode() === '42S22' && isset($row['fee_rules'])) { // 업로드 뒤 setup.php(120) 전
                    throw HttpException::validation(['chains' => '택배비 추가비용의 단가 규칙은 프로그램 업데이트(setup.php)를 마친 뒤 저장할 수 있습니다.']);
                }
                throw $e;
            }
        }
    }

    /**
     * 택배비 추가비용의 단계별 단가 규칙 (12-24 사용자). [계약사, 1차, 2차 …] 차례, 규칙이 없는 단계는 null.
     * base: 'supply' = 기타비용(공급가액), 숫자 = 그 앞 단계의 단가(0 = 계약사). rate = 더하거나 뺄 %. 계산은 화면이 함
     * @return array{fee_rules?:array} 규칙이 하나도 없으면 빈 배열
     */
    private static function feeRules($in, int $tiers): array
    {
        $out = [];
        for ($t = 0; $t <= $tiers; $t++) {
            $r = is_array($in) && is_array($in[$t] ?? null) ? $in[$t] : null;
            if (!$r) {
                $out[] = null;
                continue;
            }
            $where = '택배비 추가비용 단가 규칙의 ' . ($t ? "{$t}차" : '계약사') . ': ';
            $base = $r['base'] ?? null;
            if ($base !== 'supply' && !(is_int($base) && $base >= 0 && $base < $t)) {
                throw HttpException::validation(['chains' => $where . '기준을 다시 골라 주세요.']);
            }
            $rate = is_scalar($r['rate'] ?? null) ? trim((string)$r['rate']) : '';
            if (!preg_match('/^-?\d{1,3}(\.\d{1,3})?$/', $rate) || (float)$rate <= -100) {
                throw HttpException::validation(['chains' => $where . '비율은 -100보다 크고 1000보다 작은 숫자로 적어 주세요.']);
            }
            if (!in_array($r['round'] ?? 1, self::ROUNDS, true)) {
                throw HttpException::validation(['chains' => $where . '끝수 처리를 고르세요.']);
            }
            $out[] = ['base' => $base, 'rate' => (float)$rate + 0.0, 'round' => $r['round'] ?? 1];
        }
        return array_filter($out) ? ['fee_rules' => $out] : [];
    }

    /** 설치팀 수수료율 % (12-31 사용자: 고객사마다, 권역별로). 빈칸은 0%가 아니라 "정하지 않음" @return array{crew_rates?:array<string,?float>} */
    private static function crewRates($in): array
    {
        $out = [];
        foreach (Calc::REGIONS as $k => $label) {
            $v = is_array($in) && is_scalar($in[$k] ?? null) ? trim((string)$in[$k]) : '';
            if ($v !== '' && (!preg_match('/^\d{1,3}(\.\d{1,3})?$/', $v) || (float)$v > 100)) {
                throw HttpException::validation(['chains' => "$label 설치팀 수수료율은 0부터 100까지의 숫자로 적어 주세요."]);
            }
            $out[$k] = $v === '' ? null : (float)$v;
        }
        return array_filter($out, fn($v) => $v !== null) ? ['crew_rates' => $out] : [];
    }

    /** 한 줄의 하불 단가 정리: 있는 칸, 적힌 협력사 단계까지만. {칸: [1차, 2차, …]} (빈 단계는 null) */
    private static function subs(string $section, $in, array $chain): array
    {
        $out = [];
        $types = array_column(Sections::SECTIONS[$section]['cols'], 2, 0);
        $tierKeys = self::TIER_KEYS[$section] ?? [];
        foreach (array_merge(self::PRICE_KEYS[$section], $tierKeys) as $k) {
            $list = is_array($in) && is_array($in[$k] ?? null) ? $in[$k] : [];
            $row = [];
            foreach ($chain['tiers'] as $i => $name) {
                $v = $list[$i] ?? null;
                $v = is_scalar($v) && !is_bool($v) ? trim((string)$v) : '';
                $n = str_replace([',', ' '], '', $v);
                if ($v === '') {
                    $row[] = null;
                } elseif (in_array($k, $tierKeys, true) && !(is_numeric($n) && $n > 0 && $n <= 1000)) {
                    throw HttpException::validation(['subs' => "보관비 $name 반영평수는 0보다 크고 1,000 이하인 숫자로 적어 주세요. ($v)"]);
                } elseif (preg_match('/^\d{1,11}(\.\d+)?$/', $n)) {
                    $row[] = $n + 0;
                } elseif ($types[$k] === 'any') {
                    $row[] = mb_substr($v, 0, 100);
                } else {
                    throw HttpException::validation(['subs' => Sections::SECTIONS[$section]['label'] . " $name 단가에는 0 이상의 숫자만 적을 수 있습니다. ($v)"]);
                }
            }
            if (array_filter($row, fn($v) => $v !== null)) {
                $out[$k] = $row;
            }
        }
        return $out;
    }

    /** @return array<int, array{0:int,1:string,2:array}> 견적 줄 [번호, 항목, 내용(원가 포함)] */
    private static function quoteRows(int $quoteId): array
    {
        $out = [];
        foreach (Db::all('SELECT id, section, data FROM quote_items WHERE quote_id = ? ORDER BY section, sort, id', [$quoteId]) as $r) {
            if (isset(Sections::SECTIONS[$r['section']])) {
                $out[] = [(int)$r['id'], $r['section'], self::json($r['data'])];
            }
        }
        return $out;
    }

    /** 견적 항목 정의 + 계약에만 있는 칸 */
    private static function defs(): array
    {
        $defs = Sections::SECTIONS;
        foreach (self::GRADE_COLS as $s => $cols) {
            $defs[$s]['cols'] = array_merge($cols, $defs[$s]['cols']);
        }
        // 반영평수는 단가 바로 앞에 나란히
        $order = array_flip(['center', 'method', 'basis', 'apply', 'area', 'price', 'note']);
        usort($defs['storage']['cols'], fn($a, $b) => $order[$a[0]] <=> $order[$b[0]]);
        $order = array_flip(['load', 'basis', 'per', 'work', 'price', 'note', 'operator', 'sub']);
        usort($defs['handling']['cols'], fn($a, $b) => $order[$a[0]] <=> $order[$b[0]]);
        usort($defs['extra']['cols'], fn($a, $b) => ($b[0] === 'kind') <=> ($a[0] === 'kind')); // 구분 다음에 정산등급
        return $defs;
    }

    /** 견적에서 온 줄에 세트·배송·등급구분, 정산등급을 덮어씀. 보내지 않으면($in 이 null) 그대로 */
    private static function grades(string $section, array $data, $in): array
    {
        $cols = self::GRADE_COLS[$section] ?? [];
        if (!$cols || !is_array($in)) {
            return $data;
        }
        return Sections::clean(['cols' => $cols], $in, Sections::SECTIONS[$section]['label']) + array_diff_key($data, array_flip(array_column($cols, 0)));
    }

    /** 보관비 줄의 반영평수 확인. 센터는 등록된 이름으로만 저장. 다르게 적히면 정산에서 그 단가를 찾지 못함 */
    private static function center(string $section, array $data): array
    {
        $key = fn($v) => preg_replace('/\s+/u', '', mb_strtolower((string)$v));
        if ($section === 'storage' && isset($data['method'])) { // 비워 두면 월말재고로 계산하되, 정산에서 맞는지 물음. 월말재고를 고르면 묻지 않음 (2027-01-02)
            if (Calc::isDaily($data)) {
                $data['method'] = Calc::DAILY;
            } elseif ($key($data['method']) === Calc::MONTHLY) {
                $data['method'] = Calc::MONTHLY;
            } elseif ($key($data['method']) === '') {
                unset($data['method']);
            } else {
                throw HttpException::validation(['items' => '보관비의 정산방식은 ' . Calc::MONTHLY . '와 ' . Calc::DAILY . ' 가운데 골라 주세요.']);
            }
        }
        if ($section === 'handling' && isset($data['per']) && Calc::perOrder($data)) {
            $data['per'] = Calc::PER_ORDER;
        } elseif ($section === 'handling' && isset($data['per']) && !Calc::perPallet($data)) {
            if (!in_array($key($data['per']), ['', '수량'], true)) {
                throw HttpException::validation(['items' => '입출고비의 청구단위는 수량, ' . Calc::PER_PLT . ', ' . Calc::PER_ORDER . ' 가운데 골라 주세요.']);
            }
            unset($data['per']);
        }
        if ($section === 'storage' && isset($data['area']) && ($data['area'] <= 0 || $data['area'] > 1000)) {
            throw HttpException::validation(['items' => '보관비의 반영평수는 0보다 크고 1,000 이하인 숫자로 적어 주세요.']);
        }
        if ($section !== 'storage' || $key($data['center'] ?? '') === '') {
            return $data;
        }
        foreach (CenterController::labels(true) as $name) {
            if ($key($name) === $key($data['center'])) {
                return ['center' => $name] + $data;
            }
        }
        throw HttpException::validation(['items' => "보관비의 센터 \"{$data['center']}\" 은(는) 센터 등록에 없는 이름입니다. 목록에서 다시 골라 주세요."]);
    }

    /** 이 항목의 규칙 이름 => [이름, 적용되는 단가 칸들, 구분 글자]. 따로 나누지 않은 항목은 단가 칸마다 하나 @return array<string,array> */
    private static function ruleKinds(string $section): array
    {
        $labels = array_column(Sections::SECTIONS[$section]['cols'] ?? [], 1, 0);
        $keys = self::PRICE_KEYS[$section] ?? [];
        return self::RULE_KINDS[$section] ?? array_combine($keys, array_map(fn($k) => [$labels[$k], [$k], ''], $keys));
    }

    /** 하불 단가 계산 규칙 {항목: {단가 칸(실비는 구분, ruleKinds): [{target, base, base_col, rate, round}]}}. 계산은 화면이 하고 서버는 저장된 단가만 믿음 */
    private static function rules(): array
    {
        try {
            $rows = Db::all('SELECT * FROM contract_rules ORDER BY section, sort, id');
        } catch (\PDOException $e) {
            if ($e->getCode() === '42S02') { // 업로드 뒤 setup.php(037) 전에도 계약 화면이 열리게
                return [];
            }
            throw $e;
        }
        $out = [];
        foreach ($rows as $r) {
            $rule = ['target' => $r['target'], 'base' => $r['base'], 'base_col' => $r['base_col'] ?? '', 'rate' => (float)$r['rate'], 'round' => (int)$r['round']];
            foreach (isset($r['col']) ? [$r['col']] : self::PRICE_KEYS[$r['section']] ?? [] as $col) { // 038 전에는 모든 지역에 같은 규칙
                $out[$r['section']][$col][] = $rule;
            }
        }
        return $out;
    }

    /** 한 항목의 규칙을 통째로 바꿈 {section, rules: {단가 칸: [...]}}. 이미 저장한 계약의 단가는 바뀌지 않음 */
    public function saveRules(Request $req): array
    {
        self::requireEdit();
        $in = $req->input();
        $section = (string)($in['section'] ?? '');
        $kinds = self::ruleKinds($section);
        $keys = array_keys($kinds);
        if (!$keys || !is_array($in['rules'] ?? null) || array_diff($keys, array_keys($in['rules'])) || array_diff(array_keys($in['rules']), $keys)) {
            throw HttpException::validation(['rules' => '규칙을 다시 확인해 주세요. 화면을 새로 고친 뒤 다시 저장하세요.']);
        }
        $labels = array_column(Sections::SECTIONS[$section]['cols'], 1, 0);
        $was = array_merge([], ...array_map('array_values', Db::all('SELECT target, base FROM contract_rules WHERE section = ?', [$section])));
        $rows = [];
        foreach ($keys as $col) {
            array_push($rows, ...self::cleanRules($section, $col, $kinds[$col][0], $in['rules'][$col], $was));
        }
        // 다른 지역을 기준으로 한 규칙이 돌고 돌아 자기 지역으로 오면 계산할 수 없음
        $from = [];
        foreach ($rows as $r) {
            foreach (isset($r['base_col']) ? array_diff($kinds[$r['col']][1], [$r['base_col']]) : [] as $col) {
                $from[$col][$r['base_col']] = true;
            }
        }
        foreach (self::PRICE_KEYS[$section] as $col) {
            $seen = [];
            $todo = array_keys($from[$col] ?? []);
            while ($todo) {
                $x = array_pop($todo);
                if ($x === $col) {
                    throw HttpException::validation(['rules' => "{$labels[$col]} 규칙이 다른 칸을 거쳐 다시 {$labels[$col]} 단가를 기준으로 삼습니다. 한쪽의 기준을 바꿔 주세요."]);
                }
                if (!isset($seen[$x])) {
                    $seen[$x] = true;
                    array_push($todo, ...array_keys($from[$x] ?? []));
                }
            }
        }
        try {
            Db::transaction(function () use ($section, $rows) {
                $before = self::rules()[$section] ?? [];
                Db::query('DELETE FROM contract_rules WHERE section = ?', [$section]);
                foreach ($rows as $r) {
                    Db::insert('contract_rules', $r);
                }
                Audit::log('contract', 'contract_rules', 0, 'update', ['section' => $section, 'before' => $before, 'after' => self::rules()[$section] ?? []]);
            });
        } catch (\PDOException $e) {
            if ($e->getCode() === '42S22') { // 업로드 뒤 setup.php(039) 전: 다른 지역 기준 칸이 아직 없음. 기존 규칙은 그대로
                throw HttpException::validation(['rules' => '다른 지역을 기준으로 하는 규칙은 프로그램 업데이트(setup.php)를 마친 뒤 저장할 수 있습니다.']);
            }
            throw $e;
        }
        return ['rules' => (object)self::rules()];
    }

    /** 한 지역(단가 칸)의 규칙 검사 @return array<int, array<string, mixed>> 저장할 줄 */
    private static function cleanRules(string $section, string $col, string $label, $list, array $was): array
    {
        if (!is_array($list) || count($list) > 100) {
            throw HttpException::validation(['rules' => "$label: 규칙은 100개까지 적을 수 있습니다."]);
        }
        $rows = $seen = [];
        foreach (array_values($list) as $i => $r) {
            $r = is_array($r) ? $r : [];
            $target = (string)Input::str($r, 'target', 100);
            $base = (string)Input::str($r, 'base', 100);
            $baseCol = in_array($r['base_col'] ?? '', self::PRICE_KEYS[$section], true) && $r['base_col'] !== self::ruleKinds($section)[$col][1][0] ? $r['base_col'] : '';
            $rate = is_scalar($r['rate'] ?? null) ? trim((string)$r['rate']) : '';
            $where = "$label " . ($i + 1) . '번째 규칙: ';
            if ($target === '' || $base === '') {
                throw HttpException::validation(['rules' => $where . '받는 협력사와 기준 업체를 모두 적어 주세요.']);
            }
            $target = (string)Names::partner($target, 'rules', $where . '받는 협력사', $was);
            $base = (string)Names::partner($base, 'rules', $where . '기준 업체', $was);
            if (!$baseCol && mb_strtolower($target) === mb_strtolower($base)) {
                throw HttpException::validation(['rules' => $where . '받는 협력사와 기준 업체가 같습니다.']);
            }
            if (!preg_match('/^\d{1,4}(\.\d{1,3})?$/', $rate) || (float)$rate <= 0 || (float)$rate > 1000) {
                throw HttpException::validation(['rules' => $where . '비율은 0보다 크고 1000 이하인 숫자로 적어 주세요.']);
            }
            if (!in_array((int)($r['round'] ?? 1), self::ROUNDS, true)) {
                throw HttpException::validation(['rules' => $where . '끝수 처리를 고르세요.']);
            }
            $key = mb_strtolower("$target|$base");
            if (isset($seen[$key])) {
                throw HttpException::validation(['rules' => $where . '같은 규칙이 두 번 있습니다.']);
            }
            $seen[$key] = true;
            $rows[] = ['section' => $section, 'col' => $col, 'sort' => $i, 'target' => $target, 'base' => $base, 'rate' => $rate, 'round' => (int)($r['round'] ?? 1)]
                + ($baseCol ? ['base_col' => $baseCol] : []); // 039 전에도 같은 지역 규칙은 저장됨
        }
        return $rows;
    }

    /** 견적의 품목명·규격(택배비는 세변합)으로 처음 채우는 정산등급과 구분 */
    private static function firstGrade(array $data): array
    {
        $d = Calc::specSplit(array_map(fn($k) => (string)($data[$k] ?? ''), ['item' => 'item', 'spec' => isset($data['size']) ? 'size' : 'spec']));
        return array_filter(['settle' => trim($d['item'] . ' ' . ($d['spec'] ?? ''))] + array_intersect_key($d, Calc::SPLITS), 'strlen');
    }

    /** 이미 적은 세트구분·배송구분·등급구분·정산등급 (입력 칸 추천 목록) @return array<string, string[]> */
    private static function gradeWords(): array
    {
        $out = ['set' => ['세트' => 1], 'ship' => ['설치' => 1, '단순배송' => 1], 'grade' => [], 'settle' => []];
        foreach (Db::all("SELECT data FROM contract_items WHERE section IN ('install', 'parcel', 'extra') ORDER BY id DESC LIMIT 3000") as $r) {
            $data = self::json($r['data']);
            foreach ($out as $k => $_) {
                if (($data[$k] ?? '') !== '') {
                    $out[$k][$data[$k]] = 1;
                }
            }
        }
        return array_map(fn($v) => array_map('strval', array_keys($v)), $out);
    }

    /** 견적서에 나가는 칸만 (원가 칸은 계약에 옮기지 않음) */
    private static function printable(string $section, array $data): array
    {
        return array_diff_key($data, array_flip(Sections::costKeys(Sections::SECTIONS[$section])));
    }

    /** 같은 줄인지 보는 값: 금액·비고를 뺀 칸 (품목·규격, 하차지·톤수 …) */
    private static function rowKey(string $section, array $data): string
    {
        $skip = array_flip(array_merge(self::PRICE_KEYS[$section], ['total', 'note', self::ADDED], array_column(self::GRADE_COLS[$section] ?? [], 0)));
        return json_encode(array_map('strval', array_merge(array_fill_keys(array_diff(array_column(Sections::SECTIONS[$section]['cols'], 0), array_keys($skip)), ''),
            array_diff_key(self::printable($section, $data), $skip))), JSON_UNESCAPED_UNICODE);
    }

    private static function wonQuote(int $id, bool $lock = false): array
    {
        $q = Db::one('SELECT * FROM quotes WHERE id = ?' . ($lock ? ' FOR UPDATE' : ''), [$id]);
        if (!$q) {
            throw new HttpException(404, '견적을 찾을 수 없습니다.');
        }
        if ($q['status'] !== 'won') {
            throw new HttpException(409, '확정된 견적만 계약으로 등록할 수 있습니다.');
        }
        if (Db::value('SELECT id FROM contracts WHERE quote_id = ?', [$id])) {
            throw new HttpException(409, '이미 계약으로 등록한 견적입니다. 계약 조회에서 확인하세요.');
        }
        return $q;
    }

    private static function common(): array
    {
        return [
            'defs' => Sections::describe(self::defs(), false),
            'grade_keys' => array_map(fn($cols) => array_column($cols, 0), self::GRADE_COLS),
            'rules' => self::canEdit() ? (object)self::rules() : (object)[],
            'grade_words' => self::canEdit() ? self::gradeWords() : (object)[],
            'centers' => self::canEdit() ? CenterController::options() : [],
            'center_names' => CenterController::labels(true),
            'price_keys' => self::PRICE_KEYS,
            'tier_keys' => self::TIER_KEYS,
            'rule_kinds' => array_map(fn($kinds) => array_map(fn($k, $x) => ['key' => $k, 'label' => $x[0], 'cols' => $x[1], 'words' => $x[2]], array_keys($kinds), $kinds), self::RULE_KINDS),
            'structures' => self::STRUCTURES,
            'customers' => self::canEdit() ? array_column(Db::all("SELECT DISTINCT COALESCE(NULLIF(short_name, ''), name) AS name FROM partners WHERE status = 'active' AND is_customer = 1 ORDER BY 1"), 'name') : [],
            'all_partners' => self::canEdit() ? array_column(Db::all("SELECT DISTINCT COALESCE(NULLIF(short_name, ''), name) AS name FROM partners WHERE status = 'active' ORDER BY 1"), 'name') : [],
            'biz_types' => self::BIZ,
            'crew_names' => Auth::can('contract.cost') ? \App\Modules\Crew\Fees::names() : [], // 계약 구조에서 설치팀으로 볼 이름
            'partners' => self::canEdit() ? array_column(Db::all("SELECT DISTINCT COALESCE(NULLIF(short_name, ''), name) AS name FROM partners WHERE status = 'active' AND " . \App\Modules\Transport\PartnerController::WORKS . " ORDER BY 1"), 'name') : [],
        ];
    }

    /** 하불 단가를 못 보는 직원에게 내려주지 않는 계약 구조의 칸 */
    private const COST_ONLY = ['fee_rules' => 1, 'crew_rates' => 1];

    /** contract_sections 한 줄의 협력사 이름, 1차부터 @return string[] */
    public static function tierNames(array $s): array
    {
        return array_values(array_filter(array_map(fn($n) => $s["tier{$n}_name"] ?? null, range(1, self::TIERS)), fn($x) => $x !== null));
    }

    /** @return array{structure:string,tiers:string[],fee_rules?:array,crew_rates?:array} */
    private static function chain(array $s): array
    {
        return ['structure' => $s['structure'] ?? 'seq', 'tiers' => self::tierNames($s)]
            + (self::json($s['fee_rules'] ?? null) ? ['fee_rules' => self::json($s['fee_rules'])] : [])
            + (self::json($s['crew_rates'] ?? null) ? ['crew_rates' => self::json($s['crew_rates'])] : []); // 택배비 추가비용 단가 규칙. 하불 단가를 못 보는 직원에게는 내려주지 않음
    }

    /** active 진행중 / extended 자동연장 중 / planned 시작 전 / expired 종료일이 지났지만 아직 종료하지 않음 / ended 종료.
     *  종료는 사람이 누르거나 새 계약으로 바뀌었을 때만 (12-22 사용자). $c 에 replaced 가 있어야 함 */
    private static function state(array $c): string
    {
        $today = date('Y-m-d');
        $past = $c['end_date'] && $c['end_date'] < $today;
        if ($c['status'] === 'ended' || ($past && $c['replaced'])) {
            return 'ended';
        }
        if ($past) {
            return 'expired';
        }
        if (!empty($c['first_end']) && $c['first_end'] < $today) {
            return 'extended';
        }
        return $c['start_date'] > $today ? 'planned' : 'active';
    }

    /** 운송비 2~4차 단가를 수송 단가에서 가져오기 (12-24 사용자). 저장은 화면에서 [저장]을 눌러야 됨 */
    public function haulPrices(Request $req): array
    {
        self::requireEdit();
        Auth::require('transport.amount.purchase');
        $in = $req->input();
        $rows = array_filter(is_array($in['rows'] ?? null) ? array_slice($in['rows'], 0, 300) : [], 'is_array');
        return ['rows' => RateSetController::haulPrices((string)Input::str($in, 'customer_name', 100), array_values($rows))];
    }

    /**
     * 택배비 단가를 견적 기준의 "택배 원가"에서 가져오기 (12-24 사용자). 저장은 화면에서 [저장]을 눌러야 됨
     * 견적 기준의 크기는 "이 크기까지", 계약에 넣는 금액은 공급가액(price), 집화수수료를 뺀 택배원가(cost)는 보여 주기만 (12-24 사용자). 정산등급은 정산 검증이 저절로 찾게 롯데는 운임타입, 다른 택배사는 "택배사 운임타입"(타입이 비었으면 크기)
     * @return array{rows: list<array{courier:string,size:int|float,price:int,cost:int,settle:string}>} 택배사별 크기 순
     */
    public function parcelPrices(Request $req): array
    {
        self::requireEdit();
        Auth::require('quote.cost');
        $out = [];
        foreach (PresetController::all(true)['parcel'] ?? [] as $p) {
            $courier = trim((string)($p['courier'] ?? ''));
            $size = $p['size'] ?? 0;
            if ($courier === '' || $size <= 0 || ($p['total'] ?? 0) <= 0) {
                continue;
            }
            $type = trim((string)($p['type'] ?? ''));
            $name = Calc::typeUpTo($courier, $size) !== null ? $type : "$courier " . ($type !== '' ? $type : $size); // 롯데가 아니면 택배사 이름을 붙여 롯데의 A·B와 섞이지 않게
            $out[] = ['courier' => $courier, 'size' => $size, 'price' => $p['supply'], 'cost' => $p['cost'], 'settle' => $name];
        }
        usort($out, fn($a, $b) => [$a['courier'], $a['size']] <=> [$b['courier'], $b['size']]);
        return ['rows' => $out];
    }

    private static function canEdit(): bool
    {
        return Auth::can('contract.edit') && Auth::can('contract.cost');
    }

    private static function requireEdit(): void
    {
        QuoteController::internal();
        Auth::require('contract.edit');
        Auth::require('contract.cost');
    }

    private static function split(?string $s): array
    {
        return array_values(array_filter(explode(',', (string)$s), fn($x) => isset(Sections::SECTIONS[$x])));
    }

    private static function json(?string $s): array
    {
        return json_decode((string)$s, true) ?: [];
    }

    private static function find(int $id, bool $lock = false): array
    {
        $c = Db::one('SELECT c.*, ' . self::REPLACED . ' AS replaced FROM contracts c WHERE c.id = ?' . ($lock ? ' FOR UPDATE' : ''), [$id]);
        if (!$c) {
            throw new HttpException(404, '계약을 찾을 수 없습니다.');
        }
        return $c;
    }
}

<?php
declare(strict_types=1);

namespace App\Modules\Quote;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Contract\ContractController;
use App\Modules\Outsource\Calc as OutsourceCalc;

/**
 * 현재 운영 단가 (12-29 사용자: 협력사 견적을 기존 운영안과 비교).
 * 직접 적거나, ERP에 있는 단가(견적 기준의 택배 원가·계약의 하불 단가·도급 단가테이블)를 골라 그 값을 따라가게 함.
 * 따라가는 단가는 원래 화면의 권한이 없으면 협력사 이름과 금액을 보내지 않음 (계약 contract.cost, 도급 payroll.manage)
 */
class CurrentController
{
    private const PERMS = ['parcel' => 'quote.cost', 'contract' => 'contract.cost', 'outsource' => 'payroll.manage'];
    private const NAMES = ['parcel' => '견적 기준', 'contract' => '계약', 'outsource' => '도급 관리'];

    /** 고를 수 있는 ERP 단가 (볼 수 있는 것만) */
    public function sources(Request $req): array
    {
        self::allow(true);
        return ['items' => array_values(self::candidates())];
    }

    /** 비교 화면에 함께 보내는 목록 */
    public static function all(): array
    {
        $rows = Db::all('SELECT * FROM vendor_currents ORDER BY category, item, spec, place, id');
        $src = array_filter(array_column($rows, 'source')) ? self::candidates() : [];
        return array_map(function ($r) use ($src) {
            $out = ['id' => (int)$r['id'], 'qty' => $r['qty'] === null ? null : $r['qty'] + 0] + array_intersect_key($r, array_flip(['category', 'item', 'spec', 'price_kind', 'unit', 'place', 'note']));
            $kind = self::kind($r['source']);
            if ($kind && !Auth::can(self::PERMS[$kind])) {
                return $out + ['hidden' => true, 'source_name' => self::NAMES[$kind]];
            }
            $now = $src[$r['source']] ?? null;
            return $out + ['vendor' => $now['vendor'] ?? $r['vendor_name'], 'price' => $now['price'] ?? $r['price'] + 0, 'source' => $r['source'],
                'source_name' => $kind ? self::NAMES[$kind] : null, 'source_label' => $now['label'] ?? null, 'lost' => $kind !== null && !$now];
        }, $rows);
    }

    public function store(Request $req): array
    {
        self::allow(true);
        $data = self::validate($req->input(), null);
        $id = Db::insert('vendor_currents', $data + ['created_by' => Auth::id()]);
        Audit::log('quote', 'vendor_current', $id, 'create', $data);
        return ['id' => $id];
    }

    public function update(Request $req): array
    {
        self::allow(true);
        $old = self::find($req->id());
        $data = self::validate($req->input(), $old);
        Db::update('vendor_currents', $data + ['updated_by' => Auth::id(), 'updated_at' => date('Y-m-d H:i:s')], (int)$old['id']);
        Audit::log('quote', 'vendor_current', (int)$old['id'], 'update', Audit::diff($old, $data));
        return ['id' => (int)$old['id']];
    }

    public function destroy(Request $req): array
    {
        self::allow(true);
        $old = self::find($req->id());
        Db::query('DELETE FROM vendor_currents WHERE id = ?', [$old['id']]);
        Audit::log('quote', 'vendor_current', (int)$old['id'], 'delete', $old);
        return ['ok' => true];
    }

    private static function validate(array $in, ?array $old): array
    {
        $in = array_filter($in, 'is_scalar');
        $d = ['category' => Input::str($in, 'category', 30), 'item' => Input::str($in, 'item', 100), 'spec' => Input::str($in, 'spec', 100), 'price_kind' => Input::str($in, 'price_kind', 50), 'unit' => Input::str($in, 'unit', 30),
            'place' => Input::str($in, 'place', 100), 'vendor_name' => Input::str($in, 'vendor_name', 100), 'note' => Input::str($in, 'note', 300), 'source' => Input::str($in, 'source', 50)];
        foreach (['price' => '단가', 'qty' => '월 사용량'] as $k => $label) {
            $n = str_replace([',', ' ', '원'], '', (string)($in[$k] ?? ''));
            if ($n !== '' && !preg_match($k === 'qty' ? '/^\d{1,9}(\.\d{1,2})?$/' : '/^\d{1,11}(\.\d{1,2})?$/', $n)) {
                throw HttpException::validation([$k => "{$label}에는 0 이상의 숫자만 적을 수 있습니다."]);
            }
            $d[$k] = $n === '' ? null : $n + 0;
        }
        if ($d['source']) {
            $now = self::candidates()[$d['source']] ?? null;
            if ($now) {
                $d['vendor_name'] = mb_substr($now['vendor'], 0, 100);
                $d['price'] = $now['price'];
            } elseif ($old && $old['source'] === $d['source']) {
                $d['vendor_name'] = $old['vendor_name']; // 원래 단가가 없어진 것: 마지막 값 유지
                $d['price'] = $old['price'] + 0;
            } else {
                throw HttpException::validation(['source' => '고른 ERP 단가를 찾을 수 없습니다. 다시 골라 주세요.']);
            }
        }
        Input::required($d, ['category' => '분류', 'item' => '품목', 'vendor_name' => '현재 협력사', 'price' => '현재 단가']);
        if (!$d['source']) { // ERP 단가에서 고른 것은 그 단가의 업체 이름 그대로
            $d['vendor_name'] = \App\Modules\Core\Names::partner($d['vendor_name'], 'vendor_name', '현재 협력사', $old['vendor_name'] ?? null);
        }
        $key = fn(array $x) => implode('|', array_map(fn($k) => mb_strtolower((string)preg_replace('/\s+/u', '', (string)$x[$k])), ['category', 'item', 'spec', 'price_kind', 'unit', 'place']));
        foreach (Db::all('SELECT id, category, item, spec, price_kind, unit, place FROM vendor_currents') as $r) {
            if ((int)$r['id'] !== (int)($old['id'] ?? 0) && $key($r) === $key($d)) {
                throw HttpException::validation(['place' => '같은 품목의 현재 단가가 이미 있습니다. 센터나 고객사마다 다르면 적용처를 다르게 적어 주세요.']);
            }
        }
        return $d;
    }

    /** 번호 대신 내용으로 표시를 만듦: 계약을 다시 저장하거나 새 계약으로 바뀌어도 같은 줄을 따라가게. @return array<string, array> */
    private static function candidates(): array
    {
        $out = [];
        $add = function (string $kind, array $id, array $x) use (&$out) {
            $key = $base = $kind . ':' . substr(md5(json_encode($id, JSON_UNESCAPED_UNICODE)), 0, 24);
            for ($n = 2; isset($out[$key]); $n++) {
                $key = "$base#$n";
            }
            $out[$key] = ['key' => $key, 'kind' => $kind, 'from' => self::NAMES[$kind]] + $x;
        };
        foreach (PresetController::all(true)['parcel'] ?? [] as $p) {
            if (isset($p['supply'])) {
                $size = isset($p['size']) ? $p['size'] . 'cm' : '';
                $add('parcel', [$p['courier'], $size], ['vendor' => $p['courier'], 'price' => $p['supply'], 'label' => trim("택배 원가 $size " . ($p['type'] ?? '')), 'unit' => '건']);
            }
        }
        if (Auth::can(self::PERMS['contract'])) {
            self::contracts($add);
        }
        if (Auth::can(self::PERMS['outsource'])) {
            $ym = date('Y-m');
            $seen = [];
            foreach (Db::all('SELECT f.id, f.name, r.data FROM outsource_rates r JOIN outsource_firms f ON f.id = r.firm_id WHERE f.active = 1 AND r.from_ym <= ? ORDER BY r.from_ym DESC', [$ym]) as $r) {
                if (isset($seen[$r['id']])) {
                    continue;
                }
                $seen[$r['id']] = true;
                $c = (json_decode((string)$r['data'], true)['common'] ?? []) + OutsourceCalc::DEFAULTS;
                foreach (OutsourceCalc::ROLES as $role => $label) {
                    $one = OutsourceCalc::person($c, ['allow' => $role === 'lead' ? $c['lead'] : 0], $ym, array_fill_keys(OutsourceCalc::QTY, 0));
                    $add('outsource', [(int)$r['id'], $role], ['vendor' => $r['name'], 'price' => (int)round($one['total']), 'label' => "$label 1인 한 달 (공통 단가, 만근, 보험·관리비 포함)", 'unit' => '인/월']);
                }
            }
        }
        return $out;
    }

    private static function contracts(callable $add): void
    {
        $today = date('Y-m-d');
        // 시작했고 종료하지 않은 계약. 새 계약으로 바뀐 것은 종료일까지
        $rows = Db::all("SELECT c.customer_name, c.contract_name, c.title, i.section, i.data, i.subs, s.tier1_name, s.tier2_name, s.tier3_name, s.tier4_name, s.tier5_name
            FROM contracts c JOIN contract_items i ON i.contract_id = c.id JOIN contract_sections s ON s.contract_id = c.id AND s.section = i.section
            WHERE c.status = 'active' AND c.start_date <= ? AND i.subs IS NOT NULL
              AND NOT (c.end_date IS NOT NULL AND c.end_date < ? AND EXISTS (SELECT 1 FROM contracts n WHERE n.prev_contract_id = c.id))
            ORDER BY c.customer_name, c.start_date DESC, c.id DESC, i.section, i.sort, i.id", [$today, $today]);
        foreach ($rows as $r) {
            $def = Sections::SECTIONS[$r['section']] ?? null;
            if (!$def || $r['section'] === 'delivery') { // 청구율은 단가가 아님
                continue;
            }
            $data = json_decode((string)$r['data'], true) ?: [];
            $subs = json_decode((string)$r['subs'], true) ?: [];
            $words = array_filter(array_intersect_key($data, array_flip(['center', 'from', 'dest', 'ton', 'item', 'kind', 'spec', 'set', 'ship', 'grade', 'settle', 'load', 'basis', 'apply', 'type', 'part', 'floor'])), fn($v) => $v !== '' && $v !== null);
            if (isset($data['size'])) {
                $words[] = $data['size'] . 'cm';
            }
            $what = implode(' ', $words);
            $labels = array_column($def['cols'], 1, 0);
            foreach (ContractController::PRICE_KEYS[$r['section']] ?? [] as $col) {
                foreach (is_array($subs[$col] ?? null) ? array_values($subs[$col]) : [] as $t => $price) {
                    $vendor = $r['tier' . ($t + 1) . '_name'] ?? null;
                    if ($vendor && (is_int($price) || is_float($price))) {
                        $add('contract', [$r['customer_name'], $r['contract_name'], $r['title'], $r['section'], $what, $col, $t], ['vendor' => $vendor, 'price' => $price,
                            'label' => "{$r['customer_name']} · {$def['label']} · " . trim("$what {$labels[$col]}") . ' · ' . ($t + 1) . '차', 'unit' => null]);
                    }
                }
            }
        }
    }

    private static function kind(?string $source): ?string
    {
        $k = explode(':', (string)$source)[0];
        return isset(self::PERMS[$k]) ? $k : null;
    }

    private static function allow(bool $edit): void
    {
        QuoteController::internal();
        Auth::require('quote.cost');
        if ($edit) {
            Auth::require('quote.edit');
        }
    }

    /** 고치거나 지우려면 그 단가를 볼 수 있어야 함 */
    private static function find(int $id): array
    {
        $r = Db::one('SELECT * FROM vendor_currents WHERE id = ?', [$id]) ?: throw new HttpException(404, '현재 단가를 찾을 수 없습니다.');
        if ($k = self::kind($r['source'])) {
            Auth::require(self::PERMS[$k]);
        }
        return $r;
    }
}

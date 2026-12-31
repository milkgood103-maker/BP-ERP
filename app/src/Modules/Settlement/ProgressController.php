<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Db;
use App\Core\Request;
use App\Modules\Profit\ProfitController;

/**
 * 월 정산 진행판 (12-29): 한 달 정산이 고객사마다 어디까지 왔는지와 고객사별 매출·매입·손익.
 *  - 자료 → 확인 → 확정은 정산 검증, 메일은 정산서 출력에서 저절로 읽음. 여기서 적는 것은 없음
 *  - 계산서·입금·지급은 경리나라에서 관리하므로 적는 칸을 뺌 (12-31 사용자). 전에 적은 settlement_marks 는 지우지 않고 남겨 둠
 *  - 매출·매입은 손익 관리와 같은 계산 (ProfitController::trade)
 */
class ProgressController
{
    public function index(Request $req): array
    {
        SettlementController::guard(); // contract.cost 까지 확인
        $docs = (new DocumentController())->index($req);
        $ym = $docs['ym'];
        $out = [];
        $at = function (string $c) use (&$out): void {
            $out[$c] ??= ['customer' => $c, 'sections' => [], 'docs' => []];
        };
        foreach (SettlementController::plan($ym) as $p) {
            $at($p['customer']);
            $out[$p['customer']]['sections'] += array_fill_keys($p['sections'], 'none');
        }
        // 확인 중인 줄이 하나라도 있으면 아직 확정 전
        foreach (Db::all("SELECT r.customer_name, r.section, SUM(s.status = 'confirmed') AS done, SUM(s.status <> 'confirmed') AS open
            FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id WHERE s.ym = ? GROUP BY r.customer_name, r.section", [$ym]) as $r) {
            $at($r['customer_name']);
            $out[$r['customer_name']]['sections'][$r['section']] = (int)$r['open'] ? 'draft' : 'done';
        }
        foreach ($docs['items'] as $d) {
            $at($d['customer']);
            foreach ($d['groups'] as $section => $won) { // 정산 없이 정산서에 직접 적은 항목도 확정으로 봄
                if ($won && isset(SettlementController::SECTIONS[$section]) && ($out[$d['customer']]['sections'][$section] ?? 'none') === 'none') {
                    $out[$d['customer']]['sections'][$section] = 'done';
                }
            }
            $out[$d['customer']]['docs'][] = ['party' => $d['party'], 'role' => $d['role'], 'levels' => $d['levels'], 'supply' => $d['supply'], 'total' => $d['total'], 'unknown' => $d['unknown'], 'mailed_at' => $d['mailed_at'], 'mail_changed' => $d['mail_changed']];
        }
        // 배차의 매출·매입도 들어가므로 두 금액을 모두 볼 수 있는 직원에게만
        $can = count(CarrierBillController::sides()) === 2;
        [$sums, $gaps] = $can ? ProfitController::trade($ym) : [[], []];
        foreach (array_keys($out) as $name) { // 이름 표기가 조금 달라도 같은 고객사에 한 번만
            $key = Calc::plain((string)$name);
            $out[$name]['money'] = $sums[$key] ?? null;
            unset($sums[$key]);
        }
        foreach ($sums as $m) { // 계약·정산 없이 배차만 있는 고객사
            $at($m['customer']);
            $out[$m['customer']]['money'] = $m;
        }
        ksort($out);
        $order = array_keys(SettlementController::SECTIONS);
        foreach ($out as &$c) {
            uksort($c['sections'], fn($a, $b) => array_search($a, $order, true) <=> array_search($b, $order, true));
            $c['sections'] = (object)$c['sections'];
        }
        unset($c);
        return ['ym' => $ym, 'months' => $docs['months'], 'items' => array_values($out), 'names' => ProfitController::KINDS, 'gaps' => $gaps, 'can_money' => $can];
    }
}

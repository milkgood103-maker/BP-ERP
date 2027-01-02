<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

/**
 * 정산월·고객사·항목마다 "정산없음" (2027-01-02 사용자). 계약에는 있지만 이 달에는 정산할 것이 없는 항목.
 * 남은 일로 세지 않고, 되돌릴 수 있음. 그 항목의 정산을 만들면 저절로 풀림. 마감한 달은 바꿀 수 없음
 */
final class NoneMark
{
    /** @return array<string,array<string,array>> 고객사 이름 키 → 항목 → 줄 */
    public static function of(string $ym): array
    {
        $out = [];
        try {
            foreach (Db::all('SELECT n.*, u.name AS by_name FROM settlement_nones n LEFT JOIN users u ON u.id = n.created_by WHERE n.ym = ?', [$ym]) as $r) {
                $out[Calc::plain($r['customer_name'])][$r['section']] = $r;
            }
        } catch (\PDOException $e) {
            if ($e->getCode() !== '42S02') { // setup.php(202) 전에는 정한 것이 없음
                throw $e;
            }
        }
        return $out;
    }

    /** 정산 만들기 화면에서 쓰는 그 달의 정산없음 ?ym */
    public function index(Request $req): array
    {
        SettlementController::guard();
        return ['items' => self::listed(SettlementController::ym($req->query('ym')))];
    }

    /** @return array<array{customer:string,section:string,by:?string,at:string}> */
    public static function listed(string $ym): array
    {
        return array_merge([], ...array_map(fn($l) => array_values(array_map(fn($n) => ['customer' => $n['customer_name'], 'section' => $n['section'], 'by' => $n['by_name'], 'at' => $n['created_at']], $l)), array_values(self::of($ym))));
    }

    /** {ym, customer, section, none: true|false, force?} */
    public function save(Request $req): array
    {
        SettlementController::guard();
        $in = $req->input();
        $ym = SettlementController::ym($in['ym'] ?? '');
        $customer = (string)Input::str($in, 'customer', 100);
        $section = (string)($in['section'] ?? '');
        $label = SettlementController::SECTIONS[$section] ?? throw HttpException::validation(['section' => '정산 카테고리를 확인해 주세요.']);
        Db::transaction(function () use ($in, $ym, $customer, $section, $label) {
            Closing::assertOpen($ym, $customer);
            $was = self::of($ym)[Calc::plain($customer)][$section] ?? null;
            if (empty($in['none'])) {
                if ($was) {
                    self::drop($was, 'undo');
                }
                return;
            }
            if ($was) {
                return;
            }
            $plan = array_filter(SettlementController::plan($ym), fn($p) => Calc::plain($p['customer']) === Calc::plain($customer) && in_array($section, $p['sections'], true));
            if (!$plan) {
                throw new HttpException(409, "{$customer} 계약에 이 달 {$label} 항목이 없어 정산할 것으로 잡혀 있지 않습니다. 정산없음으로 처리하지 않아도 됩니다.");
            }
            foreach (Db::all('SELECT DISTINCT r.customer_name FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id WHERE s.ym = ? AND r.section = ?', [$ym, $section]) as $r) {
                if (Calc::plain($r['customer_name']) === Calc::plain($customer)) {
                    throw new HttpException(409, "이미 만든 {$label} 정산이 있어 정산없음으로 바꿀 수 없습니다. 정산할 것이 없으면 그 정산을 먼저 삭제해 주세요.");
                }
            }
            if (empty($in['force'])) { // 올려 둔 청구데이터가 있으면 청구가 빠지지 않게 한 번 더 물음
                $cnt = array_sum(array_column(array_filter(BillSource::pending($ym, false, $customer), fn($p) => $p['section'] === $section), 'cnt'));
                if ($cnt) {
                    $say = "정산에 아직 넣지 않은 {$label} 청구데이터가 " . number_format($cnt) . '건 있습니다.';
                    throw new HttpException(409, $say, ['has_data' => $say]);
                }
            }
            try {
                $id = Db::insert('settlement_nones', ['ym' => $ym, 'customer_name' => reset($plan)['customer'], 'section' => $section, 'created_by' => Auth::id()]);
            } catch (\PDOException $e) {
                throw match ((string)$e->getCode()) {
                    '42S02' => new HttpException(409, '프로그램 업데이트(setup.php 202)를 마친 뒤 쓸 수 있습니다.'),
                    '23000' => new HttpException(409, '다른 직원이 먼저 처리했습니다. 새로 고쳐 주세요.'),
                    default => $e,
                };
            }
            Audit::log('settlement', 'none', $id, 'none', ['ym' => $ym, 'customer' => $customer, 'section' => $section]);
        });
        return ['ok' => true];
    }

    /** 정산을 만들거나 줄을 더하면 그 항목의 정산없음을 풂. @param array $rows SettlementController::addRows 와 같음 */
    public static function lift(int $settlement, array $rows): void
    {
        $marks = self::of((string)Db::value('SELECT ym FROM partner_settlements WHERE id = ?', [$settlement]));
        foreach ($marks ? $rows : [] as [, $section, $customer]) {
            $key = Calc::plain((string)$customer);
            foreach (array_unique([$section, Calc::base($section)]) as $k) {
                if (isset($marks[$key][$k])) {
                    self::drop($marks[$key][$k], 'lift', ['settlement' => $settlement]);
                    unset($marks[$key][$k]);
                }
            }
        }
    }

    private static function drop(array $r, string $why, array $more = []): void
    {
        Db::query('DELETE FROM settlement_nones WHERE id = ?', [$r['id']]);
        Audit::log('settlement', 'none', (int)$r['id'], $why, ['ym' => $r['ym'], 'customer' => $r['customer_name'], 'section' => $r['section']] + $more);
    }
}

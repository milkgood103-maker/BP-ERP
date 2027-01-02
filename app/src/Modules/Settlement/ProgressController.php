<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Contract\DocSend;
use App\Modules\Profit\ProfitController;

/**
 * 월 정산 진행판 (12-29): 한 달 정산이 고객사마다 어디까지 왔는지와 고객사별 매출·매입·손익.
 *  - 자료 → 확인 → 확정은 정산 검증, 메일은 정산서 출력에서 저절로 읽음. 여기서 하는 것은 발송 확정과 정산 마감뿐
 *  - 고객사 청구 건과 귀책은 비품·수송 정산·청구데이터·정산운영에서 읽어 보여 주기만 함 (Charges, 12-31 사용자)
 *  - 순서: 확정 → 정산서 발송 → 정산 마감 (12-31 사용자). 마감하면 그 달 그 고객사의 정산을 고칠 수 없음 (Closing)
 *  - 계산서·입금·지급은 경리나라에서 관리하므로 적는 칸을 뺌 (12-31 사용자). 전에 적은 settlement_marks 는 지우지 않고 남겨 둠
 *  - 매출·매입은 손익 관리와 같은 계산 (ProfitController::trade)
 */
class ProgressController
{
    public function index(Request $req): array
    {
        return self::board((string)$req->query('ym', date('Y-m'))) + ['can_close' => self::canClose(), 'can_reopen' => Auth::can('settle.unconfirm'), 'can_send' => Auth::can('settle.edit')];
    }

    /** 매출·매입을 모두 봐야 빠진 것을 알 수 있음 */
    private static function canClose(): bool
    {
        return Auth::can('settle.confirm') && count(CarrierBillController::sides()) === 2;
    }

    private static function board(string $ym): array
    {
        SettlementController::guard(); // contract.cost 까지 확인
        $docs = DocumentController::month($ym, true);
        $ym = $docs['ym'];
        $out = $keys = [];
        // 이름 표기가 조금 달라도 같은 고객사는 한 줄
        $at = function (string $c) use (&$out, &$keys): string {
            $c = $keys[Calc::plain($c)] ??= $c;
            $out[$c] ??= ['customer' => $c, 'sections' => [], 'docs' => [], 'pairs' => [], 'charges' => [], 'closed' => null];
            return $c;
        };
        foreach (SettlementController::plan($ym) as $p) {
            $c = $at($p['customer']);
            $out[$c]['sections'] += array_fill_keys($p['sections'], 'none');
        }
        // 확인 중인 줄이 하나라도 있으면 아직 확정 전
        foreach (Db::all("SELECT r.customer_name, r.section, SUM(s.status = 'confirmed') AS done, SUM(s.status <> 'confirmed') AS open
            FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id WHERE s.ym = ? GROUP BY r.customer_name, r.section", [$ym]) as $r) {
            $c = $at($r['customer_name']);
            $out[$c]['sections'][$r['section']] = (int)$r['open'] || ($out[$c]['sections'][$r['section']] ?? '') === 'draft' ? 'draft' : 'done';
        }
        foreach ($docs['items'] as $d) {
            $c = $at($d['customer']);
            foreach ($d['groups'] as $section => $won) { // 정산 없이 정산서에 직접 적은 항목도 확정으로 봄
                if ($won && isset(SettlementController::SECTIONS[$section]) && ($out[$c]['sections'][$section] ?? 'none') === 'none') {
                    $out[$c]['sections'][$section] = 'done';
                }
            }
            $out[$c]['docs'][] = ['name' => $d['customer'], 'party' => $d['party'], 'role' => $d['role'], 'levels' => $d['levels'], 'supply' => $d['supply'], 'total' => $d['total'], 'unknown' => $d['unknown'], 'mailed_at' => $d['mailed_at'], 'mail_changed' => $d['mail_changed'], 'no_send' => $d['no_send']];
        }
        foreach (NoneMark::of($ym) as $key => $list) { // 정산없음으로 정한 항목 (2027-01-02 사용자)
            foreach (isset($keys[$key]) ? $list : [] as $section => $_) {
                if (($out[$keys[$key]]['sections'][$section] ?? '') === 'none') {
                    $out[$keys[$key]]['sections'][$section] = 'skip';
                }
            }
        }
        foreach ($docs['pairs'] as $p) {
            $out[$at($p['customer'])]['pairs'][] = ['counts' => (object)$p['counts']] + $p;
        }
        // 배차의 매출·매입도 들어가므로 두 금액을 모두 볼 수 있는 직원에게만
        $can = count(CarrierBillController::sides()) === 2;
        [$sums, $gaps] = $can ? ProfitController::trade($ym) : [[], []];
        [$charges, $hidden] = Charges::of($ym);
        foreach ($charges as $x) {
            $out[$at($x['customer'])]['charges'] = $x['items'];
        }
        $closed = Closing::of($ym);
        foreach ($closed as $x) {
            $out[$at($x['customer_name'])]['closed'] = ['at' => $x['closed_at'], 'by' => $x['closed_name'], 'detail' => $x['detail']];
        }
        foreach (array_keys($out) as $name) {
            $key = Calc::plain((string)$name);
            $out[$name]['money'] = $sums[$key] ?? null;
            unset($sums[$key]);
        }
        foreach ($sums as $m) { // 계약·정산 없이 배차만 있는 고객사
            $out[$at($m['customer'])]['money'] = $m;
        }
        ksort($out);
        $order = array_keys(SettlementController::SECTIONS);
        foreach ($out as &$c) {
            uksort($c['sections'], fn($a, $b) => array_search($a, $order, true) <=> array_search($b, $order, true));
            $c['sections'] = (object)$c['sections'];
            // 마감한 뒤 달라진 것 (배차 운임을 고친 경우 등)
            if ($c['closed'] && $can && isset($c['closed']['detail']['sale'])) {
                $c['closed']['changed'] = [(int)$c['closed']['detail']['sale'], (int)$c['closed']['detail']['cost']] !== [(int)($c['money']['sale'] ?? 0), (int)($c['money']['cost'] ?? 0)];
            }
        }
        unset($c);
        return ['ym' => $ym, 'months' => $docs['months'], 'items' => array_values($out), 'names' => ProfitController::KINDS, 'gaps' => $gaps, 'can_money' => $can, 'hidden' => $hidden, 'missing' => $docs['missing']];
    }

    /** 고객사 한 곳의 이 달 상태 */
    private static function one(string $ym, string $customer): array
    {
        $b = self::board($ym);
        foreach ($b['items'] as $c) {
            if (Calc::plain($c['customer']) === Calc::plain($customer) && ((array)$c['sections'] || $c['docs'] || $c['charges'] || !empty($c['money']))) {
                $missing = array_sum(array_filter((array)$b['missing'], fn($n, $name) => Calc::plain((string)$name) === Calc::plain($customer), ARRAY_FILTER_USE_BOTH));
                return $c + ['missing' => $missing, 'hidden' => $b['hidden']];
            }
        }
        throw new HttpException(404, '이 달에 정산할 것이 없는 고객사입니다. 새로 고쳐 주세요.');
    }

    /** 정산 마감 창 ?ym&customer : 마감할 수 없는 까닭(block)과, 알고도 마감할 수 있는 남은 것(left) */
    public function check(Request $req): array
    {
        self::guardClose();
        $ym = SettlementController::ym($req->query('ym'));
        $c = self::one($ym, (string)$req->query('customer', ''));
        return ['customer' => $c['customer'], 'docs' => $c['docs'], 'money' => $c['money'] ?? null] + self::remain($ym, $c);
    }

    /** @return array{block:array<array{text:string,to:string}>,left:array<array{text:string,to:string}>} */
    private static function remain(string $ym, array $c): array
    {
        $block = $left = [];
        $names = fn(string $state) => array_map(fn($k) => ProfitController::KINDS[$k] ?? $k, array_keys((array)$c['sections'], $state, true));
        if ($x = $names('draft')) {
            $block[] = ['text' => '확정하지 않은 정산: ' . implode(', ', $x), 'to' => 'partner-settlements'];
        }
        $bills = array_filter($c['docs'], fn($d) => $d['role'] === 'customer');
        foreach ($bills as $d) {
            if (self::unsent($d)) {
                $block[] = ['text' => "{$d['party']} 정산서 " . ($d['mailed_at'] ? '금액이 보낸 뒤 바뀜' : '발송 전'), 'to' => 'send'];
            }
        }
        if ($skip = array_column(array_filter($bills, fn($d) => $d['no_send'] && (!$d['mailed_at'] || $d['mail_changed'])), 'party')) { // 안 보내면 마감할 수 없게 되므로 막지 않고 확인만
            $left[] = ['text' => '계약에서 보내지 않기로 한 고객사 정산서: ' . implode(', ', $skip), 'to' => ''];
        }
        if (!$bills) {
            $left[] = ['text' => '고객사에 보낼 정산서가 없습니다', 'to' => 'settlement-docs'];
        }
        if ($c['missing']) {
            $left[] = ['text' => "고객사 금액을 알 수 없어 정산서에서 빠진 주문 {$c['missing']}건", 'to' => 'settlement-docs'];
        }
        if ($x = $names('none')) {
            $left[] = ['text' => '계약에는 있는데 정산을 만들지 않은 항목: ' . implode(', ', $x), 'to' => 'partner-settlements'];
        }
        foreach (BillSource::pending($ym, false, $c['customer']) as $p) {
            $left[] = ['text' => '정산에 안 넣은 청구데이터 ' . ProfitController::KINDS[$p['section']] . ' ' . ($p['carrier'] ?? '매출') . ' ' . number_format($p['cnt']) . '건 ' . number_format($p['supply']) . '원', 'to' => 'carrier-bills'];
        }
        $sum = [];
        foreach ($c['charges'] as $x) {
            if (in_array($x['state'], Charges::OPEN, true)) {
                $s = &$sum[$x['src'] . '|' . $x['say']];
                $s ??= ['cnt' => 0, 'won' => 0, 'x' => $x];
                $s['cnt'] += $x['cnt'];
                $s['won'] += (int)$x['amount'];
                unset($s);
            }
        }
        foreach ($sum as $s) {
            [$label, $to] = ['supply' => ['비품 구매', 'partner-settlements'], 'trip' => ['수송 정산', 'settlement'], 'fault' => ['귀책', 'settlement-extras/faults'], 'extra' => ['추가 정산', 'partner-settlements']][$s['x']['src']];
            $left[] = ['text' => "$label {$s['cnt']}건" . ($s['won'] ? ' ' . number_format($s['won']) . '원' : '') . ": {$s['x']['say']}", 'to' => $to];
        }
        if ($n = count(array_filter($c['docs'], fn($d) => $d['role'] === 'partner' && self::unsent($d)))) {
            $left[] = ['text' => "보내지 않았거나 보낸 뒤 금액이 바뀐 협력사 정산서 {$n}건", 'to' => 'settlement-docs'];
        }
        if ($c['hidden']) {
            $left[] = ['text' => '권한이 없어 확인하지 못한 것: ' . implode(', ', $c['hidden']), 'to' => ''];
        }
        return ['block' => $block, 'left' => $left];
    }

    /** 보낼 문서인데 아직이거나 보낸 뒤 금액이 바뀜 */
    private static function unsent(array $d): bool
    {
        return !$d['no_send'] && (!$d['mailed_at'] || $d['mail_changed']);
    }

    /** 정산서 발송 확정 {ym, customer}: ERP 메일이 아닌 방법으로 보냈을 때. 고객사 문서 가운데 아직이거나 보낸 뒤 바뀐 것만 */
    public function sent(Request $req): array
    {
        $in = $req->input();
        $ym = SettlementController::ym($in['ym'] ?? '');
        $n = Db::transaction(function () use ($ym, $in) {
            $c = self::one($ym, (string)Input::str($in, 'customer', 100));
            Closing::assertOpen($ym, $c['customer']);
            NoneMark::assertNone($c['customer'], NoneMark::waitingOutput($ym, $c['customer']), '발송 확정');
            $bills = array_filter($c['docs'], fn($d) => $d['role'] === 'customer');
            if ($bills && !array_filter($bills, fn($d) => !$d['no_send'])) {
                throw new HttpException(409, DocSend::SAY);
            }
            $n = 0;
            foreach ($bills as $d) {
                if (self::unsent($d)) {
                    $id = Db::insert('settlement_doc_logs', ['ym' => $ym, 'customer_name' => $d['name'], 'party_name' => $d['party'], 'party_role' => 'customer', 'mail_to' => '', 'files' => '발송 확정 (직접 보냄)', 'supply' => $d['supply'], 'created_by' => Auth::id()]);
                    Audit::log('settlement', 'doc_log', $id, 'sent', ['ym' => $ym, 'customer' => $d['name'], 'party' => $d['party'], 'supply' => $d['supply']]);
                    $n++;
                }
            }
            return $n;
        });
        if (!$n) {
            throw new HttpException(409, '발송 확정할 정산서가 없습니다. 새로 고쳐 확인해 주세요.');
        }
        return ['count' => $n];
    }

    /** 정산 마감 {ym, customer, closed: true, left: 화면에서 확인한 남은 것 문구들} / 마감 해제 {closed: false} */
    public function close(Request $req): array
    {
        $in = $req->input();
        $ym = SettlementController::ym($in['ym'] ?? '');
        $customer = (string)Input::str($in, 'customer', 100);
        if (empty($in['closed'])) {
            SettlementController::guard();
            Auth::require('settle.unconfirm');
            Db::transaction(function () use ($ym, $customer) {
                $was = Closing::of($ym)[Calc::plain($customer)] ?? throw new HttpException(409, '마감한 정산이 아닙니다. 새로 고쳐 주세요.');
                Db::query('DELETE FROM settlement_closes WHERE id = ?', [$was['id']]);
                Audit::log('settlement', 'close', (int)$was['id'], 'reopen', ['ym' => $ym, 'customer' => $was['customer_name'], 'closed_at' => $was['closed_at']] + $was['detail']);
            });
            return ['ok' => true];
        }
        self::guardClose();
        try {
            Db::transaction(function () use ($ym, $customer, $in) {
                // 먼저 적어 두면 고치고 있던 저장이 끝난 뒤에 이어지고, 그 결과까지 보고 확인함. 못 하면 되돌아감
                $id = Db::insert('settlement_closes', ['ym' => $ym, 'customer_name' => $customer, 'detail' => '{}', 'closed_by' => Auth::id()]);
                $c = self::one($ym, $customer);
                ['block' => $block, 'left' => $left] = self::remain($ym, $c);
                if ($block) {
                    throw new HttpException(409, '아직 마감할 수 없습니다. ' . implode(' / ', array_column($block, 'text')));
                }
                $texts = array_column($left, 'text');
                if (array_diff($texts, is_array($in['left'] ?? null) ? $in['left'] : [])) {
                    throw new HttpException(409, '확인하지 않은 남은 것이 있습니다. 창을 다시 열어 확인해 주세요.');
                }
                $bills = array_filter($c['docs'], fn($d) => $d['role'] === 'customer');
                $detail = ['sale' => (int)($c['money']['sale'] ?? 0), 'cost' => (int)($c['money']['cost'] ?? 0), 'supply' => array_sum(array_column($bills, 'supply')), 'total' => array_sum(array_column($bills, 'total')), 'left' => $texts];
                Db::update('settlement_closes', ['customer_name' => $c['customer'], 'detail' => json_encode($detail, JSON_UNESCAPED_UNICODE)], $id);
                Audit::log('settlement', 'close', $id, 'close', ['ym' => $ym, 'customer' => $c['customer']] + $detail);
            });
        } catch (\PDOException $e) {
            throw $e->getCode() === '23000' ? new HttpException(409, '이미 마감한 정산입니다. 새로 고쳐 주세요.') : $e;
        }
        return ['ok' => true];
    }

    private static function guardClose(): void
    {
        SettlementController::guard();
        if (!self::canClose()) {
            throw new HttpException(403, '정산 마감은 정산 확정 권한과 수송의 매출·매입 금액 보기 권한이 모두 있어야 합니다.');
        }
        try {
            Db::value('SELECT 1 FROM settlement_closes LIMIT 1');
        } catch (\PDOException $e) {
            throw $e->getCode() === '42S02' ? new HttpException(409, '프로그램 업데이트(setup.php 194)를 마친 뒤 쓸 수 있습니다.') : $e;
        }
    }
}

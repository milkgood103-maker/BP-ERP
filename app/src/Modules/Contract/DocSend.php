<?php
declare(strict_types=1);

namespace App\Modules\Contract;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Modules\Settlement\Calc;

/**
 * 계약의 업체마다 정산서를 보낼지 (2027-01-02 사용자, 203). 안 보내는 업체만 적어 두고, 없으면 발송.
 * 협력사의 체크는 그 협력사 정산서에 걸림. 계약사는 늘 발송이고 끌 수 없음(사용자 "계약사는 막자"), 고객사에 나가는 문서는 막지 않음.
 * 메일 쓰기와 발송 확정만 막고 미리 보기·엑셀·인쇄는 막지 않음
 */
final class DocSend
{
    public const SAY = '이 계약은 정산서를 보내지 않는 업체입니다.';

    /** 계약사와 모든 항목의 협력사를 한 번씩, 앞 단계부터 @param array<array> $sections contract_sections 줄 @return array<string,array{name:string,roles:string[]}> */
    public static function parties(?string $contractor, array $sections): array
    {
        $at = [];
        if (trim((string)$contractor) !== '') {
            $at[Calc::plain($contractor)] = ['name' => $contractor, 'levels' => [0]];
        }
        foreach ($sections as $s) {
            foreach (range(1, ContractController::TIERS) as $n) {
                $name = trim((string)($s["tier{$n}_name"] ?? ''));
                if ($name !== '') {
                    $at[Calc::plain($name)] ??= ['name' => $name, 'levels' => []];
                    $at[Calc::plain($name)]['levels'][] = $n;
                }
            }
        }
        foreach ($at as &$p) {
            $p['levels'] = array_values(array_unique($p['levels']));
            sort($p['levels']);
        }
        unset($p);
        uasort($at, fn($a, $b) => [$a['levels'][0], $a['name']] <=> [$b['levels'][0], $b['name']]);
        return array_map(fn($p) => ['name' => $p['name'], 'roles' => array_map(fn($n) => $n ? "{$n}차" : '계약사', $p['levels'])], $at);
    }

    /** @return array<int,array<string,true>> 계약 → 안 보내는 업체 이름 키 */
    public static function skips(?int $contract = null): array
    {
        $out = [];
        try {
            foreach (Db::all('SELECT contract_id, party_name FROM contract_doc_skips' . ($contract === null ? '' : ' WHERE contract_id = ?'), $contract === null ? [] : [$contract]) as $r) {
                $out[(int)$r['contract_id']][Calc::plain($r['party_name'])] = true;
            }
        } catch (\PDOException $e) {
            if ($e->getCode() !== '42S02') { // setup.php(203) 전에는 모두 발송
                throw $e;
            }
        }
        return $out;
    }

    /** 화면에 보일 업체와 발송 여부 @return array<array{name:string,roles:string[],send:bool,locked:bool}> */
    public static function listed(?string $contractor, array $sections, array $skips): array
    {
        $all = self::parties($contractor, $sections);
        $top = Calc::plain((string)$contractor);
        return array_values(array_map(fn($k, $p) => $p + ['send' => $k === $top || !isset($skips[$k]), 'locked' => $k === $top], array_map('strval', array_keys($all)), $all));
    }

    /**
     * 그 정산월에 정산서를 보내지 않는 업체. 그 달에 쓰는 계약이 여럿이면 그 업체가 든 계약이 모두 "발송 안 함"일 때만 (하나라도 발송이면 보낼 것이 있음, Claude).
     * 달 중간에 새 계약으로 바뀌었으면 새 계약의 체크를 따름
     * @return array<string,array<string,true>> 고객사 이름 키 → 업체 이름 키
     */
    public static function blocked(string $ym): array
    {
        $skips = self::skips();
        if (!$skips) {
            return [];
        }
        $rows = Db::all("SELECT c.id, c.prev_contract_id, c.customer_name, c.contract_name FROM contracts c
            WHERE c.start_date <= ? AND (c.end_date IS NULL OR c.end_date >= ? OR (c.status <> 'ended' AND NOT EXISTS (SELECT 1 FROM contracts n WHERE n.prev_contract_id = c.id)))", [date('Y-m-t', strtotime("$ym-01")), "$ym-01"]);
        if (!$rows) {
            return [];
        }
        foreach ($rows as $r) {
            unset($skips[(int)$r['id']][Calc::plain((string)$r['contract_name'])]); // 계약사는 늘 발송
        }
        $sections = [];
        foreach (Db::all('SELECT * FROM contract_sections WHERE contract_id IN (' . implode(',', array_map(fn($r) => (int)$r['id'], $rows)) . ')') as $s) {
            $sections[(int)$s['contract_id']][] = $s;
        }
        return self::decide(array_map(fn($r) => ['id' => (int)$r['id'], 'prev' => (int)$r['prev_contract_id'], 'customer' => $r['customer_name'], 'parties' => array_keys(self::parties($r['contract_name'], $sections[(int)$r['id']] ?? []))], $rows), $skips);
    }

    /** @param array<array{id:int,prev:int,customer:string,parties:string[]}> $contracts */
    public static function decide(array $contracts, array $skips): array
    {
        $next = array_column($contracts, 'parties', 'prev');
        $send = [];
        foreach ($contracts as $c) {
            foreach ($c['parties'] as $p) {
                if (!in_array($p, $next[$c['id']] ?? [], true)) {
                    $k = Calc::plain($c['customer']);
                    $send[$k][$p] = ($send[$k][$p] ?? false) || !isset($skips[$c['id']][$p]);
                }
            }
        }
        return array_filter(array_map(fn($l) => array_map(fn() => true, array_filter($l, fn($on) => !$on)), $send));
    }

    public static function isBlocked(string $ym, string $customer, string $party, string $role): bool
    {
        return $role === 'partner' && isset(self::blocked($ym)[Calc::plain($customer)][Calc::plain($party)]);
    }

    /** 계약 한 건에서 업체 하나의 발송 여부를 바꿈 */
    public static function save(array $contract, string $party, bool $send): array
    {
        $id = (int)$contract['id'];
        $sections = Db::all('SELECT * FROM contract_sections WHERE contract_id = ?', [$id]);
        $key = Calc::plain($party);
        $p = self::parties($contract['contract_name'], $sections)[$key] ?? throw new HttpException(409, '이 계약에 없는 업체입니다. 새로 고쳐 확인해 주세요.');
        if (!$send && $key === Calc::plain((string)$contract['contract_name'])) {
            throw new HttpException(409, '계약사 정산서는 고객사에 나가는 정산서라 끌 수 없습니다.');
        }
        $was = !isset(self::skips($id)[$id][$key]);
        if ($was !== $send) {
            try {
                if ($send) {
                    foreach (Db::all('SELECT id, party_name FROM contract_doc_skips WHERE contract_id = ?', [$id]) as $r) {
                        if (Calc::plain($r['party_name']) === $key) {
                            Db::query('DELETE FROM contract_doc_skips WHERE id = ?', [$r['id']]);
                        }
                    }
                } else {
                    Db::insert('contract_doc_skips', ['contract_id' => $id, 'party_name' => $p['name'], 'created_by' => Auth::id()]);
                }
            } catch (\PDOException $e) {
                throw $e->getCode() === '42S02' ? new HttpException(409, '프로그램 업데이트(setup.php 203)를 마친 뒤 쓸 수 있습니다.') : $e;
            }
            Audit::log('contract', 'contract', $id, 'doc_send', ['party' => $p['name'], 'send' => $send]);
        }
        return self::listed($contract['contract_name'], $sections, self::skips($id)[$id] ?? []);
    }

    /** 이전 계약을 대체하는 새 계약은 체크를 이어받음 */
    public static function inherit(?int $from, int $to): void
    {
        foreach ($from && isset(self::skips($from)[$from]) ? Db::all('SELECT party_name FROM contract_doc_skips WHERE contract_id = ?', [$from]) : [] as $r) {
            Db::insert('contract_doc_skips', ['contract_id' => $to, 'party_name' => $r['party_name'], 'created_by' => Auth::id()]);
        }
    }

    public static function forget(int $contract): void
    {
        if (self::skips($contract)) {
            Db::query('DELETE FROM contract_doc_skips WHERE contract_id = ?', [$contract]);
        }
    }
}

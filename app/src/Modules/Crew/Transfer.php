<?php
declare(strict_types=1);

namespace App\Modules\Crew;

use App\Core\Audit;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Payroll\CrewPay;
use App\Modules\Payroll\StaffPrivate;
use App\Modules\Payroll\TransferFile;

/**
 * 기업은행 대량이체 엑셀 (12-30 사용자). 순서: 정산 확정 → 엑셀 받기 → 은행에서 이체 → 지급 완료.
 * 두 번 이체되지 않게 지급 완료한 팀과 급여 관리에서 이체하는 임시직은 빼고, 이미 엑셀을 받은 팀은 골라야만 다시 넣음.
 * 파일은 서버에 저장하지 않고 이력에는 금액·계좌를 적지 않음
 */
class Transfer
{
    private const PRINT_MAX = 7; // 통장에 찍히는 글자. 은행의 한도를 확인하지 못해 짧게 잡음

    public static function run(string $ym, Request $req): array
    {
        header('Cache-Control: no-store');
        $ids = $req->get('ids');
        $ids = array_values(array_unique(array_map('intval', is_array($ids) ? $ids : [])));
        if (!$ids || count($ids) > 500) {
            throw new HttpException(422, '이체할 팀을 골라 주세요.');
        }
        $in = $req->input();
        $again = Input::bool($in, 'again');
        $yours = Input::str($in, 'yours', 50) ?? '';
        $make = Input::bool($in, 'make');
        if ($make && ($yours === '' || mb_strlen($yours) > self::PRINT_MAX)) {
            throw HttpException::validation(['yours' => '받는 분 통장에 찍힐 이름을 ' . self::PRINT_MAX . '자 안으로 적어 주세요.']);
        }
        return Db::transaction(function () use ($ym, $ids, $again, $yours, $make, $req) {
            if (!Db::value('SELECT confirmed_at FROM crew_months WHERE ym = ? FOR UPDATE', [$ym])) {
                throw new HttpException(409, '확정한 달만 이체 엑셀을 받을 수 있습니다.');
            }
            $got = self::got($ym);
            $items = $skip = $file = [];
            foreach (Db::all("SELECT s.*, COALESCE(NULLIF(p.short_name, ''), p.name) AS name, p.name AS full_name, c.partner_id AS payroll FROM crew_settlements s JOIN partners p ON p.id = s.partner_id
                    LEFT JOIN crew_payrolls c ON c.ym = s.ym AND c.partner_id = s.partner_id WHERE s.ym = ? ORDER BY name, s.partner_id", [$ym]) as $s) {
                $id = (int)$s['partner_id'];
                if (!in_array($id, $ids, true)) {
                    continue;
                }
                $why = $s['paid_on'] !== null ? "이미 지급 완료함 ({$s['paid_on']})" : ((int)$s['pay'] <= 0 ? '지급할 금액이 없음'
                    : ($s['tax'] === 'income' && ($s['payroll'] !== null || $ym >= CrewPay::since()) ? '임시직은 급여 관리의 급여이체 엑셀로 이체' : null));
                $a = null;
                if ($why === null) {
                    try {
                        $a = Team::forTransfer($id);
                        $why = !$a ? '지급 계좌 없음' : (!isset(TransferFile::CODES[$a['bank']]) ? '은행을 다시 골라 주세요' : null);
                    } catch (HttpException $e) {
                        $why = '저장한 계좌를 풀지 못함';
                    }
                }
                $before = $why === null && isset($got[$id]) && !$again;
                if ($why !== null || $before) {
                    $skip[] = ['name' => $s['name'], 'why' => $why ?? "이체 엑셀을 이미 받음 ({$got[$id]})", 'again' => $before];
                    continue;
                }
                $mine = mb_substr(Calc::bare($s['full_name']) === '' ? $s['name'] : preg_replace('/\s+|\(주\)|㈜|주식회사/u', '', $s['full_name']), 0, self::PRINT_MAX);
                $items[] = ['id' => $id, 'name' => $s['name'], 'bank' => $a['bank'], 'account' => StaffPrivate::tail($a['account']), 'holder' => $a['holder'], 'amount' => (int)$s['pay'], 'mine' => $mine, 'got' => $got[$id] ?? null,
                    'differs' => !in_array(Calc::bare($a['holder']), [Calc::bare($s['name']), Calc::bare($s['full_name'])], true)];
                $file[] = ['bank' => $a['bank'], 'account' => $a['account'], 'amount' => (int)$s['pay'], 'mine' => $mine, 'yours' => $yours];
            }
            $same = self::sameAccounts();
            foreach ($file as $i => $x) {
                $items[$i]['same'] = array_values(array_diff($same[self::accountKey($x)] ?? [], [$items[$i]['name']]));
            }
            $sum = array_sum(array_column($items, 'amount'));
            if (!$make) {
                return ['items' => $items, 'skip' => $skip, 'sum' => $sum, 'print_max' => self::PRINT_MAX];
            }
            if (!$items || count($items) !== (int)$req->get('count') || $sum !== (int)$req->get('sum')) {
                throw new HttpException(409, '팀이나 금액이 화면을 연 뒤 바뀌었습니다. 창을 닫고 다시 확인해 주세요.');
            }
            $code = $req->get('bank') === 'code';
            $out = TransferFile::bulk($file, $code);
            Audit::log('crew', 'transfer', null, 'download', ['ym' => $ym, 'teams' => array_column($items, 'id'), 'bank' => $code ? 'code' : 'name']);
            return ['file' => base64_encode($out)];
        });
    }

    private static function accountKey(array $a): string
    {
        return $a['bank'] . preg_replace('/\D/', '', $a['account']);
    }

    /** 계좌마다 그 계좌를 쓰는 설치팀 이름. 잘못 붙여 넣은 계좌를 이체 전에 찾게 (12-30 점검) @return array<string, string[]> */
    private static function sameAccounts(): array
    {
        $out = [];
        foreach (Db::all("SELECT t.partner_id, COALESCE(NULLIF(p.short_name, ''), p.name) AS name FROM crew_teams t JOIN partners p ON p.id = t.partner_id ORDER BY name") as $t) {
            try {
                if ($a = Team::forTransfer((int)$t['partner_id'])) {
                    $out[self::accountKey($a)][] = $t['name'];
                }
            } catch (HttpException $e) {
                // 풀지 못하는 계좌는 견주지 않음
            }
        }
        return $out;
    }

    /** 그 달 팀마다 마지막으로 이체 엑셀을 받은 때와 사람 @return array<int, string> */
    public static function got(string $ym): array
    {
        $out = [];
        foreach (Db::all("SELECT a.detail, a.created_at, u.name FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id WHERE a.module = 'crew' AND a.entity = 'transfer' ORDER BY a.id") as $x) {
            $d = json_decode($x['detail'] ?? '', true) ?: [];
            foreach (($d['ym'] ?? '') === $ym ? $d['teams'] ?? [] : [] as $id) {
                $out[(int)$id] = substr($x['created_at'], 0, 16) . ' ' . $x['name'];
            }
        }
        return $out;
    }
}

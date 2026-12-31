<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Modules\Payroll\StaffPrivate;

/**
 * 거래처 지급 계좌 (12-31 사용자, 166). 급여·설치팀 계좌와 같은 키로 암호문만 저장하고 화면에는 뒤 4자리만. 전체를 볼 때는 이력을 남김.
 *  - 직영설치팀(이었던 곳 포함)은 설치팀 정보의 계좌(crew_teams)를 그대로 보고 고침: 한 거래처의 계좌는 늘 한 곳에만 있음
 *  - 뒤 4자리는 master.view(설치팀은 crew.view), 전체 보기·넣기·고치기는 master.account(설치팀은 crew.account)
 */
class PartnerAccount
{
    private const COLS = ['bank', 'account', 'holder'];
    private const NONE = ['bank' => null, 'account' => null, 'holder' => null];

    /** 목록용 @return array<int, array{bank:?string,account:?string,holder:?string}> 볼 수 있는 거래처만 */
    public static function all(): array
    {
        $out = [];
        foreach (['partner_accounts' => true, 'crew_teams' => Auth::can('crew.view')] as $table => $sees) {
            foreach ($sees ? self::rows("SELECT partner_id, bank, account, holder FROM $table WHERE account IS NOT NULL") : [] as $r) {
                $out[(int)$r['partner_id']] = self::masked($r, (int)$r['partner_id']);
            }
        }
        return $out;
    }

    /** 거래처 창: 가린 계좌와 이 계좌를 다룰 수 있는지 */
    public static function show(int $id): array
    {
        $crew = PartnerPhotos::isCrew($id);
        $r = $crew && !Auth::can('crew.view') ? null : self::row($id, $crew);
        return ($r ? self::masked($r, $id) : self::NONE) + ['account_crew' => $crew, 'can_account' => self::allowed($crew)];
    }

    /** 전체 계좌번호. 이력을 먼저 남기고 보여 줌 (번호는 남기지 않음) */
    public static function reveal(int $id): string
    {
        $crew = PartnerPhotos::isCrew($id);
        self::need($crew);
        $v = StaffPrivate::open(self::row($id, $crew)['account'] ?? null, "crew-account:$id") ?? throw new HttpException(404, '저장한 계좌번호가 없습니다.');
        Audit::log(...($crew ? ['crew', 'account', null, 'view', ['teams' => [$id]]] : ['transport', 'partner', $id, 'view', ['item' => 'account']]));
        return $v;
    }

    /**
     * 거래처를 저장하는 트랜잭션 안에서, 구분을 고친 뒤에 부름. {bank, account, holder, account_delete, account_from}
     * 계좌번호 칸이 비면 저장한 번호 그대로. 은행 칸을 보내지 않은 화면(권한 없음·옛 화면)은 손대지 않음. account_from = [복사]한 원래 거래처
     */
    public static function save(int $id, array $in): void
    {
        self::settle($id);
        $v = StaffPrivate::clean(array_intersect_key($in, array_flip([...self::COLS, 'account_delete'])));
        if (!$v) {
            return;
        }
        $from = (int)($in['account_from'] ?? 0);
        if ($from && !array_key_exists('account', $v)) {
            $crew = PartnerPhotos::isCrew($from);
            if (($sealed = self::row($from, $crew)['account'] ?? null) !== null) {
                self::need($crew);
                $v['account'] = StaffPrivate::open($sealed, "crew-account:$from");
            }
        }
        $crew = PartnerPhotos::isCrew($id);
        $r = self::row($id, $crew) ?? self::NONE;
        $number = array_key_exists('account', $v) ? $v['account'] : $r['account'];
        if ($number !== null && $v['bank'] === null) {
            throw HttpException::validation(['bank' => '은행을 골라 주세요. 계좌를 지우려면 [저장된 계좌 지우기]를 고르세요.']);
        }
        if ($number === null && ($v['bank'] !== null || $v['holder'] !== null)) {
            throw HttpException::validation(['account' => '계좌번호를 적어 주세요.']);
        }
        $set = [];
        foreach ($v as $k => $x) {
            // 지우기는 풀지 않고 바로 (값이 깨져도 지울 수 있게)
            if ($x === null ? $r[$k] !== null : ($r[$k] === null || StaffPrivate::open($r[$k], "crew-$k:$id") !== $x)) {
                $set[$k] = $x === null ? null : StaffPrivate::seal($x, "crew-$k:$id");
            }
        }
        if (!$set) {
            return;
        }
        self::need($crew); // 계좌를 바꾸면 돈이 나가는 곳이 바뀌므로 거래처 수정과 따로 켬
        $table = self::table($crew);
        try {
            Db::query("INSERT IGNORE INTO $table (partner_id) VALUES (?)", [$id]);
        } catch (\PDOException $e) {
            throw $e->getCode() === '42S02' ? new HttpException(503, '계좌를 저장할 표가 아직 준비되지 않았습니다. setup.php 로 DB 업데이트(166)를 먼저 실행해 주세요.') : $e;
        }
        Db::query("UPDATE $table SET " . implode(', ', array_map(fn($k) => "$k = ?", array_keys($set))) . ', updated_by = ? WHERE partner_id = ?', [...array_values($set), Auth::id(), $id]);
        Audit::log(...($crew ? ['crew', 'team', $id, 'update', ['changed' => array_keys($set)]] : ['transport', 'partner', $id, 'update', ['account' => array_keys($set)]]));
    }

    /** 직영설치팀이 된 거래처의 계좌를 설치팀 정보로 옮김. 두 표가 같은 이름표(crew-칸:거래처)로 잠겨 있어 풀지 않고 옮김. 설치팀 정보에 이미 계좌가 있으면 그것을 남김 */
    public static function settle(int $id): void
    {
        if (!PartnerPhotos::isCrew($id) || !($r = self::row($id, false))) {
            return;
        }
        if ($r['account'] !== null) {
            Db::query('INSERT IGNORE INTO crew_teams (partner_id) VALUES (?)', [$id]);
            Db::query('UPDATE crew_teams SET bank = ?, account = ?, holder = ?, updated_by = ? WHERE partner_id = ? AND account IS NULL', [$r['bank'], $r['account'], $r['holder'], Auth::id(), $id]);
        }
        Db::query('DELETE FROM partner_accounts WHERE partner_id = ?', [$id]);
    }

    private static function allowed(bool $crew): bool
    {
        return $crew ? Auth::can('crew.view') && Auth::can('crew.account') : Auth::can('master.account');
    }

    private static function need(bool $crew): void
    {
        if (!self::allowed($crew)) {
            throw new HttpException(403, $crew ? '직영설치팀의 계좌는 설치팀 지급 계좌 권한이 있어야 다룰 수 있습니다.' : '거래처 계좌를 다룰 권한이 없습니다.');
        }
    }

    private static function table(bool $crew): string
    {
        return $crew ? 'crew_teams' : 'partner_accounts';
    }

    private static function row(int $id, bool $crew): ?array
    {
        return self::rows('SELECT bank, account, holder FROM ' . self::table($crew) . ' WHERE partner_id = ?', [$id])[0] ?? null;
    }

    private static function rows(string $sql, array $params = []): array
    {
        try {
            return Db::all($sql, $params);
        } catch (\PDOException $e) {
            return $e->getCode() === '42S02' ? [] : throw $e; // 166 전
        }
    }

    /** 뒤 4자리만. 풀지 못한 값은 거래처 화면을 막지 않고 표시만 */
    private static function masked(array $r, int $id): array
    {
        try {
            $out = [];
            foreach (self::COLS as $k) {
                $out[$k] = StaffPrivate::open($r[$k], "crew-$k:$id");
            }
            return ['account' => $out['account'] === null ? null : StaffPrivate::tail($out['account'])] + $out;
        } catch (HttpException $e) {
            return ['account' => '풀지 못함'] + self::NONE;
        }
    }
}

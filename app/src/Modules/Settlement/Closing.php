<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Db;
use App\Core\HttpException;

/**
 * 고객사별 정산 마감 (12-31 사용자). 마감한 정산월·고객사는 정산 검증·정산서·추가 정산을 고칠 수 없고, 고치려면 정산 진행에서 마감을 해제해야 함.
 * 배차·비품·귀책 등록은 막지 않음 (정산에 들어간 금액은 확정할 때 이미 굳었고, 배차의 월 마감은 수송 정산에 따로 있음)
 */
class Closing
{
    /** 그 달에 마감한 고객사 @return array<string,array> 이름 키 → 줄 */
    public static function of(string $ym, bool $lock = false): array
    {
        $out = [];
        try {
            foreach (Db::all('SELECT c.*, u.name AS closed_name FROM settlement_closes c LEFT JOIN users u ON u.id = c.closed_by WHERE c.ym = ?' . ($lock ? ' LOCK IN SHARE MODE' : ''), [$ym]) as $r) {
                $out[Calc::plain($r['customer_name'])] = ['detail' => json_decode($r['detail'], true) ?: []] + $r;
            }
        } catch (\PDOException $e) {
            if ($e->getCode() !== '42S02') { // setup.php(194) 전에는 마감한 곳이 없음
                throw $e;
            }
        }
        return $out;
    }

    /** 마감한 고객사가 하나라도 있으면 막음. 고치는 트랜잭션 안에서 부르면 끝날 때까지 새로 마감되지 않음 */
    public static function assertOpen(string $ym, string ...$customers): void
    {
        $closed = self::of($ym, true);
        foreach ($customers as $c) {
            if (isset($closed[Calc::plain($c)])) {
                throw new HttpException(409, "$c " . (int)substr($ym, 0, 4) . '년 ' . (int)substr($ym, 5) . '월 정산은 마감했습니다. 고치려면 정산 진행에서 마감을 먼저 해제해 주세요.');
            }
        }
    }
}

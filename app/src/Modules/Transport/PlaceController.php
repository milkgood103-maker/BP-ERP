<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Input;
use App\Core\Region;

/** 주소 → 주소구분. (자주 쓰는 장소는 005_centers_merge 에서 센터로 합쳐짐) */
class PlaceController
{
    /** 주소 칸 + (주소 검색으로 받은) 시도·시군구·읍면동. 비어 있으면 주소에서 읽어 냄 */
    public static function regionFrom(array $in, string $prefix, string $addressKey, bool $lookupDong = false): array
    {
        $sigungu = Input::str($in, $prefix . 'sigungu', 40);
        $sido = Region::sido(Input::str($in, $prefix . 'sido', 20), $sigungu);
        $dong = Input::str($in, $prefix . 'dong', 40);
        if (!$sido) {
            [$sido, $sigungu, $dong] = Region::parse(Input::str($in, $addressKey));
        }
        // 도로명 주소는 읍면동이 안 적혀 있어 지도 주소 검색으로 채움 (센터·거래처 주소)
        // 시도가 빠졌거나 지번 주소라 글자로 못 읽은 것도 지도 검색으로 채움
        if ($lookupDong && (!$sido || !$dong)) {
            [$gs, $gg, $gd] = RouteController::regionOf((string)Input::str($in, $addressKey));
            if ($gd) {
                $sido = $sido ?: $gs;
                $sigungu = $sigungu ?: $gg;
                $dong = $gd;
            }
        }
        return [$prefix . 'sido' => $sido, $prefix . 'sigungu' => $sigungu, $prefix . 'dong' => $dong];
    }
}

<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Input;
use App\Core\Region;

/** 주소 → 단가 지역. (자주 쓰는 장소는 005_centers_merge 에서 센터로 합쳐짐) */
class PlaceController
{
    /** 주소 칸 + (주소 검색으로 받은) 시도·시군구·읍면동. 비어 있으면 주소에서 읽어 냄 */
    public static function regionFrom(array $in, string $prefix, string $addressKey): array
    {
        $sido = Region::sido(Input::str($in, $prefix . 'sido', 20));
        $sigungu = Input::str($in, $prefix . 'sigungu', 40);
        $dong = Input::str($in, $prefix . 'dong', 40);
        if (!$sido) {
            [$sido, $sigungu, $dong] = Region::parse(Input::str($in, $addressKey));
        }
        return [$prefix . 'sido' => $sido, $prefix . 'sigungu' => $sigungu, $prefix . 'dong' => $dong];
    }
}

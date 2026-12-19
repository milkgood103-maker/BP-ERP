<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Region;
use App\Core\Request;

/** 자주 쓰는 장소 (상차지·하차지) */
class PlaceController
{
    public function index(Request $req): array
    {
        return ['items' => Db::all(
            'SELECT p.*, c.name AS customer_name FROM places p LEFT JOIN customers c ON c.id = p.customer_id
             ORDER BY p.active DESC, c.name IS NULL, c.name, p.name'
        )];
    }

    public function store(Request $req): array
    {
        $data = self::validate($req->input());
        $id = Db::insert('places', $data);
        Audit::log('transport', 'place', $id, 'create', $data);
        return ['id' => $id];
    }

    public function update(Request $req): array
    {
        $id = $req->id();
        $before = Db::one('SELECT * FROM places WHERE id = ?', [$id]) ?? throw new HttpException(404, '장소가 없습니다.');
        $data = self::validate($req->input());
        $data['updated_at'] = date('Y-m-d H:i:s');
        Db::update('places', $data, $id);
        Audit::log('transport', 'place', $id, 'update', Audit::diff($before, $data));
        return ['ok' => true];
    }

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

    private static function validate(array $in): array
    {
        $data = [
            'name' => Input::str($in, 'name', 100),
            'customer_id' => Input::int($in, 'customer_id'),
            'address' => Input::str($in, 'address'),
            'contact_name' => Input::str($in, 'contact_name', 50),
            'contact_phone' => Input::str($in, 'contact_phone', 30),
            'memo' => Input::str($in, 'memo'),
            'active' => array_key_exists('active', $in) ? Input::bool($in, 'active') : 1,
        ] + self::regionFrom($in, '', 'address');
        Input::required($data, ['name' => '장소명']);
        return $data;
    }
}

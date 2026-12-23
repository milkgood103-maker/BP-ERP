<?php
declare(strict_types=1);

namespace App\Modules\Base;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

/** 고르는 항목(입고 방법, 파레트 종류, 정산 등급 …)과 화면에 쓰는 목록 */
class ChoiceController
{
    public const KINDS = [
        'category' => '카테고리', 'grade' => '정산 등급', 'in_method' => '입고 방법', 'in_unit' => '입고 단위',
        'pallet_type' => '파레트 종류', 'stock_kind' => '재고 구분', 'charge' => '추가비 항목',
    ];

    public function lookups(): array
    {
        $choices = array_fill_keys(array_keys(self::KINDS), []);
        if (!Auth::isStaff()) {
            return ['choices' => $choices, 'kinds' => [], 'companies' => [], 'centers' => []];
        }
        foreach (Db::all('SELECT kind, name FROM choices WHERE active = 1 ORDER BY sort, id') as $r) {
            $choices[$r['kind']][] = $r['name'];
        }
        $own = Auth::centerScope();
        return [
            'choices' => $choices,
            'kinds' => self::KINDS,
            'companies' => Db::all('SELECT id, name, kind, active FROM companies ORDER BY name'),
            'centers' => Db::all('SELECT id, name, type, contact_name, active FROM centers' . ($own !== null ? ' WHERE id = ' . $own : '') . ' ORDER BY name'),
        ];
    }

    public function index(): array
    {
        return ['kinds' => self::KINDS, 'rows' => Db::all('SELECT * FROM choices ORDER BY kind, sort, id')];
    }

    public function store(Request $req): array
    {
        $kind = (string)$req->get('kind');
        $name = Input::str($req->input(), 'name', 50);
        if (!isset(self::KINDS[$kind])) {
            throw HttpException::validation(['kind' => '항목 종류를 고르세요.']);
        }
        if ($name === null) {
            throw HttpException::validation(['name' => '이름을 적어 주세요.']);
        }
        $old = Db::one('SELECT * FROM choices WHERE kind = ? AND name = ?', [$kind, $name]);
        if ($old && $old['active']) {
            throw HttpException::validation(['name' => '이미 있는 이름입니다.']);
        }
        if ($old) {
            Db::update('choices', ['active' => 1], (int)$old['id']);
            $id = (int)$old['id'];
        } else {
            $id = Db::insert('choices', ['kind' => $kind, 'name' => $name, 'sort' => 1 + (int)Db::value('SELECT MAX(sort) FROM choices WHERE kind = ?', [$kind])]);
        }
        Audit::log('base', 'choice', $id, 'create', ['kind' => $kind, 'name' => $name]);
        return ['id' => $id];
    }

    /** 목록에서 빼거나 되돌림. 이름은 지난 자료에 글자로 남아 있어 바꾸지 않음 */
    public function update(Request $req): array
    {
        $row = Db::one('SELECT * FROM choices WHERE id = ?', [$req->id()]) ?? throw new HttpException(404, '없는 항목입니다.');
        $active = Input::bool($req->input(), 'active');
        Db::update('choices', ['active' => $active], (int)$row['id']);
        Audit::log('base', 'choice', (int)$row['id'], $active ? 'restore' : 'hide', ['name' => $row['name']]);
        return ['ok' => true];
    }

    /** 고른 값이 목록에 있는지. 고치는 자료의 예전 값($old)은 목록에서 빠졌어도 그대로 둘 수 있음 */
    public static function check(string $kind, ?string $value, ?string $old = null): bool
    {
        return $value === null || $value === $old
            || (bool)Db::value('SELECT id FROM choices WHERE kind = ? AND name = ? AND active = 1', [$kind, $value]);
    }
}

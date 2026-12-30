<?php
declare(strict_types=1);

namespace App\Modules\Crew;

use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

/** 설치팀 전자계약 (155). 직원 쪽은 crew.edit, 상대방 쪽은 링크 토큰과 본인 확인으로만 */
class ContractController
{
    public function form(Request $req): array
    {
        self::guard();
        $form = Contracts::form();
        return ['party' => Contracts::party($form['party'])] + $form + ['original' => ContractDoc::original()];
    }

    public function saveForm(Request $req): array
    {
        self::guard();
        Contracts::saveForm($req->input());
        return ['ok' => true];
    }

    public function list(Request $req): array
    {
        self::guard();
        $id = CrewController::teamId($req);
        return ['items' => Contracts::list($id), 'defaults' => Contracts::defaults($id), 'ready' => Contracts::form()['party']['name'] !== '', 'days' => Contracts::DAYS, 'talk' => Talk::ready()];
    }

    /** {name, ceo, biz_no, address, birth_on, phone, on, preview} */
    public function create(Request $req): array
    {
        self::guard();
        $id = CrewController::teamId($req);
        if (Input::bool($req->input(), 'preview')) {
            return ['html' => Contracts::preview($req->input())];
        }
        Contracts::create($id, $req->input());
        return $this->list($req);
    }

    public function outside(Request $req): array
    {
        self::guard();
        Contracts::outside(CrewController::teamId($req), $req->input());
        return $this->list($req);
    }

    public function show(Request $req): array
    {
        self::guard();
        return Contracts::show(Contracts::one($req->id()));
    }

    public function talk(Request $req): array
    {
        self::guard();
        return Talk::settings();
    }

    public function saveTalk(Request $req): array
    {
        self::guard();
        Talk::save($req->input());
        return ['talk' => Talk::ready()];
    }

    /** {do: sent|talk|renew|void, reason} */
    public function change(Request $req): array
    {
        self::guard();
        $id = $req->id();
        $team = (int)Contracts::one($id)['partner_id'];
        $sent = null;
        match ($req->get('do')) {
            'talk' => $sent = Talk::press($id),
            'sent' => Contracts::sent($id),
            'renew' => Contracts::renew($id),
            'void' => Contracts::void($id, Input::str($req->input(), 'reason', 200)),
            default => throw new HttpException(422, '알 수 없는 요청입니다.'),
        };
        return ['items' => Contracts::list($team), 'sent' => $sent];
    }

    public function greet(Request $req): array
    {
        return Contracts::greet($req->param('token'));
    }

    public function check(Request $req): array
    {
        return Contracts::check($req->param('token'), $req->input());
    }

    public function sign(Request $req): array
    {
        return Contracts::sign($req->param('token'), $req->input());
    }

    private static function guard(): void
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        try { // 업로드 뒤 setup.php(155·157·161) 전
            Db::value('SELECT phone_tail, phone FROM crew_contracts LIMIT 1');
        } catch (\PDOException $e) {
            throw in_array($e->getCode(), ['42S02', '42S22'], true) ? new HttpException(409, '프로그램 업데이트(setup.php)를 마친 뒤 쓸 수 있습니다.') : $e;
        }
    }
}

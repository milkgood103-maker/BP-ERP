<?php
declare(strict_types=1);

namespace App\Modules\Core;

use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;

class AuthController
{
    public function login(Request $req): array
    {
        $in = $req->input();
        Input::required($in, ['login_id' => '아이디', 'password' => '비밀번호']);
        return Auth::login((string)$in['login_id'], (string)$in['password'], (string)($in['device'] ?? 'web'));
    }

    public function logout(Request $req): array
    {
        Auth::logout($req);
        return ['ok' => true];
    }

    public function me(Request $req): array
    {
        return ['user' => Auth::publicUser(Auth::user())];
    }

    public function changePassword(Request $req): array
    {
        $in = $req->input();
        $u = Auth::user();
        if (!password_verify((string)($in['current'] ?? ''), $u['password_hash'])) {
            throw HttpException::validation(['current' => '현재 비밀번호가 맞지 않습니다.']);
        }
        $new = (string)($in['new'] ?? '');
        if (mb_strlen($new) < 8) {
            throw HttpException::validation(['new' => '새 비밀번호는 8자 이상이어야 합니다.']);
        }
        Db::query('UPDATE users SET password_hash = ?, updated_at = NOW() WHERE id = ?', [password_hash($new, PASSWORD_DEFAULT), $u['id']]);
        return ['ok' => true];
    }
}

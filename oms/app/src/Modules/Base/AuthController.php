<?php
declare(strict_types=1);

namespace App\Modules\Base;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\LoginGuard;
use App\Core\Password;
use App\Core\Request;

class AuthController
{
    public function login(Request $req): array
    {
        return Auth::login((string)$req->get('login_id', ''), (string)$req->get('password', ''), 'web', $req->get('device_id'));
    }

    public function logout(Request $req): array
    {
        Auth::logout($req);
        return ['ok' => true];
    }

    public function me(): array
    {
        return ['user' => Auth::publicUser(Auth::user())];
    }

    /** 본인 비밀번호 바꾸기. 다른 기기의 로그인은 풀림 */
    public function password(Request $req): array
    {
        $u = Auth::user();
        $old = (string)$req->get('old', '');
        $new = (string)$req->get('new', '');
        if (!password_verify($old, $u['password_hash'])) {
            throw HttpException::validation(['old' => '지금 비밀번호가 맞지 않습니다.']);
        }
        if ($error = Password::error($new)) {
            throw HttpException::validation(['new' => $error]);
        }
        if ($old === $new) {
            throw HttpException::validation(['new' => '지금과 다른 비밀번호로 정해 주세요.']);
        }
        Db::update('users', ['password_hash' => password_hash($new, PASSWORD_DEFAULT), 'must_change' => 0], (int)$u['id']);
        Db::query('DELETE FROM api_tokens WHERE user_id = ? AND token_hash <> ?', [$u['id'], hash('sha256', (string)$req->bearerToken())]);
        LoginGuard::forgetDevices((int)$u['id']);
        Audit::log('base', 'user', (int)$u['id'], 'password');
        return ['user' => Auth::publicUser(Db::one('SELECT * FROM users WHERE id = ?', [$u['id']]))];
    }
}

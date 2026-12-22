<?php
declare(strict_types=1);

namespace App\Modules\Core;

use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Password;
use App\Core\Request;

class AuthController
{
    public function login(Request $req): array
    {
        $in = $req->input();
        Input::required($in, ['login_id' => '아이디', 'password' => '비밀번호']);
        return Auth::login((string)$in['login_id'], (string)$in['password'], (string)($in['device'] ?? 'web'), $in['device_id'] ?? null);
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
        $error = Password::error($new, $u['role']);
        if ($error) {
            throw HttpException::validation(['new' => $error]);
        }
        Db::query('UPDATE users SET password_hash = ?, updated_at = NOW()' . (array_key_exists('weak_password', $u) ? ', weak_password = ' . (Password::strong($new) ? 0 : 1) : '') . ' WHERE id = ?', [password_hash($new, PASSWORD_DEFAULT), $u['id']]);
        return ['ok' => true];
    }

    /** 내 메일 서명. 저장한 적이 없으면 이름·직급·연락처로 만든 처음 값 */
    public function signature(Request $req): array
    {
        $this->internalOnly();
        $u = Auth::publicUser(Auth::user());
        $row = Db::one('SELECT body FROM mail_signatures WHERE user_id = ?', [$u['id']]);
        if ($row) {
            return ['body' => $row['body'], 'saved' => true];
        }
        $lines = ['BP프렌즈', $u['name'] . ' ' . $u['role_label'], $u['phone'] ? '연락처 ' . $u['phone'] : ''];
        return ['body' => implode("\n", array_filter($lines)), 'saved' => false];
    }

    public function saveSignature(Request $req): array
    {
        $this->internalOnly();
        $body = rtrim(str_replace("\r\n", "\n", (string)($req->input()['body'] ?? '')));
        if (mb_strlen($body) > 2000) {
            throw HttpException::validation(['body' => '서명은 2,000자까지 저장할 수 있습니다.']);
        }
        Db::query('INSERT INTO mail_signatures (user_id, body, updated_at) VALUES (?, ?, NOW()) ON DUPLICATE KEY UPDATE body = VALUES(body), updated_at = NOW()', [Auth::id(), $body]);
        return ['ok' => true];
    }

    private function internalOnly(): void
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
    }
}

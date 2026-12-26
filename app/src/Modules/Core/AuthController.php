<?php
declare(strict_types=1);

namespace App\Modules\Core;

use App\Core\Audit;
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
        // 매니저 이상이 되어 비밀번호를 새로 정할 때는 회사 메일 주소도 받음 (12-26 사용자)
        $mail = Auth::mustChangePassword($u) ? MailProfile::clean(['mail_bp' => $in['mail_bp'] ?? $u['mail_bp'] ?? null]) : [];
        if ($mail && $mail['mail_bp'] === null) {
            throw HttpException::validation(['mail_bp' => '회사 메일 주소를 적어 주세요.']);
        }
        // 메일 저장이 실패하면 비밀번호도 바뀌지 않게 함께 저장
        Db::transaction(function () use ($u, $new, $mail) {
            Db::query('UPDATE users SET password_hash = ?, updated_at = NOW()' . (array_key_exists('weak_password', $u) ? ', weak_password = ' . (Password::strong($new) ? 0 : 1) : '') . ' WHERE id = ?', [password_hash($new, PASSWORD_DEFAULT), $u['id']]);
            if ($mail) {
                Db::update('users', $mail, (int)$u['id']);
            }
        });
        if ($mail) {
            Audit::log('core', 'staff', (int)$u['id'], 'update', Audit::diff($u, $mail));
        }
        return ['ok' => true];
    }

    /** 대표 계정의 서명 직함은 "대표" 대신 명함처럼 (12-26 사용자). 천일택배 직책은 직접 적은 값이 먼저 */
    private const CEO_SIGN = ['title' => '수석 매니저', 'chunil_title' => '부장 / 팀장'];

    /** 메일 창의 서명: 전에 직접 쓴 글(없으면 빈 글)과 로고 서명에 들어갈 내 정보 */
    public function signature(Request $req): array
    {
        $this->internalOnly();
        $u = Auth::user();
        $me = ['name' => $u['name'], 'title' => Auth::publicUser($u)['role_label'], 'phone' => $u['phone']] + MailProfile::of($u);
        if ($u['role'] === 'ceo') {
            $me['title'] = self::CEO_SIGN['title'];
            $me['chunil_title'] = $me['chunil_title'] ?: self::CEO_SIGN['chunil_title'];
        }
        return [
            'body' => (string)Db::value('SELECT body FROM mail_signatures WHERE user_id = ?', [$u['id']]),
            'me' => $me,
        ];
    }

    /** 보낸 것만 저장: body 직접 쓴 글, 그 밖에는 내 서명 정보 */
    public function saveSignature(Request $req): array
    {
        $this->internalOnly();
        $in = $req->input();
        $data = MailProfile::clean($in);
        if (array_key_exists('body', $in)) {
            $body = rtrim(str_replace("\r\n", "\n", (string)$in['body']));
            if (mb_strlen($body) > 2000) {
                throw HttpException::validation(['body' => '서명은 2,000자까지 저장할 수 있습니다.']);
            }
            Db::query('INSERT INTO mail_signatures (user_id, body, updated_at) VALUES (?, ?, NOW()) ON DUPLICATE KEY UPDATE body = VALUES(body), updated_at = NOW()', [Auth::id(), $body]);
        }
        if ($data) {
            $u = Auth::user();
            Db::update('users', $data + ['updated_at' => date('Y-m-d H:i:s')], (int)$u['id']);
            Audit::log('core', 'staff', (int)$u['id'], 'update', Audit::diff($u, $data));
        }
        return ['ok' => true];
    }

    private function internalOnly(): void
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
    }
}

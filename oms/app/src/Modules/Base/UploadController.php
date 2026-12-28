<?php
declare(strict_types=1);

namespace App\Modules\Base;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Parts;
use App\Core\Request;
use App\Modules\Inbound\InboundController;
use App\Modules\Item\ItemController;

/** 입고 사진과 품목 매뉴얼. 볼 수 있는지는 붙어 있는 입고·품목의 권한을 따름 */
class UploadController
{
    private const MAX_BYTES = 15 * 1024 * 1024;
    private const ALLOWED = [
        'image/jpeg' => 'jpg', 'image/png' => 'png', 'image/webp' => 'webp', 'image/gif' => 'gif', 'image/heic' => 'heic', 'image/heif' => 'heif',
        'application/pdf' => 'pdf', 'video/mp4' => 'mp4', 'video/quicktime' => 'mov',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' => 'xlsx',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation' => 'pptx',
    ];

    public function index(Request $req): array
    {
        [$owner, $id] = $this->owner((string)$req->query('owner', ''), (int)$req->query('owner_id', 0));
        return ['rows' => self::listFor($owner, $id)];
    }

    public static function listFor(string $owner, int $id): array
    {
        return Db::all(
            'SELECT f.id, f.original_name, f.mime, f.size_bytes, f.created_at, u.name AS user_name
             FROM uploads f LEFT JOIN users u ON u.id = f.user_id WHERE f.owner = ? AND f.owner_id = ? ORDER BY f.id',
            [$owner, $id]
        );
    }

    public function store(Request $req): array
    {
        [$owner, $id] = $this->owner((string)$req->get('owner', ''), (int)$req->get('owner_id', 0));
        Auth::require($owner === 'item' ? 'item.edit' : 'inbound.edit');
        $files = $req->files('files');
        if (!$files) {
            throw HttpException::validation(['files' => '올릴 파일을 고르세요.']);
        }
        foreach ($files as $f) {
            if ($f['error'] !== UPLOAD_ERR_OK || $f['size'] > self::MAX_BYTES) {
                throw HttpException::validation(['files' => $f['name'] . ': 올리지 못했습니다. 15MB 이하만 됩니다.']);
            }
            $mime = (new \finfo(FILEINFO_MIME_TYPE))->file($f['tmp_name']) ?: '';
            if (!isset(self::ALLOWED[$mime])) {
                throw HttpException::validation(['files' => $f['name'] . ': 사진, PDF, 동영상, 엑셀, 파워포인트만 올릴 수 있습니다.']);
            }
            $name = date('Y/m/') . bin2hex(random_bytes(12)) . '.' . self::ALLOWED[$mime];
            $path = self::dir() . '/' . $name;
            if (!is_dir(dirname($path)) && !@mkdir(dirname($path), 0775, true) && !is_dir(dirname($path))) {
                throw new HttpException(500, '저장 폴더를 만들 수 없습니다.');
            }
            if (!Parts::move($f['tmp_name'], $path)) {
                throw new HttpException(500, '파일 저장에 실패했습니다.');
            }
            Db::insert('uploads', ['owner' => $owner, 'owner_id' => $id, 'stored_name' => $name, 'original_name' => mb_substr((string)$f['name'], 0, 255),
                'mime' => $mime, 'size_bytes' => (int)filesize($path), 'user_id' => Auth::id()]);
        }
        Audit::log('base', $owner, $id, 'upload', ['count' => count($files)]);
        return ['rows' => self::listFor($owner, $id)];
    }

    public function show(Request $req): void
    {
        $f = $this->find($req->id());
        $path = self::dir() . '/' . $f['stored_name'];
        if (!is_file($path)) {
            throw new HttpException(404, '파일이 없습니다.');
        }
        header('Content-Type: ' . $f['mime']);
        header('Content-Length: ' . filesize($path));
        header('X-Content-Type-Options: nosniff');
        header('Cache-Control: private, max-age=86400');
        header("Content-Disposition: inline; filename*=UTF-8''" . rawurlencode($f['original_name']));
        readfile($path);
    }

    public function destroy(Request $req): array
    {
        $f = $this->find($req->id());
        Auth::require($f['owner'] === 'item' ? 'item.edit' : 'inbound.edit');
        Db::query('DELETE FROM uploads WHERE id = ?', [$f['id']]);
        @unlink(self::dir() . '/' . $f['stored_name']);
        Audit::log('base', $f['owner'], (int)$f['owner_id'], 'upload_delete', ['file' => $f['original_name']]);
        return ['ok' => true];
    }

    public static function removeAll(string $owner, int $id): void
    {
        foreach (Db::all('SELECT stored_name FROM uploads WHERE owner = ? AND owner_id = ?', [$owner, $id]) as $f) {
            @unlink(self::dir() . '/' . $f['stored_name']);
        }
        Db::query('DELETE FROM uploads WHERE owner = ? AND owner_id = ?', [$owner, $id]);
    }

    private function find(int $id): array
    {
        $f = Db::one('SELECT * FROM uploads WHERE id = ?', [$id]) ?? throw new HttpException(404, '파일이 없습니다.');
        $this->owner($f['owner'], (int)$f['owner_id']);
        return $f;
    }

    private function owner(string $owner, int $id): array
    {
        if ($owner === 'inbound') {
            Auth::require('inbound.view');
            InboundController::find($id);
        } elseif ($owner === 'item') {
            Auth::require('item.view');
            ItemController::find($id);
        } else {
            throw new HttpException(404, '파일이 없습니다.');
        }
        return [$owner, $id];
    }

    private static function dir(): string
    {
        return rtrim((string)config('storage_path'), '/') . '/uploads';
    }
}

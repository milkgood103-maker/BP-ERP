<?php
declare(strict_types=1);

namespace App\Modules\Transport;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Request;

/** 사진 · 인수증 첨부 (카톡·문자로 받은 이미지를 직원이 업로드) */
class AttachmentController
{
    private const MAX_BYTES = 15 * 1024 * 1024;
    private const ALLOWED = [
        'image/jpeg' => 'jpg', 'image/png' => 'png', 'image/webp' => 'webp', 'image/gif' => 'gif',
        'image/heic' => 'heic', 'image/heif' => 'heif', 'application/pdf' => 'pdf',
    ];
    public const KINDS = ['pod' => '인수증', 'photo' => '사진', 'other' => '기타'];

    public static function listFor(int $dispatchId): array
    {
        return Db::all(
            'SELECT a.id, a.kind, a.original_name, a.mime, a.size_bytes, a.created_at, u.name AS uploaded_by_name
             FROM dispatch_attachments a LEFT JOIN users u ON u.id = a.uploaded_by WHERE a.dispatch_id = ? ORDER BY a.id DESC',
            [$dispatchId]
        );
    }

    public function store(Request $req): array
    {
        $dispatch = (new DispatchController())->find($req->id());
        if (!Auth::can('transport.attachment.upload')) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        $kind = $_POST['kind'] ?? 'photo';
        if (!isset(self::KINDS[$kind])) {
            $kind = 'photo';
        }
        $files = $this->normalizeFiles($_FILES['files'] ?? $_FILES['file'] ?? null);
        if (!$files) {
            throw HttpException::validation(['files' => '올릴 파일을 선택하세요.']);
        }
        $dir = self::baseDir() . '/' . date('Y/m');
        if (!is_dir($dir) && !mkdir($dir, 0775, true) && !is_dir($dir)) {
            throw new HttpException(500, '저장 폴더를 만들 수 없습니다.');
        }
        $saved = [];
        foreach ($files as $f) {
            if ($f['error'] !== UPLOAD_ERR_OK) {
                throw HttpException::validation(['files' => $f['name'] . ': 업로드 실패 (용량 제한일 수 있음)']);
            }
            if ($f['size'] > self::MAX_BYTES) {
                throw HttpException::validation(['files' => $f['name'] . ': 15MB 이하만 올릴 수 있습니다.']);
            }
            $mime = (new \finfo(FILEINFO_MIME_TYPE))->file($f['tmp_name']) ?: '';
            if (!isset(self::ALLOWED[$mime])) {
                throw HttpException::validation(['files' => $f['name'] . ': 이미지(JPG·PNG·HEIC 등) 또는 PDF만 올릴 수 있습니다.']);
            }
            $name = date('Y/m/') . bin2hex(random_bytes(12)) . '.' . self::ALLOWED[$mime];
            $path = self::baseDir() . '/' . $name;
            if (!move_uploaded_file($f['tmp_name'], $path)) {
                throw new HttpException(500, '파일 저장에 실패했습니다.');
            }
            self::shrinkImage($path, $mime);
            clearstatcache(true, $path);
            $id = Db::insert('dispatch_attachments', [
                'dispatch_id' => $dispatch['id'],
                'kind' => $kind,
                'stored_name' => $name,
                'original_name' => mb_substr((string)$f['name'], 0, 255),
                'mime' => $mime,
                'size_bytes' => filesize($path),
                'uploaded_by' => Auth::id(),
            ]);
            $saved[] = $id;
        }
        Audit::log('transport', 'dispatch', (int)$dispatch['id'], 'attach', ['kind' => self::KINDS[$kind], 'count' => count($saved)]);
        return ['ids' => $saved, 'attachments' => self::listFor((int)$dispatch['id'])];
    }

    public function show(Request $req): void
    {
        $a = $this->findAccessible($req->id());
        $path = self::baseDir() . '/' . $a['stored_name'];
        if (!is_file($path)) {
            throw new HttpException(404, '파일이 없습니다.');
        }
        header('Content-Type: ' . $a['mime']);
        header('Content-Length: ' . filesize($path));
        header('Cache-Control: private, max-age=86400');
        $disp = $req->query('download') ? 'attachment' : 'inline';
        header("Content-Disposition: $disp; filename*=UTF-8''" . rawurlencode($a['original_name'] ?: basename($path)));
        readfile($path);
    }

    public function destroy(Request $req): array
    {
        $a = $this->findAccessible($req->id());
        if (!Auth::isInternal() || !Auth::can('transport.dispatch.edit')) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        @unlink(self::baseDir() . '/' . $a['stored_name']);
        Db::query('DELETE FROM dispatch_attachments WHERE id = ?', [$a['id']]);
        Audit::log('transport', 'dispatch', (int)$a['dispatch_id'], 'detach', ['file' => $a['original_name'], 'kind' => self::KINDS[$a['kind']] ?? $a['kind']]);
        return ['ok' => true];
    }

    public static function deleteFilesFor(int $dispatchId): void
    {
        foreach (Db::all('SELECT stored_name FROM dispatch_attachments WHERE dispatch_id = ?', [$dispatchId]) as $r) {
            @unlink(self::baseDir() . '/' . $r['stored_name']);
        }
    }

    private function findAccessible(int $id): array
    {
        $a = Db::one('SELECT * FROM dispatch_attachments WHERE id = ?', [$id]) ?? throw new HttpException(404, '파일이 없습니다.');
        (new DispatchController())->find((int)$a['dispatch_id']); // 배차 조회 권한 확인
        return $a;
    }

    private static function baseDir(): string
    {
        return rtrim((string)config('storage_path'), '/') . '/attachments';
    }

    private function normalizeFiles($f): array
    {
        if (!$f) {
            return [];
        }
        if (!is_array($f['name'])) {
            return [$f];
        }
        $out = [];
        foreach ($f['name'] as $i => $n) {
            $out[] = ['name' => $n, 'tmp_name' => $f['tmp_name'][$i], 'error' => $f['error'][$i], 'size' => $f['size'][$i]];
        }
        return $out;
    }

    /** 휴대폰 원본 사진은 커서 긴 변 2000px 로 줄여 저장 (GD 있을 때만) */
    private static function shrinkImage(string $path, string $mime): void
    {
        if (!function_exists('imagecreatefromjpeg') || !in_array($mime, ['image/jpeg', 'image/png'], true)) {
            return;
        }
        [$w, $h] = @getimagesize($path) ?: [0, 0];
        $max = 2000;
        if ($w <= $max && $h <= $max) {
            return;
        }
        $img = $mime === 'image/jpeg' ? @imagecreatefromjpeg($path) : @imagecreatefrompng($path);
        if (!$img) {
            return;
        }
        if ($mime === 'image/jpeg' && function_exists('exif_read_data')) {
            $o = (@exif_read_data($path)['Orientation'] ?? 1);
            $img = match ((int)$o) { 3 => imagerotate($img, 180, 0), 6 => imagerotate($img, -90, 0), 8 => imagerotate($img, 90, 0), default => $img };
            $w = imagesx($img);
            $h = imagesy($img);
        }
        $scale = $max / max($w, $h);
        $dst = imagescale($img, (int)round($w * $scale), (int)round($h * $scale));
        if ($dst) {
            $mime === 'image/jpeg' ? imagejpeg($dst, $path, 85) : imagepng($dst, $path, 6);
        }
    }
}

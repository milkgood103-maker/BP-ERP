<?php
declare(strict_types=1);

namespace App\Modules\Core;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Backup;
use App\Core\HttpException;
use App\Core\Request;

/** 백업 목록·지금 백업·내려받기 (대표만). 하루 한 번은 화면이 저절로 부름(tick) */
class BackupController
{
    /** 내려받은 지 이만큼 지나면 대표 메뉴에 표시 */
    private const PC_DAYS = 7;

    private static function ceo(): void
    {
        if ((Auth::user()['role'] ?? '') !== 'ceo') {
            throw new HttpException(403, '백업은 대표만 볼 수 있습니다.');
        }
    }

    public function index(Request $req): array
    {
        self::ceo();
        $s = Backup::state();
        return ['items' => Backup::files(), 'keep' => Backup::KEEP, 'error' => $s['error'] ?? null, 'error_at' => $s['error_at'] ?? null, 'downloaded' => $s['downloaded'] ?? null, 'pc_due' => self::pcDue(), 'originals' => \App\Modules\Settlement\OriginalController::summary()];
    }

    /** 회사 PC에 둘 때가 됐는지 */
    public static function pcDue(): bool
    {
        try {
            return strtotime(Backup::state()['downloaded'] ?? '2000-01-01') < time() - self::PC_DAYS * 86400;
        } catch (\Throwable $e) {
            return false;
        }
    }

    public function store(Request $req): array
    {
        self::ceo();
        $f = Backup::run(true) ?? throw new HttpException(409, '백업을 만드는 중입니다. 잠시 뒤 다시 보세요.');
        Audit::log('core', 'backup', null, 'create', ['name' => substr($f['name'], 0, 19), 'size' => $f['size']]);
        return ['ok' => true, 'size' => $f['size']];
    }

    /** 하루 한 번: /alerts 가 때가 됐다고 하면 화면이 뒤에서 부름 */
    public function tick(Request $req): array
    {
        if (!Auth::isInternal()) {
            throw new HttpException(403, '권한이 없습니다.');
        }
        return ['ok' => (bool)Backup::run()];
    }

    public function download(Request $req): void
    {
        self::ceo();
        $name = (string)$req->query('name', '');
        $path = Backup::path($name);
        Backup::downloaded();
        Audit::log('core', 'backup', null, 'download', ['name' => substr($name, 0, 19)]);
        header('Content-Type: application/gzip');
        header('Content-Length: ' . filesize($path));
        header('Cache-Control: no-store');
        header("Content-Disposition: attachment; filename*=UTF-8''" . rawurlencode('BP_ERP_백업_' . substr($name, 4, 13) . '.sql.gz'));
        while (ob_get_level()) {
            ob_end_clean();
        }
        readfile($path);
    }
}

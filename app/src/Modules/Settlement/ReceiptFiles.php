<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Modules\Crew\Photos;

/** 추가 정산·기타 정산의 영수증 파일 (200). 규칙은 계약서 첨부와 같고 표와 폴더만 다름. 보고 고칠 수 있는지는 Receipts 가 막음 */
class ReceiptFiles extends Photos
{
    protected const FOLDER = 'receipts';
    protected const TABLE = 'settlement_receipts';
    protected const OWNER = 'box_id';
    protected const OWNERS = 'settlement_receipt_boxes';
    protected const LOG = ['settlement', 'receipt'];
    protected const EACH = '한 건';

    public static function seesFiles(int $owner): bool
    {
        return true;
    }

    /** 압축 파일에 담을 것. 이름은 번호.확장자 (화면이 번호로 찾아 이름을 붙임) @param array[] $rows settlement_receipts 의 줄들 */
    public static function bundle(array $rows): void
    {
        self::zip(array_map(fn($p) => ['name' => $p['id'] . '.' . pathinfo((string)($p['name'] ?? $p['stored_name']), PATHINFO_EXTENSION), 'path' => static::dir() . '/' . $p['stored_name'], 'at' => strtotime($p['created_at'])], array_values($rows)));
    }

    public static function there(array $p): bool
    {
        return is_file(static::dir() . '/' . $p['stored_name']);
    }
}

<?php
declare(strict_types=1);

namespace App\Modules\Contract;

use App\Core\Db;
use App\Modules\Crew\Photos;

/**
 * 계약서 첨부 (2027-01-02 사용자, 196). 규칙은 거래처·센터 사진과 같고 표와 폴더만 다름.
 * 협력사 계약서에는 하불 단가가 적혀 있을 수 있어 계약을 등록·수정하는 사람(contract.edit + contract.cost)만 보고 올림 (ContractController 가 막음)
 */
class ContractFiles extends Photos
{
    protected const FOLDER = 'contracts';
    protected const TABLE = 'contract_files';
    protected const OWNER = 'contract_id';
    protected const OWNERS = 'contracts';
    protected const LOG = ['contract', 'contract'];
    protected const EACH = '계약 한 건';

    public static function seesFiles(int $owner): bool
    {
        return true; // 여기까지 온 사람은 모두 등록·수정 권한이 있음
    }

    public static function counts(): array
    {
        try {
            return parent::counts();
        } catch (\PDOException $e) {
            return []; // 196 전에도 계약 목록은 열리게
        }
    }

    /** 계약을 지울 때 줄을 함께 지움. 돌려준 것을 지우기가 끝난 뒤 drop 으로 넘겨 파일을 지움 */
    public static function forget(int $contract): array
    {
        try {
            $all = Db::all('SELECT name, stored_name FROM contract_files WHERE contract_id = ?', [$contract]);
        } catch (\PDOException $e) {
            return [];
        }
        Db::query('DELETE FROM contract_files WHERE contract_id = ?', [$contract]);
        return $all;
    }
}

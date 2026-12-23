<?php
declare(strict_types=1);

namespace App\Core;

class Audit
{
    public static function log(string $module, string $entity, ?int $entityId, string $action, $detail = null): void
    {
        Db::insert('audit_logs', [
            'user_id' => Auth::id(),
            'module' => $module,
            'entity' => $entity,
            'entity_id' => $entityId,
            'action' => $action,
            'detail' => $detail === null ? null : json_encode($detail, JSON_UNESCAPED_UNICODE),
            'ip' => $_SERVER['REMOTE_ADDR'] ?? null,
        ]);
    }

    /** 바뀐 필드만 {필드: [이전, 이후]} 로 */
    public static function diff(array $before, array $after): array
    {
        $out = [];
        foreach ($after as $k => $v) {
            if (!array_key_exists($k, $before)) {
                continue;
            }
            // 숫자는 값으로 비교 ("10.0" 과 10 은 같음)
            $same = is_numeric($before[$k]) && is_numeric($v) ? (float)$before[$k] === (float)$v : (string)$before[$k] === (string)$v;
            if (!$same) {
                $out[$k] = [$before[$k], $v];
            }
        }
        return $out;
    }
}

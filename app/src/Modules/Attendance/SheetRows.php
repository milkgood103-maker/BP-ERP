<?php
declare(strict_types=1);

namespace App\Modules\Attendance;

/** 구글 설문 응답 시트의 줄 → 출퇴근 기록. 제목 줄의 낱말로 칸을 찾으므로 칸 순서가 바뀌어도 됨 */
class SheetRows
{
    /** 칸 => 제목에 들어 있는 낱말 (앞에서부터 찾음) */
    private const HEADS = [
        'at' => ['타임스탬프', 'timestamp'],
        'worker' => ['근무자명', '이름', '성명'],
        'center' => ['센터'],
        'job' => ['근무 형태', '근무형태'],
        'company' => ['소속'],
        'shift' => ['근무조'],
        'kind' => ['출퇴근'],
        'note' => ['요청'],
        'extra' => ['추가 근무', '추가근무'],
    ];

    /** @return array{rows: array<string, array>, skipped: int}|null 출퇴근 시트가 아니면 null */
    public static function parse(array $values): ?array
    {
        $col = self::columns(is_array($values[0] ?? null) ? $values[0] : []);
        if (!isset($col['at'], $col['worker'], $col['kind'])) {
            return null;
        }
        $rows = [];
        $skipped = 0;
        foreach (array_slice($values, 1) as $r) {
            if (!is_array($r) || trim(implode('', array_map('strval', array_filter($r, 'is_scalar')))) === '') {
                continue;
            }
            $get = function (string $k) use ($col, $r): string {
                foreach ($col[$k] ?? [] as $i) {
                    $v = is_scalar($r[$i] ?? null) ? trim((string)$r[$i]) : '';
                    if ($v !== '') {
                        return $v;
                    }
                }
                return '';
            };
            $at = self::time($get('at'));
            $worker = trim(preg_replace('/\s+/u', ' ', $get('worker')));
            $kind = self::kind($get('kind'));
            if ($at === null || $worker === '' || $kind === null) {
                $skipped++;
                continue;
            }
            $key = mb_strtolower(preg_replace('/\s+/u', '', $worker));
            $early = self::previousDay($at, $kind, self::shift($get('shift')));
            $row = [
                'scan_key' => sha1("$at|$key|$kind"),
                'scanned_at' => $at,
                'work_date' => date('Y-m-d', strtotime(substr($at, 0, 10) . ($early ? ' -1 day' : ''))),
                'worker' => mb_substr($worker, 0, 80),
                'worker_key' => mb_substr($key, 0, 80),
                'kind' => $kind,
                'center' => self::center($get('center')),
                'job' => self::label($get('job')),
                'company' => self::label($get('company')),
                'shift' => self::shift($get('shift')),
                'note' => self::note($get('note')),
                'extra' => self::extra($get('extra')),
            ];
            $rows[$row['scan_key']] = $row;
        }
        return ['rows' => $rows, 'skipped' => $skipped];
    }

    /**
     * 전날 근무로 칠 기록: 새벽 5시 전 퇴근. 밤을 넘기는 근무조(예: 22:00~06:00)면 끝나는 시각 + 6시간(정오까지) 전의 퇴근과,
     * 끝나는 시각 전의 늦은 출근도 전날 근무 (06:10 퇴근이 다음 날 조기퇴근·출근 없음으로 나뉘지 않게)
     */
    public static function previousDay(string $at, string $kind, ?string $shift): bool
    {
        $m = (int)substr($at, 11, 2) * 60 + (int)substr($at, 14, 2);
        if ($shift !== null) {
            [$start, $end] = array_map(fn($t) => (int)substr($t, 0, 2) * 60 + (int)substr($t, 3, 2), explode('~', $shift));
            if ($end < $start) {
                return $kind === 'out' ? $m < min($end + 360, 720) : $m < $end;
            }
        }
        return $kind === 'out' && $m < 300;
    }

    /** @return array<string, int[]> */
    private static function columns(array $head): array
    {
        $out = [];
        foreach ($head as $i => $h) {
            $h = is_scalar($h) ? mb_strtolower((string)$h) : '';
            foreach (self::HEADS as $k => $words) {
                foreach ($words as $w) {
                    if (mb_strpos($h, $w) !== false) {
                        $out[$k][] = $i;
                        continue 3;
                    }
                }
            }
        }
        return $out;
    }

    /** '2026-12-01 07:15:14' · '2026. 12. 1 오전 7:15:14' · 엑셀 날짜 숫자 */
    public static function time(string $v): ?string
    {
        if (is_numeric($v) && (float)$v > 40000 && (float)$v < 80000) {
            // 구글이 보내는 시각처럼 초 아래는 버림. 반올림하면 같은 기록이 1초 차이로 두 번 들어감 (0.0001초는 엑셀 숫자의 오차. 엑셀은 15자리까지라 하루의 소수 열째 자리 = 0.00001초 정도)
            return gmdate('Y-m-d H:i:s', (int)floor(((float)$v - 25569) * 86400 + 0.0001));
        }
        if (!preg_match('/^(\d{4})\D{1,3}(\d{1,2})\D{1,3}(\d{1,2})\D*?(오전|오후|AM|PM)?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?/iu', $v, $m)) {
            return null;
        }
        $h = (int)$m[5];
        $half = strtoupper(($m[4] ?? '') ?: ($m[8] ?? ''));
        if ($half !== '') {
            $h = $h % 12 + ($half === '오후' || $half === 'PM' ? 12 : 0);
        }
        if (!checkdate((int)$m[2], (int)$m[3], (int)$m[1]) || $h > 23 || (int)$m[6] > 59) {
            return null;
        }
        return sprintf('%04d-%02d-%02d %02d:%02d:%02d', $m[1], $m[2], $m[3], $h, $m[6], (int)($m[7] ?? 0));
    }

    private static function kind(string $v): ?string
    {
        if (mb_strpos($v, '퇴근') !== false || mb_strpos($v, '조퇴') !== false) {
            return 'out';
        }
        return mb_strpos($v, '출근') !== false ? 'in' : null;
    }

    /** 설문 보기에 함께 적힌 외국어 설명(괄호)을 뺀 이름 */
    private static function label(string $v): ?string
    {
        $s = trim(preg_replace('/\s+/u', ' ', preg_replace('/\s*\(.*$/us', '', $v)));
        if ($s === '') {
            $s = $v;
        }
        return $s === '' ? null : mb_substr($s, 0, 100);
    }

    /** '원삼면 맹리 센터 (...)' → '원삼센터' */
    private static function center(string $v): ?string
    {
        $s = self::label($v);
        return $s !== null && preg_match('/^(\S+?)[읍면동]\s.*센터$/u', $s, $m) ? $m[1] . '센터' : $s;
    }

    private static function shift(string $v): ?string
    {
        return preg_match('/(\d{1,2}):(\d{2})\s*[~\-]\s*(\d{1,2}):(\d{2})/', $v, $m) ? sprintf('%02d:%02d~%02d:%02d', $m[1], $m[2], $m[3], $m[4]) : null;
    }

    private static function note(string $v): ?string
    {
        return $v === '' || preg_match('/^(no|none|yo.?q|없음|-|\.)$/iu', $v) ? null : mb_substr($v, 0, 500);
    }

    private static function extra(string $v): ?string
    {
        $s = trim(preg_replace('/\s*\([^)]*\)/u', '', $v));
        return $s === '' ? null : mb_substr($s, 0, 100);
    }
}

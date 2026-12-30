<?php
declare(strict_types=1);

namespace App\Modules\Payroll;

/**
 * 기업은행 급여이체 파일 (12-28 사용자가 준 양식 sample_SalaryTransferService.xls).
 * 양식과 같은 엑셀 97-2003(.xls, BIFF8): 시트 이름, 첫 줄 네 칸, 회색 머리글, 글자 칸(은행·계좌·이름)과 숫자 칸(금액).
 * 설치팀 정산의 대량이체 파일(bulk, 12-30 사용자가 준 양식 sample_LargeQuantityTransferToAccount.xls)도 여기서 만듦. 만든 파일은 서버에 저장하지 않음
 */
class TransferFile
{
    public const HEAD = ['입금은행', '입금계좌번호', '이체금액', '받는사람'];
    private const SHEET = 'trn_sample';
    public const BULK_HEAD = ['입금은행', '입금계좌번호', '이체금액', '내통장인쇄내용', '받는분통장인쇄내용', 'CMS코드'];
    private const BULK_WIDTHS = [2304, 3552, 2304, 3872, 4928, 2304]; // 양식의 칸 너비
    /** 금융기관 공동코드. StaffPrivate::BANKS 와 같은 이름 */
    public const CODES = ['산업은행' => '002', '기업은행' => '003', '국민은행' => '004', '수협은행' => '007', '농협은행' => '011', '지역농축협' => '012', '우리은행' => '020', 'SC제일은행' => '023', '한국씨티은행' => '027', 'iM뱅크(대구은행)' => '031', '부산은행' => '032', '광주은행' => '034', '제주은행' => '035', '전북은행' => '037', '경남은행' => '039', '새마을금고' => '045', '신협' => '048', '저축은행' => '050', '산림조합' => '064', '우체국' => '071', '하나은행' => '081', '신한은행' => '088', '케이뱅크' => '089', '카카오뱅크' => '090', '토스뱅크' => '092'];

    /** @param array $rows [{bank, account, amount, holder}] */
    public static function make(#[\SensitiveParameter] array $rows, bool $code): string
    {
        $cells = [];
        foreach (self::HEAD as $c => $v) {
            $cells[] = [0, $c, $v, $c ? 17 : 16];
        }
        foreach ($rows as $i => $r) {
            $cells[] = [$i + 1, 0, $code ? self::CODES[$r['bank']] : $r['bank'], 18];
            $cells[] = [$i + 1, 1, str_replace('-', '', $r['account']), 18];
            $cells[] = [$i + 1, 2, (int)$r['amount'], 15];
            $cells[] = [$i + 1, 3, $r['holder'], 18];
        }
        return self::container(self::book($cells, count($rows) + 1, self::SHEET, array_fill(0, 4, 3291)));
    }

    /** 대량이체. CMS코드는 비워 둠 @param array $rows [{bank, account, amount, mine: 내통장인쇄내용, yours: 받는분통장인쇄내용}] */
    public static function bulk(#[\SensitiveParameter] array $rows, bool $code): string
    {
        $cells = [];
        foreach (self::BULK_HEAD as $c => $v) {
            $cells[] = [0, $c, $v, 16];
        }
        foreach ($rows as $i => $r) {
            foreach ([$code ? self::CODES[$r['bank']] : $r['bank'], str_replace('-', '', $r['account']), (int)$r['amount'], $r['mine'], $r['yours']] as $c => $v) {
                $cells[] = [$i + 1, $c, $v, is_int($v) ? 15 : 18];
            }
        }
        return self::container(self::book($cells, count($rows) + 1, 'Sheet1', self::BULK_WIDTHS));
    }

    private static function rec(int $type, string $data = ''): string
    {
        return pack('vv', $type, strlen($data)) . $data;
    }

    /** 글자 수(2바이트 또는 1바이트) + UTF-16 */
    private static function text(string $s, string $len = 'v'): string
    {
        $u = mb_convert_encoding($s, 'UTF-16LE', 'UTF-8');
        return pack($len, intdiv(strlen($u), 2)) . "\x01" . $u;
    }

    private static function book(array $cells, int $rows, string $sheet, array $widths): string
    {
        // 같은 글자는 한 번만 적고 번호로 가리킴
        $words = [];
        $count = 0;
        foreach ($cells as $x) {
            if (is_string($x[2])) {
                $words[$x[2]] ??= count($words);
                $count++;
            }
        }
        $font = fn(string $name, int $charset) => self::rec(0x31, pack('vvvvvCCCC', 200, 0, 0x7FFF, 400, 0, 0, 0, $charset, 0) . self::text($name, 'C'));
        $xf = fn(int $f, int $fmt, int $type, int $align, int $b1 = 0, int $b2 = 0, int $fill = 0x20C0) => self::rec(0xE0, pack('vvvCCCCVVv', $f, $fmt, $type, $align, 0, 0, $type === 1 ? 0xFC : 0, $b1, $b2, $fill));
        $line = 0x1111 | 64 << 16 | 64 << 23;
        $gray = [$line, 64 | 64 << 7 | 1 << 26, 22 | 64 << 7];
        $a = self::rec(0x809, pack('vvvvVV', 0x600, 5, 0x0DBB, 0x07CC, 0, 6))
            . self::rec(0x42, pack('v', 1200))
            . self::rec(0x3D, pack('vvvvvvvvv', 0, 0, 0x4000, 0x2000, 0x38, 0, 0, 1, 600))
            . self::rec(0x22, pack('v', 0))
            . str_repeat($font('Arial', 0), 4) . $font('돋움', 129) // 다섯 번째 글꼴의 번호는 5 (4번은 쓰지 않는 약속)
            . str_repeat($xf(0, 0, 0xFFF5, 0x20), 15)
            . $xf(0, 0, 1, 0x20)          // 15 숫자 (일반)
            . $xf(5, 0, 1, 0x12, ...$gray) // 16 머리글 돋움
            . $xf(0, 0, 1, 0x12, ...$gray) // 17 머리글
            . $xf(0, 49, 1, 0x20)         // 18 글자
            . self::rec(0x293, pack('vCC', 0x8000, 0, 0xFF));
        $name = self::text($sheet, 'C');
        $sst = '';
        $part = pack('VV', $count, count($words));
        $type = 0xFC;
        foreach (array_keys($words) as $w) {
            $t = self::text((string)$w);
            if (strlen($part) + strlen($t) > 8224) { // 한 기록에 담을 수 있는 크기
                $sst .= self::rec($type, $part);
                [$type, $part] = [0x3C, ''];
            }
            $part .= $t;
        }
        $sst .= self::rec($type, $part);
        $start = strlen($a) + 4 + 6 + strlen($name) + strlen($sst) + 4;
        $a .= self::rec(0x85, pack('Vv', $start, 0) . $name) . $sst . self::rec(0x0A);

        $a .= self::rec(0x809, pack('vvvvVV', 0x600, 0x10, 0x0DBB, 0x07CC, 0, 6))
            . implode('', array_map(fn($c, $w) => self::rec(0x7D, pack('vvvvvv', $c, $c, $w, 15, 2, 0)), array_keys($widths), $widths))
            . self::rec(0x200, pack('VVvvv', 0, $rows, 0, count($widths), 0));
        foreach ($cells as [$r, $c, $v, $x]) {
            $a .= is_string($v) ? self::rec(0xFD, pack('vvvV', $r, $c, $x, $words[$v])) : self::rec(0x203, pack('vvv', $r, $c, $x) . pack('e', $v));
        }
        return $a . self::rec(0x23E, pack('vvvVvvV', 0x6B6, 0, 0, 64, 0, 0, 0)) . self::rec(0x1D, pack('CvvvvvvCC', 3, 0, 0, 0, 1, 0, 0, 0, 0)) . self::rec(0x0A);
    }

    /** 엑셀 97-2003 파일의 겉 구조: 머리 512바이트 + 내용 + 폴더 + 자리표 */
    private static function container(string $book): string
    {
        $book = str_pad($book, (int)(ceil(max(strlen($book), 4096) / 512) * 512), "\0");
        $n = intdiv(strlen($book), 512);
        for ($fat = 1; $fat * 128 < $n + 1 + $fat; $fat++);
        $next = [];
        for ($i = 0; $i < $n; $i++) {
            $next[] = $i === $n - 1 ? 0xFFFFFFFE : $i + 1;
        }
        $next[] = 0xFFFFFFFE; // 폴더
        $next = array_pad(array_merge($next, array_fill(0, $fat, 0xFFFFFFFD)), $fat * 128, 0xFFFFFFFF);
        $dir = function (string $name, int $type, int $child, int $start, int $size): string {
            $u = $name === '' ? '' : mb_convert_encoding($name, 'UTF-16LE', 'UTF-8') . "\0\0";
            return str_pad($u, 64, "\0") . pack('vCCVVV', strlen($u), $type, 1, 0xFFFFFFFF, 0xFFFFFFFF, $child) . str_repeat("\0", 36) . pack('VVV', $start, $size, 0);
        };
        return "\xD0\xCF\x11\xE0\xA1\xB1\x1A\xE1" . str_repeat("\0", 16) . pack('vvvvv', 0x3E, 3, 0xFFFE, 9, 6) . str_repeat("\0", 6)
            . pack('VVVVVVVVV', 0, $fat, $n, 0, 4096, 0xFFFFFFFE, 0, 0xFFFFFFFE, 0)
            . pack('V*', ...array_pad(range($n + 1, $n + $fat), 109, 0xFFFFFFFF))
            . $book
            . $dir('Root Entry', 5, 1, 0xFFFFFFFE, 0) . $dir('Workbook', 2, 0xFFFFFFFF, 0, strlen($book)) . $dir('', 0, 0xFFFFFFFF, 0, 0) . $dir('', 0, 0xFFFFFFFF, 0, 0)
            . pack('V*', ...$next);
    }
}

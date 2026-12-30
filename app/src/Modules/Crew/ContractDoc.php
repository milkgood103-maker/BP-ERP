<?php
declare(strict_types=1);

namespace App\Modules\Crew;

/**
 * 전자계약 양식(글자) → 계약서 HTML. 화면·휴대폰·PDF 가 모두 이것 하나를 씀. DB 를 쓰지 않음
 * 양식 규칙: "# " 문서 제목(새 쪽), "## " 조 제목, "---" 새 쪽, 줄 앞 빈칸 2개마다 들여쓰기, 줄 끝 [확인] = 서명하는 사람이 하나씩 체크,
 * [갑] [을] 서명란, [계약일:이름] [서명:이름] [갑 도장], {갑상호} {갑대표} {을상호} {을대표} {계약일}
 */
class ContractDoc
{
    public const VARS = ['{갑상호}', '{갑대표}', '{을상호}', '{을대표}', '{계약일}'];
    private const CHECK = '/\s*\[확인\]\s*$/u';

    public static function original(): string
    {
        return (string)file_get_contents(__DIR__ . '/contract-form.txt');
    }

    /** 하나씩 확인할 곳의 수 */
    public static function checks(string $body): int
    {
        return count(preg_grep(self::CHECK, preg_split('/\R/u', $body)));
    }

    /** 서명 하나로 함께 서명하는 문서들의 제목 @return string[] */
    public static function titles(string $body): array
    {
        preg_match_all('/^# (.+)$/mu', $body, $m);
        return array_map(fn($t) => trim($t, " \t\r[]<>"), $m[1]);
    }

    /** 고친 양식에서 빠지면 안 되는 것 */
    public static function problem(string $body): ?string
    {
        return match (true) {
            !str_starts_with(ltrim($body), '# ') => '첫 줄은 "# "로 시작하는 문서 제목이어야 합니다.',
            !preg_match('/^\[을\]\s*$/mu', $body) => '상대방 서명란 [을] 이 없습니다.',
            !preg_match('/^\[갑\]\s*$/mu', $body) => '당사 서명란 [갑] 이 없습니다.',
            (bool)array_diff(preg_match_all('/\{[^{}\n]{1,20}\}/u', $body, $m) ? $m[0] : [], self::VARS) => '쓸 수 없는 자리표시가 있습니다. ' . implode(' ', self::VARS) . ' 만 됩니다.',
            default => null,
        };
    }

    /**
     * @param array $doc {no, on, body, a:{name,ceo,biz_no,address,seal}, b:{name,ceo,biz_no,address}}
     * @param array|null $sign 서명 뒤에만 {signature, ...}
     */
    public static function html(array $doc, ?array $sign = null, string $tail = ''): string
    {
        [$a, $b] = [$doc['a'], $doc['b']];
        $vars = array_combine(self::VARS, array_map([self::class, 'e'], [$a['name'], $a['ceo'], $b['name'], $b['ceo'], self::day($doc['on'])]));
        $text = fn(string $s) => strtr(self::e($s), $vars);
        $seal = '<span class="cd-in">(인)' . (empty($a['seal']) ? '' : '<img class="cd-seal" alt="도장" src="data:image/png;base64,' . self::e($a['seal']) . '">') . '</span>';
        $mine = '<span class="cd-in">(인)' . ($sign ? '<img class="cd-sign" alt="서명" src="data:image/png;base64,' . self::e($sign['signature']) . '">' : '<i class="cd-here">서명할 곳</i>') . '</span>';
        $row = fn(string $l, string $v) => "<div class=\"cd-row\"><b>$l</b><span>$v</span></div>";
        $biz = fn(?string $v) => preg_match('/^(\d{3})(\d\d)(\d{5})$/', (string)$v, $m) ? "$m[1]-$m[2]-$m[3]" : self::e((string)$v);
        $out = '';
        $n = 0;
        foreach (preg_split('/\R/u', $doc['body']) as $i => $line) {
            $s = trim($line);
            if ($s === '') {
                $out .= '<div class="cd-gap"></div>';
                continue;
            }
            $check = '';
            if (preg_match(self::CHECK, $s)) {
                $s = preg_replace(self::CHECK, '', $s);
                $check = $sign ? ' <span class="cd-ok">✔ 해당사항을 확인하였음</span>' : ' <label class="cd-ck"><input type="checkbox" data-check="' . $n . '"> 해당사항을 확인하였음</label>';
                $n++;
            }
            if (str_starts_with($s, '# ')) {
                $out .= '<h1' . ($out === '' ? '' : ' class="cd-new"') . '>' . $text(substr($s, 2)) . '</h1>';
            } elseif (str_starts_with($s, '## ')) {
                $out .= '<h2>' . $text(substr($s, 3)) . $check . '</h2>';
            } elseif ($s === '---') {
                $out .= '<div class="cd-new"></div>';
            } elseif ($s === '[갑]') {
                $out .= '<div class="cd-party"><b>“갑”</b>' . $row('주소', self::e($a['address'])) . $row('사업자등록번호', $biz($a['biz_no'])) . $row('상호', self::e($a['name'])) . $row('대표이사', self::e($a['ceo']) . $seal) . '</div>';
            } elseif ($s === '[을]') {
                $out .= '<div class="cd-party"><b>“을”</b>' . $row('주소', self::e($b['address'])) . $row('사업자등록번호', $biz($b['biz_no'] ?? '') ?: '-') . $row('상호', self::e($b['name'])) . $row('대표자', self::e($b['ceo']) . $mine) . '</div>';
            } elseif ($s === '[갑 도장]') {
                $out .= '<div class="cd-line cd-co">' . self::e($a['name']) . ' 대표이사 ' . self::e($a['ceo']) . $seal . '</div>';
            } elseif (preg_match('/^\[(계약일|서명):([^\]]+)\]$/u', $s, $m)) {
                $out .= '<div class="cd-line">' . self::e($m[2]) . ' : ' . ($m[1] === '계약일' ? self::e(self::day($doc['on'])) : self::e($b['ceo']) . $mine) . '</div>';
            } else {
                $deep = min(3, intdiv(strlen($line) - strlen(ltrim($line, ' ')), 2));
                [$mark, $rest] = preg_match('/^(\d{1,2}[.)]?|[가-하]\.|[-*■])\s+(.+)$/u', $s, $m) ? [$m[1], $m[2]] : ['', $s];
                $out .= "<div class=\"cd-p cd-d$deep\">" . ($mark === '' ? '' : '<span class="cd-m">' . self::e($mark) . '</span>') . '<span>' . $text($rest) . $check . '</span></div>';
            }
        }
        return '<style>' . self::CSS . "</style><div class=\"cd\">$out$tail</div>";
    }

    /** 맨 뒤에 붙는 전자서명 기록 */
    public static function record(array $doc, array $sign, string $docHash, string $signHash): string
    {
        $rows = ['문서 번호' => $doc['no'], '서명한 사람' => $doc['b']['ceo'] . ' (' . $doc['b']['name'] . ')', '계약서를 만든 때' => $doc['made_at'], '본인 확인' => $sign['verified_at'] . ' · ' . $sign['method'],
            '서명한 때' => $sign['at'], '확인한 조항' => $sign['checks'] . '곳 모두 체크', '함께 서명한 문서' => implode(', ', $sign['agreed']), '접속 주소(IP)' => $sign['ip'], '접속 기기' => $sign['ua'],
            '계약서 지문' => $docHash, '서명 지문' => $signHash];
        $out = '<h1 class="cd-new">전자서명 기록</h1><table class="cd-rec">';
        foreach ($rows as $k => $v) {
            $out .= '<tr><th>' . self::e($k) . '</th><td>' . self::e((string)$v) . '</td></tr>';
        }
        return $out . '</table><div class="cd-gap"></div><div class="cd-p"><span>지문(SHA-256)은 서명할 때의 계약서와 서명에서 계산한 값입니다. 내용이 한 글자라도 바뀌면 값이 달라집니다. 양쪽이 이 파일을 각자 보관해 주세요.</span></div>';
    }

    public static function day(string $on): string
    {
        return sprintf('%d년 %d월 %d일', ...array_map('intval', explode('-', $on)));
    }

    private static function e(string $s): string
    {
        return htmlspecialchars($s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    }

    private const CSS = '.cd{color:#111;font-size:14px;line-height:1.75;word-break:keep-all;overflow-wrap:anywhere;background:#fff}.cd h1{font-size:22px;text-align:center;margin:8px 0 18px;line-height:1.4}.cd h1.cd-new{margin-top:48px}.cd h2{font-size:15px;margin:6px 0 4px;line-height:1.6}.cd-gap{height:12px}.cd-p{display:flex;gap:6px;margin:0 0 4px}.cd-p>span:last-child{flex:1;min-width:0}.cd-m{flex:none;min-width:20px}.cd-d1{padding-left:22px}.cd-d2{padding-left:44px}.cd-d3{padding-left:66px}'
        . '.cd-ck{display:inline-flex;align-items:center;gap:6px;color:#C2410C;font-weight:700;font-size:13px;padding:6px 10px;margin:2px 0;border:1px solid #F9D7BD;border-radius:8px;background:#FFF7F0;cursor:pointer;vertical-align:middle}.cd-ck input{width:20px;height:20px;margin:0}.cd-ok{color:#D92D20;font-weight:700;font-size:12px;white-space:nowrap}'
        . '.cd-party{margin:14px 0 26px}.cd-row{display:flex;gap:10px;margin-top:4px}.cd-row b{flex:none;width:112px}.cd-row span{min-width:0}.cd-line{margin:18px 0;text-align:center}.cd-co{font-size:16px;font-weight:700;margin-top:26px}'
        . '.cd-in{position:relative;display:inline-block;margin-left:18px;min-width:110px;min-height:28px;text-align:left}.cd-seal{position:absolute;left:-20px;top:-26px;width:72px;height:72px;object-fit:contain}.cd-sign{position:absolute;left:-14px;top:-20px;width:130px;height:60px;object-fit:contain}.cd-here{margin-left:6px;color:#98A2B3;font-size:12px;font-style:normal}'
        . '.cd-rec{width:100%;border-collapse:collapse;font-size:13px}.cd-rec th,.cd-rec td{border:1px solid #D0D5DD;padding:8px 10px;text-align:left;vertical-align:top;word-break:break-all}.cd-rec th{width:130px;background:#F8F9FB;word-break:keep-all}';
}

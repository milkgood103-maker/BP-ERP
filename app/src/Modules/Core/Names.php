<?php
declare(strict_types=1);

namespace App\Modules\Core;

use App\Core\Db;
use App\Core\HttpException;
use App\Modules\Settlement\Calc;

/**
 * 적어 넣은 이름이 등록된 이름인지 (12-31 사용자: 매칭이 안 되면 등록이 안 되게).
 * 띄어쓰기·대소문자·(주)만 다르면 등록된 약칭으로 맞춰 주고, 아니면 어느 칸의 어떤 이름인지 알리고 막음.
 * 이미 저장된 이름($was)은 다른 칸을 고칠 때 막지 않음. 견적·계약·정산은 약칭 글자로 이어지므로 저절로 고치지도 않음
 */
class Names
{
    /** @var array<string, string>|null 비교용 글자 → 약칭 */
    private static ?array $partners = null;

    /** @param string|string[]|null $was 이미 저장되어 있던 이름 @param string[] $also 거래처 말고도 받는 이름 (계약에 이미 적힌 업체 등) */
    public static function partner(?string $v, string $field, string $label, $was = null, array $also = []): ?string
    {
        if ($v === null || $v === '' || in_array($v, (array)$was, true)) {
            return $v;
        }
        return self::find($v, $also) ?? throw HttpException::validation([$field => "$label: \"$v\"은(는) 등록된 거래처가 아닙니다. 이름을 고치거나 거래처 관리에 먼저 등록해 주세요."]);
    }

    /** 센터 등록의 센터와 근무지·비품 센터 @param string|string[]|null $was */
    public static function center(?string $v, string $field, string $label, $was = null): ?string
    {
        if ($v === null || $v === '' || in_array($v, (array)$was, true)) {
            return $v;
        }
        foreach (array_merge(CenterController::labels(true), array_column(Db::all('SELECT DISTINCT name FROM centers'), 'name'), \App\Modules\Profit\ProfitController::centers()) as $n) {
            if (Calc::squash($n) === Calc::squash($v)) {
                return $n;
            }
        }
        throw HttpException::validation([$field => "$label: \"$v\"은(는) 등록된 센터가 아닙니다. 이름을 고치거나 센터 등록에 먼저 등록해 주세요."]);
    }

    /** 등록된 약칭. 상호명으로 적어도 한 곳으로 정해지면 찾음. 없으면 null @param string[] $also */
    public static function find(string $v, array $also = []): ?string
    {
        $key = Calc::plain($v);
        if (isset(self::all()[$key])) {
            return self::all()[$key];
        }
        foreach ($also as $n) {
            if (Calc::plain($n) === $key) {
                return $n;
            }
        }
        return null;
    }

    /** @return array<string, string> */
    private static function all(): array
    {
        if (self::$partners === null) {
            $short = $full = [];
            foreach (Db::all("SELECT name, COALESCE(NULLIF(short_name, ''), name) AS alias FROM partners ORDER BY status = 'active' DESC, id") as $p) {
                $short[Calc::plain($p['alias'])] ??= $p['alias'];
                $full[Calc::plain($p['name'])][$p['alias']] = true;
            }
            foreach ($full as $k => $list) {
                if (count($list) === 1) { // 상호명 하나를 약칭 여럿으로 나눈 거래처는 약칭으로 적게
                    $short[$k] ??= (string)array_key_first($list);
                }
            }
            self::$partners = $short;
        }
        return self::$partners;
    }

    /**
     * 이미 저장된 이름 가운데 거래처와 맞지 않는 것 (고치지 않고 보여 주기만). 볼 권한이 있는 메뉴만
     * @return array<int, array{place:string,label:string,name:string,cnt:int,link:string}>
     */
    public static function unmatched(): array
    {
        $can = fn(string $k) => \App\Core\Auth::can($k);
        $out = [];
        $add = function (string $place, string $label, array $rows, callable $link) use (&$out) {
            foreach ($rows as $r) {
                if (trim((string)$r['n']) !== '' && self::find((string)$r['n']) === null) {
                    $out[] = ['place' => $place, 'label' => $label, 'name' => (string)$r['n'], 'of' => (string)($r['o'] ?? ''), 'cnt' => (int)($r['c'] ?? 1), 'link' => $link($r)];
                }
            }
        };
        if ($can('contract.view')) {
            $to = fn($r) => '#/contracts/' . $r['id'];
            foreach (['customer_name' => '고객사', 'contract_name' => '계약사'] as $col => $l) {
                $add('계약', $l, Db::all("SELECT id, $col AS n, customer_name AS o FROM contracts ORDER BY id DESC"), $to);
            }
            for ($i = 1; $i <= \App\Modules\Contract\ContractController::TIERS; $i++) {
                $add('계약', "{$i}차 협력사", Db::all("SELECT c.id, s.tier{$i}_name AS n, c.customer_name AS o, COUNT(*) AS c FROM contract_sections s JOIN contracts c ON c.id = s.contract_id WHERE s.tier{$i}_name IS NOT NULL GROUP BY c.id, s.tier{$i}_name, c.customer_name ORDER BY c.id DESC"), $to);
            }
        }
        if ($can('quote.view')) {
            foreach (['customer_name' => '고객사', 'contract_name' => '계약사'] as $col => $l) {
                $add('견적', $l, Db::all("SELECT id, $col AS n, title AS o FROM quotes ORDER BY id DESC"), fn($r) => '#/quotes/' . $r['id']);
            }
        }
        if ($can('quote.cost')) {
            $add('협력사 견적', '협력사', Db::all('SELECT id, vendor_name AS n, title AS o FROM vendor_quotes ORDER BY id DESC'), fn($r) => '#/vendor-quotes/' . $r['id']);
        }
        if ($can('settle.view') && $can('contract.cost')) {
            $add('정산 검증', '청구 협력사', Db::all("SELECT MAX(id) AS id, partner_name AS n, COUNT(*) AS c FROM partner_settlements WHERE partner_name NOT LIKE '%, %' GROUP BY partner_name"), fn($r) => '#/partner-settlements/' . $r['id']);
            $add('택배·수송 정산서', '업체', Db::all('SELECT MAX(id) AS id, carrier_name AS n, COUNT(*) AS c FROM carrier_bills GROUP BY carrier_name'), fn($r) => '#/carrier-bills/' . $r['id']);
            $add('추가 정산', '고객사', Db::all('SELECT customer_name AS n, COUNT(*) AS c FROM settlement_extras GROUP BY customer_name'), fn($r) => '#/settlement-extras');
            $add('추가 정산', '업체', Db::all('SELECT party_name AS n, COUNT(*) AS c FROM settlement_extras GROUP BY party_name'), fn($r) => '#/settlement-extras');
        }
        if ($can('inout.view')) {
            $add('입출고', '고객사', Db::all('SELECT customer_name AS n, COUNT(*) AS c FROM inouts WHERE customer_name IS NOT NULL GROUP BY customer_name'), fn($r) => '#/inouts');
        }
        return $out;
    }
}

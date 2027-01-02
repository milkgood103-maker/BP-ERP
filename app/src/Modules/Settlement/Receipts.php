<?php
declare(strict_types=1);

namespace App\Modules\Settlement;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Request;
use App\Modules\Quote\QuoteController;

/**
 * 영수증 묶음 (2027-01-02 사용자): 추가 정산 한 건(모든 단계)이나 직접 적은 기타 정산 한 줄에 하나. 정산서와 함께 나감.
 *  - 추가 정산에서 온 기타 정산은 추가 정산의 묶음을 그대로 봄. 그래서 정산한 뒤에 직원이 붙인 것도 정산서에 나옴
 *  - 정산 담당(settle.view + contract.cost)은 모두 보고, 등록만 하는 직원(extra.write)은 본인 건만. 마감한 달은 바꿀 수 없음
 *  - 새로 적는 건은 묶음을 먼저 만들고 저장할 때 번호를 넣음. 저장하지 않아 어디에도 안 쓰인 묶음은 30일 뒤 지움
 */
final class Receipts
{
    private const KEEP_DAYS = 30;

    /** 묶음 만들기 {extra} 추가 정산 건 | {row} 기타 정산 줄 | {} 아직 저장 전. 이미 있으면 그것 */
    public function open(Request $req): array
    {
        self::ready();
        $in = $req->input();
        $extra = (int)($in['extra'] ?? 0);
        $row = (int)($in['row'] ?? 0);
        $row ? self::needStaff(true) : (self::staff(true) || Auth::require('extra.write'));
        self::sweep();
        return ['id' => Db::transaction(function () use ($extra, $row): int {
            if ($row) {
                $r = Db::one("SELECT r.id, r.data, r.customer_name, s.ym FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id WHERE r.id = ? AND r.section = 'etc' FOR UPDATE", [$row]) ?? throw new HttpException(404, '이미 지운 기타 정산 항목입니다. 화면을 새로 고쳐 주세요.');
                Closing::assertOpen($r['ym'], $r['customer_name']);
                $data = json_decode($r['data'], true) ?: [];
                if (empty($data['from_extras'])) {
                    if (empty($data['box'])) {
                        $data['box'] = self::make();
                        Db::query('UPDATE partner_settlement_rows SET data = ? WHERE id = ?', [json_encode((object)$data, JSON_UNESCAPED_UNICODE), $r['id']]);
                    }
                    return (int)$data['box'];
                }
                $extra = (int)$data['from_extras'][0];
            }
            if (!$extra) {
                return self::make();
            }
            $e = Db::one('SELECT * FROM settlement_extras WHERE id = ? FOR UPDATE', [$extra]);
            if (!$e || !(self::staff(true) || (int)$e['created_by'] === Auth::id())) {
                throw new HttpException(404, '이미 삭제했거나 고친 건입니다. 화면을 새로 고쳐 주세요.');
            }
            Closing::assertOpen($e['ym'], $e['customer_name']);
            if ($e['receipt_box'] === null) {
                $e['receipt_box'] = self::make();
                [$where, $arg] = $e['chain_id'] !== null ? ['chain_id = ?', $e['chain_id']] : ($e['fault_id'] !== null ? ['fault_id = ?', $e['fault_id']] : ['id = ?', $e['id']]); // 귀책은 고객사 줄과 협력사 줄이 한 건
                Db::query("UPDATE settlement_extras SET receipt_box = ? WHERE $where", [$e['receipt_box'], $arg]);
                Audit::log('settlement', 'extra', (int)$e['id'], 'receipt', ['box' => $e['receipt_box']]);
            }
            return (int)$e['receipt_box'];
        })];
    }

    public function files(Request $req): array
    {
        return self::view($req->id());
    }

    public function add(Request $req): array
    {
        $box = $req->id();
        self::change($box);
        ReceiptFiles::upload($box, $req->files('files') ?: throw HttpException::validation(['files' => '올릴 영수증을 골라 주세요.']), $req->get('thumb'), (bool)$req->get('doc'));
        return self::view($box);
    }

    public function zip(Request $req): void
    {
        self::see($req->id());
        $ids = (string)$req->query('ids', '');
        ReceiptFiles::sendZip($req->id(), '영수증', $ids === '' ? null : array_map('intval', explode(',', $ids)));
    }

    public function file(Request $req): void
    {
        $p = ReceiptFiles::one($req->id());
        self::see((int)$p['box_id']);
        ReceiptFiles::send($p);
    }

    public function destroy(Request $req): array
    {
        self::change((int)ReceiptFiles::one($req->id())['box_id']);
        return self::view(ReceiptFiles::delete($req->id()));
    }

    /** 정산서와 함께 내보낼 파일을 한 번에 ?files=1,2 (카페24가 접속이 몰리면 막으므로 접속 한 번에) */
    public function bundle(Request $req): void
    {
        self::ready();
        self::needStaff();
        $ids = array_values(array_unique(array_filter(array_map('intval', explode(',', (string)$req->query('files', ''))))));
        if (!$ids || count($ids) > 300) {
            throw HttpException::validation(['files' => $ids ? '영수증은 한 번에 300개까지 내보낼 수 있습니다.' : '내보낼 영수증이 없습니다.']);
        }
        $rows = Db::all('SELECT * FROM settlement_receipts WHERE id IN (' . implode(',', $ids) . ') ORDER BY id');
        if (count($rows) !== count($ids) || array_filter($rows, fn($p) => !ReceiptFiles::there($p))) {
            throw new HttpException(404, '영수증 가운데 지워진 것이 있습니다. 화면을 새로 고쳐 주세요.');
        }
        ReceiptFiles::bundle($rows);
    }

    /**
     * 정산서 하나에 딸린 영수증: 이 공급자가 받는 기타 정산 항목마다 한 줄. 영수증이 없는 항목도 보냄(화면에서 붙일 수 있게)
     * @return array<array{key:string,row:?int,extra:?int,item:string,date:?string,box:?int,on:bool,files:array}>
     */
    public static function forDoc(string $ym, string $customer, string $party, string $role): array
    {
        $out = [];
        $plain = Calc::plain($party);
        try {
            $boxes = array_column(Db::all('SELECT id, receipt_box FROM settlement_extras WHERE receipt_box IS NOT NULL'), 'receipt_box', 'id');
        } catch (\PDOException $e) {
            return []; // 200 전에도 정산서는 열리게
        }
        foreach (Db::all("SELECT r.id, r.data, r.calc FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id WHERE s.ym = ? AND s.status = 'confirmed' AND r.section = 'etc' AND r.customer_name = ? AND COALESCE(r.resolve_as, '') <> 'exclude' ORDER BY s.id, r.sort, r.id", [$ym, $customer]) as $r) {
            $data = json_decode((string)$r['data'], true) ?: [];
            $mine = array_filter((json_decode((string)$r['calc'], true) ?: [])['levels'] ?? [], fn($l) => Calc::plain((string)$l['name']) === $plain && ($l['level'] === 0) === ($role === 'customer') && !isset($l['free']));
            if (!$mine) {
                continue;
            }
            $box = $data['box'] ?? null;
            foreach ($data['from_extras'] ?? [] as $n) {
                $box ??= $boxes[$n] ?? null;
            }
            $out[] = ['key' => "r{$r['id']}", 'row' => (int)$r['id'], 'extra' => null, 'item' => (string)($data['item'] ?? '기타'), 'date' => $data['date'] ?? null, 'box' => $box === null ? null : (int)$box, 'on' => $role === 'customer' && empty($data['no_receipt'])];
        }
        foreach (Db::all('SELECT e.id, e.item, e.item_date, e.receipt_box FROM settlement_doc_lines l JOIN settlement_extras e ON e.line_id = l.id WHERE l.ym = ? AND l.customer_name = ? AND l.party_name = ? AND l.party_role = ? ORDER BY l.id', [$ym, $customer, $party, $role]) as $e) {
            $out[] = ['key' => "e{$e['id']}", 'row' => null, 'extra' => (int)$e['id'], 'item' => $e['item'], 'date' => $e['item_date'], 'box' => $e['receipt_box'] === null ? null : (int)$e['receipt_box'], 'on' => $role === 'customer'];
        }
        $files = self::of(array_filter(array_column($out, 'box')));
        return array_map(fn($x) => $x + ['files' => $files[$x['box']] ?? []], $out);
    }

    /** 묶음마다 파일 이름들 @param int[] $boxes @return array<int,array> */
    private static function of(array $boxes): array
    {
        $out = [];
        foreach ($boxes ? Db::all('SELECT id, box_id, name, mime, size_bytes, thumb FROM settlement_receipts WHERE box_id IN (' . implode(',', array_map('intval', array_unique($boxes))) . ') ORDER BY id') : [] as $p) {
            $out[(int)$p['box_id']][] = ['id' => (int)$p['id'], 'name' => $p['name'], 'size' => (int)$p['size_bytes'], 'thumb' => $p['thumb']];
        }
        return $out;
    }

    /** 묶음마다 영수증 개수 @return array<int,int> */
    public static function counts(): array
    {
        return array_map('intval', array_column(Db::all('SELECT box_id, COUNT(*) AS n FROM settlement_receipts GROUP BY box_id'), 'n', 'box_id'));
    }

    /** 새로 적은 건에 넣을 묶음 번호. 본인이 만들었고 아직 다른 건에 쓰지 않은 것만 (담당자가 만든 것도 같음) */
    public static function claim(mixed $box): ?int
    {
        $box = is_numeric($box) ? (int)$box : 0;
        if ($box < 1) {
            return null;
        }
        $there = Db::value('SELECT id FROM settlement_receipt_boxes WHERE id = ? AND created_by = ?', [$box, Auth::id()]);
        if (!$there || Db::value('SELECT id FROM settlement_extras WHERE receipt_box = ? LIMIT 1', [$box]) || isset(self::inRows()[$box])) {
            throw new HttpException(409, '붙인 영수증을 찾을 수 없습니다. 화면을 새로 고쳐 다시 붙여 주세요.');
        }
        return $box;
    }

    public static function exists(int $box): bool
    {
        return (bool)Db::value('SELECT id FROM settlement_receipt_boxes WHERE id = ?', [$box]);
    }

    public static function staff(bool $edit = false): bool
    {
        return Auth::can($edit ? 'settle.edit' : 'settle.view') && Auth::can('contract.cost');
    }

    private static function needStaff(bool $edit = false): void
    {
        QuoteController::internal();
        Auth::require($edit ? 'settle.edit' : 'settle.view');
        Auth::require('contract.cost');
    }

    private static function make(): int
    {
        return Db::insert('settlement_receipt_boxes', ['created_by' => Auth::id()]);
    }

    private static function view(int $box): array
    {
        self::see($box);
        $out = ReceiptFiles::list($box);
        $out['edits'] = self::blocked($box) === null;
        return $out;
    }

    /** 이 묶음을 볼 수 있는지 */
    private static function see(int $box): void
    {
        QuoteController::internal();
        self::ready();
        $b = Db::one('SELECT * FROM settlement_receipt_boxes WHERE id = ?', [$box]);
        $mine = fn() => Auth::can('extra.write') && (($e = Db::one('SELECT created_by FROM settlement_extras WHERE receipt_box = ? LIMIT 1', [$box])) ? (int)$e['created_by'] === Auth::id() : (int)$b['created_by'] === Auth::id() && !isset(self::inRows()[$box]));
        if (!$b || !(self::staff() || $mine())) {
            throw new HttpException(404, '없는 영수증이거나 볼 수 없는 건입니다.');
        }
    }

    private static function change(int $box): void
    {
        self::see($box);
        if ($why = self::blocked($box)) {
            throw new HttpException(409, $why);
        }
    }

    /** 바꿀 수 없는 까닭. 등록만 하는 직원은 담당자가 확정하기 전까지 */
    private static function blocked(int $box): ?string
    {
        $staff = self::staff(true);
        if (!$staff && !Auth::can('extra.write')) {
            return '영수증을 붙이거나 지울 권한이 없습니다.';
        }
        $in = self::inRows()[$box] ?? null;
        $done = ExtraController::used();
        foreach (Db::all('SELECT id, ym, customer_name FROM settlement_extras WHERE receipt_box = ?', [$box]) as $e) {
            $in = ['ym' => $e['ym'], 'customer' => $e['customer_name'], 'status' => $done[$e['id']]['status'] ?? null];
        }
        if ($in && isset(Closing::of($in['ym'])[Calc::plain($in['customer'])])) {
            return '마감한 정산이라 영수증을 바꿀 수 없습니다. 정산 진행에서 마감을 먼저 해제해 주세요.';
        }
        return !$staff && $in && $in['status'] === 'confirmed' ? '담당자가 정산을 확정한 건입니다. 바꿀 영수증은 담당자에게 알려 주세요.' : null;
    }

    /** 직접 적은 기타 정산 줄에 쓰인 묶음 @return array<int,array{ym:string,customer:string,status:string}> */
    private static function inRows(): array
    {
        $out = [];
        foreach (Db::all("SELECT r.data, r.customer_name, s.ym, s.status FROM partner_settlement_rows r JOIN partner_settlements s ON s.id = r.settlement_id WHERE r.section = 'etc' AND r.data LIKE '%\"box\":%'") as $r) {
            if ($n = (int)((json_decode($r['data'], true) ?: [])['box'] ?? 0)) {
                $out[$n] = ['ym' => $r['ym'], 'customer' => $r['customer_name'], 'status' => $r['status']];
            }
        }
        return $out;
    }

    /** 저장하지 않았거나 건을 지워 어디에도 안 쓰이는 묶음 지우기 */
    private static function sweep(): void
    {
        $old = Db::all('SELECT b.id FROM settlement_receipt_boxes b WHERE b.created_at < ? AND NOT EXISTS (SELECT 1 FROM settlement_extras e WHERE e.receipt_box = b.id) LIMIT 50', [date('Y-m-d H:i:s', strtotime('-' . self::KEEP_DAYS . ' days'))]);
        $used = $old ? self::inRows() : [];
        foreach ($old as $b) {
            if (!isset($used[(int)$b['id']])) {
                $files = Db::all('SELECT stored_name FROM settlement_receipts WHERE box_id = ?', [$b['id']]);
                Db::query('DELETE FROM settlement_receipts WHERE box_id = ?', [$b['id']]);
                Db::query('DELETE FROM settlement_receipt_boxes WHERE id = ?', [$b['id']]);
                ReceiptFiles::drop($files);
            }
        }
    }

    private static function ready(): void
    {
        ExtraController::ready();
    }
}

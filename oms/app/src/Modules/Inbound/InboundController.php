<?php
declare(strict_types=1);

namespace App\Modules\Inbound;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Input;
use App\Core\Request;
use App\Modules\Base\CenterController;
use App\Modules\Base\ChoiceController;
use App\Modules\Base\CompanyController;
use App\Modules\Base\UploadController;
use App\Modules\Stock\Ledger;

/**
 * 입고 등록 → 확정. 재고는 확정할 때만 들어가고, 확정과 취소는 품목(줄)마다 함.
 * 확정한 줄이 하나라도 있는 전표는 고치거나 지울 수 없고, 먼저 확정을 취소해야 함
 */
class InboundController
{
    public function lines(Request $req): array
    {
        $where = ['1 = 1'];
        $args = [];
        foreach (['from' => 'b.due_date >= ?', 'to' => 'b.due_date <= ?'] as $k => $sql) {
            if (($v = (string)$req->query($k, '')) !== '') {
                $where[] = $sql;
                $args[] = self::date($v, $k);
            }
        }
        if ($c = (int)$req->query('company_id', 0)) {
            $where[] = 'b.company_id = ?';
            $args[] = $c;
        }
        if (($t = Auth::centerScope()) !== null || ($t = (int)$req->query('center_id', 0))) {
            $where[] = 'b.center_id = ?';
            $args[] = $t;
        }
        if ($q = trim((string)$req->query('q', ''))) {
            $where[] = '(i.name LIKE ? OR i.code LIKE ? OR b.slip_no LIKE ?)';
            $like = '%' . addcslashes($q, '%_\\') . '%';
            array_push($args, $like, $like, $like);
        }
        if ($s = $req->query('status')) {
            $where[] = $s === 'confirmed' ? 'l.confirmed_at IS NOT NULL' : 'l.confirmed_at IS NULL';
        }
        $rows = Db::all(
            "SELECT l.id, l.inbound_id, l.item_id, l.stock_kind, l.qty, l.good_qty, l.bad_qty, l.expires_on, l.confirmed_at, v.name AS confirmed_by_name,
                    b.slip_no, b.reg_date, b.due_date, b.method, b.unit, b.note_customer, b.note_internal, b.note_charge,
                    i.code, i.name, i.barcode, i.pallet_qty, c.name AS company_name, t.name AS center_name, o.name AS operator_name,
                    (SELECT COUNT(*) FROM uploads f WHERE f.owner = 'inbound' AND f.owner_id = b.id) AS file_count,
                    (SELECT COUNT(*) FROM inbound_charges x WHERE x.inbound_id = b.id) AS charge_count
             FROM inbound_lines l JOIN inbounds b ON b.id = l.inbound_id JOIN items i ON i.id = l.item_id
             JOIN companies c ON c.id = b.company_id JOIN centers t ON t.id = b.center_id LEFT JOIN companies o ON o.id = t.operator_id
             LEFT JOIN users v ON v.id = l.confirmed_by
             WHERE " . implode(' AND ', $where) . ' ORDER BY b.due_date DESC, b.id DESC, l.id LIMIT 1001',
            $args
        );
        return ['rows' => array_slice($rows, 0, 1000), 'more' => count($rows) > 1000];
    }

    public function show(Request $req): array
    {
        $b = self::find($req->id());
        $id = (int)$b['id'];
        return ['inbound' => $b + [
            'lines' => Db::all('SELECT l.*, i.code, i.name FROM inbound_lines l JOIN items i ON i.id = l.item_id WHERE l.inbound_id = ? ORDER BY l.id', [$id]),
            'pallets' => Db::all('SELECT type, qty FROM inbound_pallets WHERE inbound_id = ? ORDER BY id', [$id]),
            'charges' => Db::all('SELECT name, grade, qty FROM inbound_charges WHERE inbound_id = ? ORDER BY id', [$id]),
            'files' => UploadController::listFor('inbound', $id),
        ]];
    }

    public function store(Request $req): array
    {
        [$head, $parts] = $this->read($req->input(), null);
        $id = Db::transaction(function () use ($head, $parts) {
            $id = Db::insert('inbounds', $head + ['slip_no' => $this->nextNo(), 'reg_date' => date('Y-m-d'), 'created_by' => Auth::id()]);
            $this->saveParts($id, $parts);
            return $id;
        });
        Audit::log('inbound', 'inbound', $id, 'create', $head + ['lines' => count($parts['lines'])]);
        return ['id' => $id, 'slip_no' => Db::value('SELECT slip_no FROM inbounds WHERE id = ?', [$id])];
    }

    public function update(Request $req): array
    {
        $old = self::find($req->id());
        [$head, $parts] = $this->read($req->input(), $old);
        Db::transaction(function () use ($old, $head, $parts) {
            $this->lockOpen((int)$old['id']);
            Db::update('inbounds', $head, (int)$old['id']);
            foreach (['inbound_lines', 'inbound_pallets', 'inbound_charges'] as $t) {
                Db::query("DELETE FROM $t WHERE inbound_id = ?", [$old['id']]);
            }
            $this->saveParts((int)$old['id'], $parts);
        });
        Audit::log('inbound', 'inbound', (int)$old['id'], 'update', Audit::diff($old, $head) + ['lines' => count($parts['lines'])]);
        return ['id' => (int)$old['id'], 'slip_no' => $old['slip_no']];
    }

    public function destroy(Request $req): array
    {
        $old = self::find($req->id());
        Db::transaction(function () use ($old) {
            $this->lockOpen((int)$old['id']);
            Db::query('DELETE FROM inbounds WHERE id = ?', [$old['id']]);
        });
        UploadController::removeAll('inbound', (int)$old['id']);
        Audit::log('inbound', 'inbound', (int)$old['id'], 'delete', ['slip_no' => $old['slip_no']]);
        return ['ok' => true];
    }

    /** 고른 줄 확정: [{id, good_qty, bad_qty}] */
    public function confirm(Request $req): array
    {
        $want = [];
        foreach ((array)$req->get('lines', []) as $r) {
            $id = (int)($r['id'] ?? 0);
            foreach (['good_qty' => '확정 수량', 'bad_qty' => '불량 수량'] as $k => $label) {
                if (!preg_match('/^\d{1,8}$/', str_replace(',', '', trim((string)($r[$k] ?? ''))))) {
                    throw HttpException::validation(['lines' => "{$label}을 0 이상의 숫자로 적어 주세요."]);
                }
            }
            $want[$id] = [(int)str_replace(',', '', (string)$r['good_qty']), (int)str_replace(',', '', (string)$r['bad_qty'])];
        }
        $n = Db::transaction(function () use ($want) {
            foreach ($this->lockLines(array_keys($want)) as $l) {
                if ($l['confirmed_at'] !== null) {
                    throw new HttpException(409, "{$l['slip_no']} {$l['name']}: 이미 확정했습니다. 목록을 다시 조회해 주세요.");
                }
                [$good, $bad] = $want[(int)$l['id']];
                Db::query('UPDATE inbound_lines SET good_qty = ?, bad_qty = ?, confirmed_at = NOW(), confirmed_by = ? WHERE id = ?', [$good, $bad, Auth::id(), $l['id']]);
                Ledger::move((int)$l['center_id'], (int)$l['item_id'], $l['stock_kind'], $good, $bad, 'inbound', $l['slip_no'], (int)$l['id']);
                Audit::log('inbound', 'inbound_line', (int)$l['id'], 'confirm', ['slip_no' => $l['slip_no'], 'qty' => (int)$l['qty'], 'good' => $good, 'bad' => $bad]);
            }
            return count($want);
        });
        return ['count' => $n];
    }

    /** 확정 취소: 들어갔던 재고를 다시 뺌. 적었던 확정 수량은 다시 확정할 때 보이게 남김 */
    public function cancel(Request $req): array
    {
        $ids = array_values(array_unique(array_map('intval', (array)$req->get('ids', []))));
        Db::transaction(function () use ($ids) {
            foreach ($this->lockLines($ids) as $l) {
                if ($l['confirmed_at'] === null) {
                    throw new HttpException(409, "{$l['slip_no']} {$l['name']}: 확정하지 않은 줄입니다.");
                }
                Ledger::move((int)$l['center_id'], (int)$l['item_id'], $l['stock_kind'], -(int)$l['good_qty'], -(int)$l['bad_qty'], 'inbound_cancel', $l['slip_no'], (int)$l['id']);
                Db::query('UPDATE inbound_lines SET confirmed_at = NULL, confirmed_by = NULL WHERE id = ?', [$l['id']]);
                Audit::log('inbound', 'inbound_line', (int)$l['id'], 'cancel', ['slip_no' => $l['slip_no'], 'good' => (int)$l['good_qty'], 'bad' => (int)$l['bad_qty']]);
            }
        });
        return ['count' => count($ids)];
    }

    public static function find(int $id): array
    {
        $own = Auth::centerScope();
        return Db::one(
            'SELECT b.*, c.name AS company_name, t.name AS center_name, t.contact_name AS center_contact, u.name AS created_by_name
             FROM inbounds b JOIN companies c ON c.id = b.company_id JOIN centers t ON t.id = b.center_id LEFT JOIN users u ON u.id = b.created_by
             WHERE b.id = ?' . ($own !== null ? ' AND b.center_id = ' . $own : ''),
            [$id]
        ) ?? throw new HttpException(404, '없는 입고 전표입니다.');
    }

    /** 확정·취소할 줄을 잠금. 여러 사람이 동시에 눌러도 재고는 한 번만 바뀜 */
    private function lockLines(array $ids): array
    {
        if (!$ids || count($ids) > 500) {
            throw HttpException::validation(['lines' => '줄을 골라 주세요. 한 번에 500줄까지 됩니다.']);
        }
        // 품목 순서로 처리해 동시에 확정해도 서로 기다리다 멈추지 않게 함
        $rows = Db::all(
            'SELECT l.*, b.slip_no, b.center_id, i.name FROM inbound_lines l JOIN inbounds b ON b.id = l.inbound_id JOIN items i ON i.id = l.item_id
             WHERE l.id IN (' . implode(',', array_map('intval', $ids)) . ') ORDER BY b.center_id, l.item_id, l.stock_kind, l.id FOR UPDATE'
        );
        $own = Auth::centerScope();
        if (count($rows) !== count($ids) || ($own !== null && array_filter($rows, fn($r) => (int)$r['center_id'] !== $own))) {
            throw new HttpException(404, '없는 줄이 있습니다. 목록을 다시 조회해 주세요.');
        }
        return $rows;
    }

    private function lockOpen(int $id): void
    {
        $rows = Db::all('SELECT confirmed_at FROM inbound_lines WHERE inbound_id = ? FOR UPDATE', [$id]);
        if (array_filter($rows, fn($r) => $r['confirmed_at'] !== null)) {
            throw new HttpException(409, '확정한 품목이 있는 전표입니다. 확정을 먼저 취소해 주세요.');
        }
    }

    /** IN261223-001. 같은 날 번호가 겹치지 않게 그날 번호를 잠그고 다음 번호를 씀 */
    private function nextNo(): string
    {
        $head = 'IN' . date('ymd') . '-';
        if (!Db::value('SELECT GET_LOCK(?, 5)', [$lock = config('table_prefix') . 'inbound_no'])) {
            throw new HttpException(503, '잠시 뒤 다시 해 주세요.');
        }
        register_shutdown_function(static fn() => Db::value('SELECT RELEASE_LOCK(?)', [$lock]));
        $last = Db::value('SELECT MAX(CAST(SUBSTRING(slip_no, 10) AS UNSIGNED)) FROM inbounds WHERE slip_no LIKE ?', [$head . '%']);
        return $head . str_pad((string)((int)$last + 1), 3, '0', STR_PAD_LEFT);
    }

    private function saveParts(int $id, array $parts): void
    {
        foreach (['lines' => 'inbound_lines', 'pallets' => 'inbound_pallets', 'charges' => 'inbound_charges'] as $k => $table) {
            foreach ($parts[$k] as $r) {
                Db::insert($table, ['inbound_id' => $id] + $r);
            }
        }
    }

    private function read(array $in, ?array $old): array
    {
        $head = ['company_id' => Input::int($in, 'company_id'), 'center_id' => Input::int($in, 'center_id'), 'due_date' => self::date((string)($in['due_date'] ?? ''), 'due_date'),
            'method' => Input::str($in, 'method', 50), 'unit' => Input::str($in, 'unit', 50), 'pallet_supplier_id' => Input::int($in, 'pallet_supplier_id'),
            'note_customer' => Input::str($in, 'note_customer', 500), 'note_internal' => Input::str($in, 'note_internal', 500), 'note_charge' => Input::str($in, 'note_charge', 500)];
        $err = [];
        if ($head['company_id'] !== (int)($old['company_id'] ?? 0) && !CompanyController::exists($head['company_id'], 'customer')) {
            $err['company_id'] = '고객사를 고르세요.';
        }
        if ($head['center_id'] !== (int)($old['center_id'] ?? 0)) {
            CenterController::requireStockCenter($head['center_id']);
        }
        if ($head['pallet_supplier_id'] !== null && $head['pallet_supplier_id'] !== (int)($old['pallet_supplier_id'] ?? 0) && !CompanyController::exists($head['pallet_supplier_id'], 'partner')) {
            $err['pallet_supplier_id'] = '파레트 공급사는 등록한 협력사에서 고르세요.';
        }
        foreach (['method' => 'in_method', 'unit' => 'in_unit'] as $k => $kind) {
            if (!ChoiceController::check($kind, $head[$k], $old[$k] ?? null)) {
                $err[$k] = '목록에서 골라 주세요.';
            }
        }
        $kinds = array_column(Db::all("SELECT name FROM choices WHERE kind = 'stock_kind'"), 'name');
        $lines = [];
        foreach (array_values((array)($in['lines'] ?? [])) as $n => $r) {
            $no = $n + 1;
            $item = Db::one('SELECT id FROM items WHERE id = ? AND company_id = ?', [(int)($r['item_id'] ?? 0), $head['company_id']]);
            $qty = str_replace(',', '', trim((string)($r['qty'] ?? '')));
            $kind = Input::str((array)$r, 'stock_kind', 50);
            if (!$item) {
                $err['lines'] = "품목 {$no}번째 줄: 이 고객사의 품목을 고르세요.";
            } elseif (!preg_match('/^\d{1,8}$/', $qty) || (int)$qty < 1) {
                $err['lines'] = "품목 {$no}번째 줄: 수량을 1 이상으로 적어 주세요.";
            } elseif (!in_array($kind, $kinds, true)) {
                $err['lines'] = "품목 {$no}번째 줄: 재고 구분을 고르세요.";
            }
            if (isset($err['lines'])) {
                break;
            }
            $exp = (string)($r['expires_on'] ?? '');
            $lines[] = ['item_id' => (int)$item['id'], 'stock_kind' => $kind, 'qty' => (int)$qty, 'expires_on' => $exp === '' ? null : self::date($exp, 'lines')];
        }
        if (!$lines && !isset($err['lines'])) {
            $err['lines'] = '입고할 품목을 한 줄 이상 넣어 주세요.';
        }
        $pallets = [];
        foreach ((array)($in['pallets'] ?? []) as $r) {
            $type = Input::str((array)$r, 'type', 50);
            $qty = Input::int((array)$r, 'qty') ?? 0;
            if ($type === null && $qty === 0) {
                continue;
            }
            if ($type === null || $qty < 1) {
                $err['pallets'] = '파레트 종류와 수량을 함께 적어 주세요.';
            }
            $pallets[] = ['type' => $type, 'qty' => $qty];
        }
        $charges = [];
        foreach ((array)($in['charges'] ?? []) as $r) {
            $name = Input::str((array)$r, 'name', 50);
            $qty = Input::num((array)$r, 'qty') ?? 0.0;
            if ($name === null || $qty <= 0 || $qty > 999999) {
                $err['charges'] = '추가비는 항목과 수량을 함께 적어 주세요.';
            }
            $charges[] = ['name' => $name, 'grade' => Input::str((array)$r, 'grade', 50), 'qty' => $qty];
        }
        if ($err) {
            throw HttpException::validation($err);
        }
        return [$head, ['lines' => $lines, 'pallets' => $pallets, 'charges' => $charges]];
    }

    private static function date(string $v, string $key): string
    {
        $d = \DateTime::createFromFormat('!Y-m-d', $v);
        if (!$d || $d->format('Y-m-d') !== $v) {
            throw HttpException::validation([$key => '날짜를 다시 골라 주세요.']);
        }
        return $v;
    }
}

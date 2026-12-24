<?php
declare(strict_types=1);

namespace App\Modules\Quote;

use App\Core\Audit;
use App\Core\Auth;
use App\Core\Db;
use App\Core\HttpException;
use App\Core\Request;
use App\Modules\Settlement\Calc;

/** 견적 기준 (엑셀 "마스터" 시트). 운영 비고·제목은 견적 수정 권한, 금액이 있는 기준은 원가 권한도 필요 */
class PresetController
{
    private const FREE = ['title', 'remark'];

    public static function all(bool $cost): array
    {
        $out = [];
        foreach (Db::all('SELECT id, kind, data FROM quote_presets ORDER BY kind, sort, id') as $r) {
            $def = Sections::PRESETS[$r['kind']] ?? null;
            if (!$def || (!$cost && !empty($def['cost']))) {
                continue;
            }
            $d = json_decode((string)$r['data'], true) ?: [];
            if (!$cost) {
                $d = array_diff_key($d, array_flip(Sections::costKeys($def)));
            }
            if ($r['kind'] === 'parcel' && ($d['type'] ?? '') === '') {
                $d['type'] = Calc::typeUpTo((string)($d['courier'] ?? ''), $d['size'] ?? null); // 롯데 운임타입 (12-24 사용자)
            }
            $out[$r['kind']][] = ['id' => (int)$r['id']] + $d;
        }
        return $out;
    }

    /** 앞으로 만드는 견적에 쓸 머리글 이름 {항목: {칸: 이름}} */
    public static function headers(): array
    {
        $row = Db::one("SELECT data FROM quote_presets WHERE kind = 'header' ORDER BY id LIMIT 1");
        return Sections::labels($row ? json_decode((string)$row['data'], true) : []);
    }

    /** 기본 머리글 하나 바꾸기. 이름을 비우거나 원래 이름을 적으면 원래대로. 이미 만든 견적은 그대로 */
    public function header(Request $req): array
    {
        QuoteController::internal();
        $section = (string)$req->get('section');
        $key = (string)$req->get('key');
        if (!in_array($key, array_column(Sections::SECTIONS[$section]['cols'] ?? [], 0), true)) {
            throw HttpException::validation(['key' => '머리글을 찾을 수 없습니다.']);
        }
        if (in_array($key, Sections::costKeys(Sections::SECTIONS[$section]), true)) {
            Auth::require('quote.cost'); // 원가 칸 이름은 원가 권한이 있어야 바꿈
        }
        $before = self::headers();
        $all = $before;
        $all[$section][$key] = (string)$req->get('label', '');
        $all = Sections::labels($all);
        $json = json_encode((object)$all, JSON_UNESCAPED_UNICODE);
        $id = Db::value("SELECT id FROM quote_presets WHERE kind = 'header' ORDER BY id LIMIT 1");
        if ($id) {
            Db::update('quote_presets', ['data' => $json, 'updated_at' => date('Y-m-d H:i:s')], (int)$id);
        } else {
            Db::insert('quote_presets', ['kind' => 'header', 'data' => $json]);
        }
        Audit::log('quote', 'quote_header', null, 'update', ['section' => $section, 'key' => $key, 'label' => [$before[$section][$key] ?? null, $all[$section][$key] ?? null]]);
        return ['headers' => (object)Sections::labels($all, Auth::can('quote.cost'))];
    }

    public function store(Request $req): array
    {
        QuoteController::internal();
        $kind = (string)($req->get('preset') ?? $req->get('kind'));
        $data = $this->validate($kind, self::row($req));
        $id = $this->add($kind, $data);
        if (!$id) {
            throw HttpException::validation(['data' => '이미 같은 기준이 있습니다.']);
        }
        Audit::log('quote', 'quote_preset', $id, 'create', ['kind' => $kind] + $data);
        return ['id' => $id];
    }

    public function update(Request $req): array
    {
        QuoteController::internal();
        $p = $this->find($req->id());
        $data = $this->validate($p['kind'], self::row($req));
        Db::update('quote_presets', ['data' => json_encode($data, JSON_UNESCAPED_UNICODE), 'updated_at' => date('Y-m-d H:i:s')], (int)$p['id']);
        Audit::log('quote', 'quote_preset', (int)$p['id'], 'update', ['before' => json_decode((string)$p['data'], true), 'after' => $data]);
        return ['ok' => true];
    }

    public function destroy(Request $req): array
    {
        QuoteController::internal();
        $p = $this->find($req->id());
        $this->allow($p['kind']);
        Db::query('DELETE FROM quote_presets WHERE id = ?', [$p['id']]);
        Audit::log('quote', 'quote_preset', (int)$p['id'], 'delete', ['kind' => $p['kind'], 'data' => json_decode((string)$p['data'], true)]);
        return ['ok' => true];
    }

    /** 엑셀에서 정리한 파일(JSON) 한 번에 넣기: {presets: {kind: [...]}, quotes: [...]}. 이미 있는 견적번호·기준은 건너뜀 */
    public function import(Request $req): array
    {
        QuoteController::internal();
        Auth::require('quote.cost');
        $in = $req->input();
        $presets = is_array($in['presets'] ?? null) ? $in['presets'] : [];
        $quotes = is_array($in['quotes'] ?? null) ? $in['quotes'] : [];
        if (!$presets && !$quotes) {
            throw HttpException::validation(['file' => '넣을 내용이 없는 파일입니다.']);
        }
        if (count($quotes) > 500) {
            throw HttpException::validation(['file' => '견적은 한 번에 500건까지 넣을 수 있습니다.']);
        }
        $done = ['presets' => 0, 'quotes' => 0, 'skipped' => 0];
        Db::transaction(function () use ($presets, $quotes, &$done) {
            foreach ($presets as $kind => $rows) {
                foreach (is_array($rows) ? $rows : [] as $row) {
                    $this->add((string)$kind, $this->validate((string)$kind, (array)$row)) ? $done['presets']++ : $done['skipped']++;
                }
            }
            $qc = new QuoteController();
            foreach ($quotes as $q) {
                $no = trim((string)($q['quote_no'] ?? ''));
                $rev = (int)($q['revision'] ?? 0);
                $status = (string)($q['status'] ?? 'sent');
                if (!preg_match('/^[0-9-]{3,30}$/', $no) || $rev < 1 || !isset(QuoteController::STATUSES[$status])) {
                    throw HttpException::validation(['file' => "견적번호·차수·상태가 올바르지 않습니다. ($no)"]);
                }
                if (Db::value('SELECT id FROM quotes WHERE quote_no = ?', [$no])) {
                    $done['skipped']++;
                    continue;
                }
                [$head, $rows] = $qc->validate($q);
                $id = Db::insert('quotes', $head + ['quote_no' => $no, 'revision' => $rev, 'status' => $status, 'created_by' => Auth::id()]);
                QuoteController::insertItems($id, $rows);
                Audit::log('quote', 'quote', $id, 'import', ['quote_no' => $no]);
                $done['quotes']++;
            }
        });
        Audit::log('quote', 'quote_preset', null, 'import', $done);
        return $done;
    }

    /** 같은 내용이 있으면 null */
    private function add(string $kind, array $data): ?int
    {
        $json = json_encode($data, JSON_UNESCAPED_UNICODE);
        if (Db::value('SELECT id FROM quote_presets WHERE kind = ? AND BINARY data = ?', [$kind, $json])) {
            return null;
        }
        $sort = 1 + (int)Db::value('SELECT MAX(sort) FROM quote_presets WHERE kind = ?', [$kind]);
        return Db::insert('quote_presets', ['kind' => $kind, 'data' => $json, 'sort' => $sort]);
    }

    private function allow(string $kind): void
    {
        if (!isset(Sections::PRESETS[$kind])) {
            throw HttpException::validation(['kind' => '기준 종류가 올바르지 않습니다.']);
        }
        if (!in_array($kind, self::FREE, true)) {
            Auth::require('quote.cost');
        }
    }

    /** 기준 한 줄. 화면은 {preset, data:{...}} 로 보냄: 칸 이름 kind(구분)가 기준 종류와 겹치지 않게 */
    private static function row(Request $req): array
    {
        $in = $req->input();
        return is_array($in['data'] ?? null) ? $in['data'] : $in;
    }

    private function validate(string $kind, array $row): array
    {
        $this->allow($kind);
        $def = Sections::PRESETS[$kind];
        $data = Sections::clean($def, $row, $def['label']);
        $first = $def['cols'][0];
        if (!isset($data[$first[0]]) || (in_array($kind, self::FREE, true) && !isset($data['text']))) {
            throw HttpException::validation([$first[0] => "{$def['label']}: 빈칸을 채워 주세요."]);
        }
        if ($kind === 'parcel' && isset($data['type']) && $data['type'] === Calc::typeUpTo($data['courier'], $data['size'] ?? null)) {
            unset($data['type']); // 구간대로면 저장하지 않음: 구간이 바뀌면 따라가고, 같은 기준을 두 번 넣지 않게
        }
        return $data;
    }

    private function find(int $id): array
    {
        $p = Db::one('SELECT * FROM quote_presets WHERE id = ?', [$id]);
        if (!$p) {
            throw new HttpException(404, '기준을 찾을 수 없습니다.');
        }
        return $p;
    }
}

<?php
declare(strict_types=1);

namespace App\Core;

class Request
{
    public string $method;
    public string $path;
    public array $params = [];
    private ?array $json = null;

    public function __construct()
    {
        $this->method = strtoupper($_SERVER['REQUEST_METHOD'] ?? 'GET');
        $uri = parse_url($_SERVER['REQUEST_URI'] ?? '/', PHP_URL_PATH) ?: '/';
        // /api/... 앞부분(설치 하위 폴더 포함)을 잘라 냄
        $pos = strpos($uri, '/api/');
        $path = $pos === false ? $uri : substr($uri, $pos + 4);
        // .htaccess 주소 변환이 안 되는 서버에서는 /api/index.php/... 로도 동작
        $path = preg_replace('#^/index\.php#', '', $path);
        $this->path = '/' . trim($path, '/');
    }

    public function input(): array
    {
        if ($this->json === null) {
            $type = $_SERVER['CONTENT_TYPE'] ?? '';
            if (preg_match('/^(\w+):(\d+)$/', $_SERVER['HTTP_X_PARTS'] ?? '', $m) && Auth::id()) {
                $decoded = json_decode((string)file_get_contents(Parts::join('u' . Auth::id(), $m[1], (int)$m[2])), true); // 나눠 받은 큰 본문
                $this->json = is_array($decoded) ? $decoded : [];
            } elseif (stripos($type, 'application/json') !== false) {
                $decoded = json_decode(file_get_contents('php://input') ?: '', true);
                $this->json = is_array($decoded) ? $decoded : [];
            } else {
                $this->json = $_POST;
            }
        }
        return $this->json;
    }

    /** 올린 파일들 [{name, tmp_name, error, size}]. 큰 파일은 화면이 나눠 보내고 _files 에 조각 번호만 적음 */
    public function files(string $key): array
    {
        $out = [];
        if ($f = $_FILES[$key] ?? null) {
            foreach ((array)$f['name'] as $i => $n) {
                $at = fn($k) => is_array($f[$k]) ? $f[$k][$i] : $f[$k];
                $out[] = ['name' => $n, 'tmp_name' => $at('tmp_name'), 'error' => $at('error'), 'size' => $at('size')];
            }
            return $out;
        }
        $sent = $this->input()['_files'][$key] ?? null;
        foreach (is_array($sent) && Auth::id() ? array_slice($sent, 0, 20) : [] as $x) {
            if (is_array($x)) {
                $tmp = Parts::join('u' . Auth::id(), (string)($x['id'] ?? ''), (int)($x['count'] ?? 0));
                $out[] = ['name' => (string)($x['name'] ?? ''), 'tmp_name' => $tmp, 'error' => UPLOAD_ERR_OK, 'size' => (int)filesize($tmp)];
            }
        }
        return $out;
    }

    public function get(string $key, $default = null)
    {
        return $this->input()[$key] ?? $default;
    }

    /** 본문을 이미 읽어 둔 것으로 바꿈 (구글 시트가 나눠 보낸 근태) */
    public function setInput(array $in): void
    {
        $this->json = $in;
    }

    public function query(string $key, $default = null)
    {
        $v = $_GET[$key] ?? $default;
        return $v === '' ? $default : $v;
    }

    public function param(string $key): string
    {
        return $this->params[$key] ?? '';
    }

    public function id(): int
    {
        return (int)($this->params['id'] ?? 0);
    }

    public function bearerToken(): ?string
    {
        $h = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
        if ($h === '' && function_exists('getallheaders')) {
            foreach (getallheaders() as $k => $v) {
                if (strcasecmp($k, 'Authorization') === 0) {
                    $h = $v;
                }
            }
        }
        if (preg_match('/Bearer\s+(\S+)/i', $h, $m)) {
            return $m[1];
        }
        // 일부 호스팅에서 Authorization 헤더가 지워지는 경우 대비
        return $_SERVER['HTTP_X_AUTH_TOKEN'] ?? null;
    }
}

<?php
declare(strict_types=1);

namespace App\Core;

class Router
{
    /** @var array<int, array{0:string,1:string,2:callable|array,3:?string}> */
    private array $routes = [];

    /**
     * @param string|null $permission 필요한 권한 키. null = 로그인만 필요, 'public' = 로그인 불필요
     */
    public function add(string $method, string $pattern, $handler, ?string $permission = null): void
    {
        $regex = '#^' . preg_replace('#\{(\w+)\}#', '(?P<$1>[^/]+)', $pattern) . '$#';
        $this->routes[] = [$method, $regex, $handler, $permission];
    }

    public function dispatch(Request $req): void
    {
        $methodAllowed = false;
        foreach ($this->routes as [$method, $regex, $handler, $permission]) {
            if (!preg_match($regex, $req->path, $m)) {
                continue;
            }
            $methodAllowed = true;
            if ($method !== $req->method) {
                continue;
            }
            $req->params = array_filter($m, 'is_string', ARRAY_FILTER_USE_KEY);
            if ($permission !== 'public') {
                Auth::requireUser($req);
                if ($permission !== null) {
                    Auth::require($permission);
                }
            }
            if (is_array($handler) && is_string($handler[0])) {
                $handler = [new $handler[0](), $handler[1]];
            }
            $result = $handler($req);
            if ($result !== null) {
                Response::json($result);
            }
            return;
        }
        throw new HttpException($methodAllowed ? 405 : 404, $methodAllowed ? '허용되지 않은 요청입니다.' : '없는 주소입니다.');
    }
}

<?php
declare(strict_types=1);

use App\Core\Auth;
use App\Core\Parts;
use App\Core\Request;
use App\Modules\Base\AuthController;
use App\Modules\Base\CenterController;
use App\Modules\Base\ChoiceController;
use App\Modules\Base\CompanyController;
use App\Modules\Base\UploadController;
use App\Modules\Base\UserController;

/** @var App\Core\Router $router */
$router->add('POST', '/auth/login', [AuthController::class, 'login'], 'public');
$router->add('POST', '/auth/logout', [AuthController::class, 'logout']);
$router->add('GET', '/auth/me', [AuthController::class, 'me']);
$router->add('POST', '/auth/password', [AuthController::class, 'password']);
$router->add('POST', '/parts', function (Request $req) {
    Parts::put('u' . Auth::id(), (string)$req->query('id', ''), (int)$req->query('n', -1), (string)file_get_contents('php://input'));
    return ['ok' => true];
});

$router->add('GET', '/lookups', [ChoiceController::class, 'lookups']);
$router->add('GET', '/choices', [ChoiceController::class, 'index'], 'master.view');
$router->add('POST', '/choices', [ChoiceController::class, 'store'], 'choice.edit');
$router->add('PUT', '/choices/{id}', [ChoiceController::class, 'update'], 'choice.edit');

$router->add('GET', '/companies', [CompanyController::class, 'index'], 'master.view');
$router->add('POST', '/companies', [CompanyController::class, 'store'], 'master.edit');
$router->add('PUT', '/companies/{id}', [CompanyController::class, 'update'], 'master.edit');

$router->add('GET', '/centers', [CenterController::class, 'index'], 'master.view');
$router->add('POST', '/centers', [CenterController::class, 'store'], 'master.edit');
$router->add('PUT', '/centers/{id}', [CenterController::class, 'update'], 'master.edit');

$router->add('GET', '/users', [UserController::class, 'index'], 'user.manage');
$router->add('POST', '/users', [UserController::class, 'store'], 'user.manage');
$router->add('PUT', '/users/{id}', [UserController::class, 'update'], 'user.manage');
$router->add('POST', '/users/{id}/unlock', [UserController::class, 'unlock'], 'user.manage');

$router->add('GET', '/uploads', [UploadController::class, 'index']);
$router->add('POST', '/uploads', [UploadController::class, 'store']);
$router->add('GET', '/uploads/{id}', [UploadController::class, 'show']);
$router->add('DELETE', '/uploads/{id}', [UploadController::class, 'destroy']);

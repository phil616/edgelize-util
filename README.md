# workerd + HTTPKVDB 演示项目

一个基于 `workerd` 边缘运行时的原始演示应用。前端为纯 HTML/CSS/JS，与后端分离运行。所有后端业务逻辑均以边缘风格的 JavaScript 运行在 `workerd` 中。

## 运行时架构

- `api` Worker 暴露在 `*:8080`
- `api` Worker 实现注册、登录、用户 CRUD 和文章 CRUD，路径为 `/api/v1/*`
- `api` Worker 使用 `src/framework/` 下的可复用迷你框架，包含路由、路由组、依赖注入、Schema 校验、CORS、JSON 响应、OpenAPI 文档和 HTTPKVDB 访问
- `api` 通过调用真实的 HTTPKVDB 实例持久化数据，实例配置来自 `.httpkvdb.env`
- `public/` 是一个独立的前端页面，需要手动填写后端 API 地址，例如 `http://127.0.0.1:8080`

## 启动

```bash
./run-workerd.sh
```

## 打开前端

直接用浏览器打开:

```
public/index.html
```

前端可直接从磁盘打开，或由任意静态文件服务器托管。在页面中设置 API 地址为：

```
http://127.0.0.1:8080
```

## 健康检查

```bash
curl http://127.0.0.1:8080/api/v1/health
```

## 框架文档

```
docs/framework.md
```

## 自动生成 API 文档

后端运行时访问：

```
http://127.0.0.1:8080/docs
http://127.0.0.1:8080/openapi.json
```

## 环境变量

`.httpkvdb.env` 必须定义以下变量：

```text
HTTPKVDB_URL=https://kvdb-api.dreamreflex.com
APIKEY=...
USERSPACE=edgeapp
```

也支持别名：

```text
HTTPKVDB_API_KEY=...
HTTPKVDB_USERSPACE=edgeapp
```

`config.capnp` 通过 `fromEnvironment` 绑定这些变量，因此请使用 `run-workerd.sh` 启动，或在运行 `./workerd serve config.capnp` 之前先导出这些变量。

## HTTP API

```text
GET    /api/v1/health
POST   /api/v1/auth/register
POST   /api/v1/auth/login
POST   /api/v1/auth/logout
GET    /api/v1/session
GET    /api/v1/users
GET    /api/v1/users/{id}
PUT    /api/v1/users/{id}
DELETE /api/v1/users/{id}
GET    /api/v1/articles
POST   /api/v1/articles
GET    /api/v1/articles/{id}
PUT    /api/v1/articles/{id}
DELETE /api/v1/articles/{id}
```

需要认证的接口使用：

```text
Authorization: Bearer <token>
```

## HTTPKVDB 键设计

演示应用将所有数据存储在 `edge-demo/v2` 前缀下：

```text
edge-demo/v2/users/{user_id}
edge-demo/v2/index/users/email/{email}
edge-demo/v2/sessions/{token}
edge-demo/v2/articles/{article_id}
edge-demo/v2/meta/users
edge-demo/v2/meta/articles
```

结构化记录使用 `application/json`。多键写入（如用户创建、邮箱更改、用户删除、文章创建、文章删除）使用 HTTPKVDB 事务。

此应用将 HTTPKVDB 的 `USERSPACE` 视为应用数据库命名空间。在该命名空间内，应用层实现了多用户登录系统。

# Edge Mini Framework

`src/framework/` is a small reusable JavaScript framework for raw `workerd` backends. It keeps the Worker entrypoint as an ES module `fetch(request, env, ctx)` handler and uses Web Platform APIs only.

## Basic app

```js
import { createApp, cors, requestId, secureHeaders } from "./framework/index.mjs";

const app = createApp({
  title: "Demo API",
  version: "0.1.0",
});

app.use(cors());
app.use(requestId());
app.use(secureHeaders());

app.get("/api/v1/health", (c) => {
  return c.json({ ok: true });
});

app.docs();

export default app;
```

Register every imported framework module in `config.capnp`:

```capnp
modules = [
  (name = "api.mjs", esModule = embed "src/api.mjs"),
  (name = "framework/index.mjs", esModule = embed "src/framework/index.mjs"),
  (name = "framework/core.mjs", esModule = embed "src/framework/core.mjs"),
  (name = "framework/cors.mjs", esModule = embed "src/framework/cors.mjs"),
  (name = "framework/httpkvdb.mjs", esModule = embed "src/framework/httpkvdb.mjs"),
  (name = "framework/schema.mjs", esModule = embed "src/framework/schema.mjs"),
  (name = "framework/openapi.mjs", esModule = embed "src/framework/openapi.mjs"),
  (name = "framework/middleware.mjs", esModule = embed "src/framework/middleware.mjs"),
]
```

## Routing, Groups, and Middleware

```js
app.use(async (c, next) => {
  c.state.startedAt = Date.now();
  return next();
});

const api = app.group("/api/v1");
const authed = api.group("", requireSession);

authed.get("/users/:id", { tags: ["users"], summary: "Get user" }, async (c) => {
  return c.json({ id: c.param("id"), user: c.get("auth").user });
});
```

Supported route methods are `get`, `post`, `put`, `patch`, `delete`, and `options`. Paths support static segments and `:params`. Missing paths return `{ "error": "not_found" }` with status `404`; known paths with the wrong method return `405`.

`group(prefix, ...middleware)` works like Gin route groups or FastAPI routers: the prefix and middleware are applied to routes registered under that group. Root `app.use()` middleware runs once per request; group middleware only runs for matching group routes.

Handlers receive a context object:

```text
c.req        Request
c.env        workerd env bindings
c.ctx        workerd execution context
c.url        URL
c.params     route parameters
c.query      URLSearchParams
c.state      per-request mutable state
c.readJson() validates and parses JSON
c.bindJson(schema) parses and validates JSON
c.bearerToken() returns Authorization bearer token
c.param()    route parameter helper
c.queryValue() query helper
c.header()   request header helper
c.set()/get() state helpers
c.resolve()  dependency provider helper
c.json()     JSON response with no-store cache header
c.text()     text response
c.html()     HTML response
c.noContent() 204 response
c.throw()    throws an HTTP error
```

## Dependencies

Providers are named async functions that can be resolved once per request and cached in `c.state`.

```js
app.provide("kv", (c) => createHttpKvdb(c.env));
app.provide("auth", async (c) => {
  const token = c.bearerToken();
  if (!token) c.throw(401, "missing_token");
  return { token };
});

const loadKv = app.useProviders("kv");
const requireAuth = app.useProviders("auth");

const api = app.group("/api/v1", loadKv);
const authed = api.group("", requireAuth);
```

Inside handlers:

```js
const kv = c.get("kv");
const auth = await c.resolve("auth");
```

## Schema Binding

The built-in schema helpers are deliberately small: they validate JSON shape and generate OpenAPI schemas.

```js
import { object, string, number, boolean, array } from "./framework/index.mjs";

const UserBody = object({
  email: string().trim().email().required(),
  name: string().trim().min(1).max(80).required(),
  age: number().integer().min(0),
  admin: boolean().default(false),
  tags: array(string().trim()),
});

app.post("/api/v1/users", { body: UserBody }, async (c) => {
  const input = await c.bindJson(UserBody);
  return c.json({ input }, 201);
});
```

Validation errors return:

```json
{
  "error": "validation_error",
  "details": [
    { "path": "$.email", "code": "invalid_email" }
  ]
}
```

Available string rules: `trim()`, `email()`, `min(n)`, `max(n)`, `required()`, `optional()`, `default(value)`, `description(text)`, `example(value)`.

## OpenAPI and Docs

Enable docs:

```js
app.docs();
```

This registers:

```text
GET /docs
GET /openapi.json
```

Route metadata is used for generated OpenAPI:

```js
api.post("/auth/login", {
  tags: ["auth"],
  summary: "Log in",
  body: LoginBody,
}, login);
```

Use `{ includeInOpenApi: false }` to hide internal routes.

## Errors and CORS

Use `c.throw(status, code, details?)` for expected API failures:

```js
if (!token) c.throw(401, "missing_token");
```

The default error response is:

```json
{ "error": "missing_token" }
```

Unexpected errors are logged without request secrets and return:

```json
{ "error": "internal_error" }
```

`cors()` handles preflight `OPTIONS` and adds:

```text
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: GET,POST,PUT,PATCH,DELETE,OPTIONS
Access-Control-Allow-Headers: Authorization, Content-Type
```

Additional built-in middleware:

```js
app.use(requestId());      // adds x-request-id
app.use(secureHeaders());  // adds basic safe response headers
app.use(logger());         // concise method/path/status/timing logs
```

## HTTPKVDB helper

```js
import { createHttpKvdb, createKeyspace, putOp, deleteOp } from "./framework/index.mjs";

const key = createKeyspace("my-app/v1");

app.use(async (c, next) => {
  c.set("kv", createHttpKvdb(c.env));
  return next();
});

app.post("/api/v1/users", async (c) => {
  const input = await c.bindJson(UserBody);
  const user = { id: "u_1", email: input.email };
  await c.get("kv").transaction([
    putOp(key("users", user.id), user),
    putOp(key("index", "users", "email", user.email), { user_id: user.id }),
  ]);
  return c.json({ user }, 201);
});
```

The helper reads these workerd bindings:

```text
HTTPKVDB_URL
APIKEY
USERSPACE
HTTPKVDB_API_KEY
HTTPKVDB_USERSPACE
```

Structured values are written as `application/json`. Multi-key invariants should use `kv.transaction()`; HTTPKVDB does not provide SQL, joins, range scans, or automatic indexes.

`createKeyspace()` joins path-like key segments. The HTTPKVDB client URL-encodes the final key at the HTTP boundary, so do not pre-encode segments unless your application deliberately wants percent-encoded bytes in the stored key.

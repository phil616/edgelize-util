import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { cors } from "hono/cors";
import { requestId } from "hono/request-id";
import { secureHeaders } from "hono/secure-headers";
import { createHttpKvdb, createKeyspace, deleteOp, putOp } from "./lib/httpkvdb.mjs";

const key = createKeyspace("edge-demo/v2");

const ErrorResponse = z.object({
  error: z.string().openapi({ example: "validation_error" }),
  details: z.array(z.object({ path: z.string(), code: z.string() })).optional(),
});

const PublicUser = z.object({
  id: z.string(),
  email: z.string().email(),
  name: z.string(),
  role: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
}).openapi("PublicUser");

const Article = z.object({
  id: z.string(),
  author_id: z.string(),
  title: z.string(),
  body: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  author: PublicUser.nullable(),
}).openapi("Article");

const RegisterBody = z.object({
  email: z.string().trim().email().openapi({ example: "alice@example.com" }),
  name: z.string().trim().min(1).max(80).openapi({ example: "Alice" }),
  password: z.string().min(1).openapi({ example: "pass123" }),
});

const LoginBody = z.object({
  email: z.string().trim().email().openapi({ example: "alice@example.com" }),
  password: z.string().min(1).openapi({ example: "pass123" }),
});

const UpdateUserBody = z.object({
  email: z.string().trim().email().optional(),
  name: z.string().trim().max(80).optional(),
  password: z.string().optional(),
});

const ArticleBody = z.object({
  title: z.string().trim().min(1).max(160),
  body: z.string().trim().min(1).max(10000),
});

const IdParam = z.object({
  id: z.string().min(1).openapi({
    param: { name: "id", in: "path" },
    example: "u_example",
  }),
});

const app = new OpenAPIHono({
  defaultHook(result, c) {
    if (!result.success) {
      return c.json({ error: "validation_error", details: formatZodErrors(result.error) }, 422);
    }
  },
});

app.use("*", cors({
  origin: "*",
  allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowHeaders: ["Authorization", "Content-Type"],
  maxAge: 86400,
}));
app.use("*", requestId());
app.use("*", secureHeaders());
app.use("/api/v1/*", loadKv);
app.use("/api/v1/auth/logout", requireAuth);
app.use("/api/v1/session", requireAuth);
app.use("/api/v1/users", requireAuth);
app.use("/api/v1/users/*", requireAuth);
app.use("/api/v1/articles/*", requireAuth);
app.use("/api/v1/articles", requireAuth);

registerRoute({
  method: "get",
  path: "/api/v1/health",
  tags: ["system"],
  summary: "Check API and HTTPKVDB readiness",
  response: z.object({
    ok: z.boolean(),
    service: z.string(),
    framework: z.string(),
    httpkvdb: z.object({ ok: z.boolean(), status: z.number().optional(), error: z.string().optional() }),
  }),
}, health);

registerRoute({
  method: "post",
  path: "/api/v1/auth/register",
  tags: ["auth"],
  summary: "Register a user",
  body: RegisterBody,
  status: 201,
  response: z.object({ user: PublicUser }),
}, register);

registerRoute({
  method: "post",
  path: "/api/v1/auth/login",
  tags: ["auth"],
  summary: "Log in and create a session",
  body: LoginBody,
  response: z.object({ token: z.string(), user: PublicUser }),
}, login);

registerRoute({
  method: "post",
  path: "/api/v1/auth/logout",
  tags: ["auth"],
  summary: "Delete current session",
  response: z.object({ ok: z.boolean() }),
}, logout);

registerRoute({
  method: "get",
  path: "/api/v1/session",
  tags: ["auth"],
  summary: "Read current session user",
  response: z.object({ user: PublicUser }),
}, getSession);

registerRoute({
  method: "get",
  path: "/api/v1/users",
  tags: ["users"],
  summary: "List users",
  response: z.object({ users: z.array(PublicUser) }),
}, listUsers);

registerRoute({
  method: "get",
  path: "/api/v1/users/{id}",
  tags: ["users"],
  summary: "Get user by id",
  params: IdParam,
  response: z.object({ user: PublicUser }),
}, getUser);

registerRoute({
  method: "put",
  path: "/api/v1/users/{id}",
  tags: ["users"],
  summary: "Update current user",
  params: IdParam,
  body: UpdateUserBody,
  response: z.object({ user: PublicUser }),
}, updateUser);

registerRoute({
  method: "delete",
  path: "/api/v1/users/{id}",
  tags: ["users"],
  summary: "Delete current user",
  params: IdParam,
  status: 204,
}, deleteUser);

registerRoute({
  method: "get",
  path: "/api/v1/articles",
  tags: ["articles"],
  summary: "List articles",
  response: z.object({ articles: z.array(Article) }),
}, listArticles);

registerRoute({
  method: "post",
  path: "/api/v1/articles",
  tags: ["articles"],
  summary: "Create article",
  body: ArticleBody,
  status: 201,
  response: z.object({ article: Article }),
}, createArticle);

registerRoute({
  method: "get",
  path: "/api/v1/articles/{id}",
  tags: ["articles"],
  summary: "Get article by id",
  params: IdParam,
  response: z.object({ article: Article }),
}, getArticle);

registerRoute({
  method: "put",
  path: "/api/v1/articles/{id}",
  tags: ["articles"],
  summary: "Update article",
  params: IdParam,
  body: ArticleBody,
  response: z.object({ article: Article }),
}, updateArticle);

registerRoute({
  method: "delete",
  path: "/api/v1/articles/{id}",
  tags: ["articles"],
  summary: "Delete article",
  params: IdParam,
  status: 204,
}, deleteArticle);

app.doc31("/openapi.json", {
  openapi: "3.1.0",
  info: {
    title: "workerd HTTPKVDB Demo API",
    version: "0.3.0",
    description: "A raw workerd backend using Hono, Zod, OpenAPI, and HTTPKVDB persistence.",
  },
});

app.get("/docs", (c) => c.html(createDocsHtml("/openapi.json", "workerd HTTPKVDB Demo API")));

app.notFound((c) => c.json({ error: "not_found" }, 404));

app.onError((error, c) => {
  if (error instanceof ApiError) return c.json({ error: error.code }, error.status);
  console.error("api request failed", error && error.message ? error.message : error);
  return c.json({ error: "internal_error" }, 500);
});

export default app;

async function loadKv(c, next) {
  c.set("kv", createHttpKvdb(c.env));
  await next();
}

async function requireAuth(c, next) {
  c.set("auth", await resolveSession(c));
  await next();
}

async function resolveSession(c) {
  const token = bearerToken(c);
  if (!token) throw new ApiError(401, "missing_token");

  const kv = c.get("kv");
  const session = await kv.getJson(keySession(token));
  if (!session) throw new ApiError(401, "invalid_token");

  const user = await kv.getJson(keyUser(session.user_id));
  if (!user) throw new ApiError(401, "invalid_session_user");

  return { token, session, user };
}

async function health(c) {
  const ready = await c.get("kv").ready();
  return c.json({ ok: true, service: "api", framework: "hono-zod-openapi", httpkvdb: ready }, 200);
}

async function register(c) {
  const kv = c.get("kv");
  const input = c.req.valid("json");
  const now = new Date().toISOString();
  const email = input.email.toLowerCase();
  const name = input.name;
  const password = String(input.password || "");

  const emailIndexKey = keyEmail(email);
  const existing = await kv.getJson(emailIndexKey);
  if (existing) throw new ApiError(409, "email_exists");

  const user = {
    id: createId("u"),
    email,
    name,
    role: "user",
    password_md5: md5(password),
    created_at: now,
    updated_at: now,
  };

  const users = await readIdList(kv, keyUsersList());
  users.push(user.id);

  await kv.transaction([
    putOp(keyUser(user.id), user),
    putOp(emailIndexKey, { user_id: user.id }),
    putOp(keyUsersList(), uniqueList(users)),
  ]);

  return c.json({ user: publicUser(user) }, 201);
}

async function login(c) {
  const kv = c.get("kv");
  const input = c.req.valid("json");
  const email = input.email.toLowerCase();
  const passwordMd5 = md5(String(input.password || ""));
  const index = email ? await kv.getJson(keyEmail(email)) : null;
  if (!index) throw new ApiError(401, "invalid_credentials");

  const user = await kv.getJson(keyUser(index.user_id));
  if (!user || user.password_md5 !== passwordMd5) {
    throw new ApiError(401, "invalid_credentials");
  }

  const token = createToken();
  const session = {
    token,
    user_id: user.id,
    created_at: new Date().toISOString(),
  };
  await kv.putJson(keySession(token), session);
  return c.json({ token, user: publicUser(user) }, 200);
}

async function logout(c) {
  await c.get("kv").delete(keySession(c.get("auth").token), { missingOk: true });
  return c.json({ ok: true }, 200);
}

async function getSession(c) {
  return c.json({ user: publicUser(c.get("auth").user) }, 200);
}

async function listUsers(c) {
  const kv = c.get("kv");
  const ids = await readIdList(kv, keyUsersList());
  const users = await Promise.all(ids.map((id) => kv.getJson(keyUser(id))));
  return c.json({ users: users.filter(Boolean).map(publicUser) }, 200);
}

async function getUser(c) {
  const kv = c.get("kv");
  const { id } = c.req.valid("param");
  const user = await kv.getJson(keyUser(id));
  if (!user) throw new ApiError(404, "user_not_found");
  return c.json({ user: publicUser(user) }, 200);
}

async function updateUser(c) {
  const kv = c.get("kv");
  const input = c.req.valid("json");
  const { id } = c.req.valid("param");
  const auth = c.get("auth");
  if (auth.user.id !== id) throw new ApiError(403, "only_self_update_allowed");

  const user = await kv.getJson(keyUser(id));
  if (!user) throw new ApiError(404, "user_not_found");

  const now = new Date().toISOString();
  const next = { ...user, updated_at: now };
  const ops = [];

  if (input.name !== undefined) next.name = input.name;
  if (input.password !== undefined && String(input.password).length > 0) {
    next.password_md5 = md5(String(input.password));
  }
  if (input.email !== undefined) {
    const newEmail = input.email.toLowerCase();
    if (newEmail !== user.email) {
      const newIndex = await kv.getJson(keyEmail(newEmail));
      if (newIndex && newIndex.user_id !== id) throw new ApiError(409, "email_exists");
      ops.push(deleteOp(keyEmail(user.email)));
      ops.push(putOp(keyEmail(newEmail), { user_id: id }));
      next.email = newEmail;
    }
  }

  if (!next.name) throw new ApiError(400, "name_required");
  ops.unshift(putOp(keyUser(id), next));
  await kv.transaction(ops);
  return c.json({ user: publicUser(next) }, 200);
}

async function deleteUser(c) {
  const kv = c.get("kv");
  const { id } = c.req.valid("param");
  const auth = c.get("auth");
  if (auth.user.id !== id) throw new ApiError(403, "only_self_delete_allowed");

  const user = await kv.getJson(keyUser(id));
  if (!user) throw new ApiError(404, "user_not_found");

  const users = (await readIdList(kv, keyUsersList())).filter((value) => value !== id);
  await kv.transaction([
    deleteOp(keyUser(id)),
    deleteOp(keyEmail(user.email)),
    deleteOp(keySession(auth.token)),
    putOp(keyUsersList(), users),
  ]);
  return c.body(null, 204);
}

async function createArticle(c) {
  const kv = c.get("kv");
  const input = c.req.valid("json");
  const auth = c.get("auth");
  const title = input.title;
  const body = input.body;

  const now = new Date().toISOString();
  const article = {
    id: createId("a"),
    author_id: auth.user.id,
    title,
    body,
    created_at: now,
    updated_at: now,
  };

  const articles = await readIdList(kv, keyArticlesList());
  articles.unshift(article.id);

  await kv.transaction([
    putOp(keyArticle(article.id), article),
    putOp(keyArticlesList(), uniqueList(articles)),
  ]);

  return c.json({ article: withAuthor(article, auth.user) }, 201);
}

async function listArticles(c) {
  const kv = c.get("kv");
  const ids = await readIdList(kv, keyArticlesList());
  const articles = (await Promise.all(ids.map((id) => kv.getJson(keyArticle(id))))).filter(Boolean);
  const users = new Map();
  for (const article of articles) {
    if (!users.has(article.author_id)) users.set(article.author_id, await kv.getJson(keyUser(article.author_id)));
  }
  return c.json({ articles: articles.map((article) => withAuthor(article, users.get(article.author_id))) }, 200);
}

async function getArticle(c) {
  const kv = c.get("kv");
  const { id } = c.req.valid("param");
  const article = await kv.getJson(keyArticle(id));
  if (!article) throw new ApiError(404, "article_not_found");
  const author = await kv.getJson(keyUser(article.author_id));
  return c.json({ article: withAuthor(article, author) }, 200);
}

async function updateArticle(c) {
  const kv = c.get("kv");
  const input = c.req.valid("json");
  const { id } = c.req.valid("param");
  const auth = c.get("auth");
  const article = await kv.getJson(keyArticle(id));
  if (!article) throw new ApiError(404, "article_not_found");
  if (article.author_id !== auth.user.id) throw new ApiError(403, "only_author_update_allowed");

  const next = {
    ...article,
    title: input.title,
    body: input.body,
    updated_at: new Date().toISOString(),
  };
  if (!next.title || !next.body) throw new ApiError(400, "title_body_required");

  await kv.putJson(keyArticle(id), next);
  return c.json({ article: withAuthor(next, auth.user) }, 200);
}

async function deleteArticle(c) {
  const kv = c.get("kv");
  const { id } = c.req.valid("param");
  const auth = c.get("auth");
  const article = await kv.getJson(keyArticle(id));
  if (!article) throw new ApiError(404, "article_not_found");
  if (article.author_id !== auth.user.id) throw new ApiError(403, "only_author_delete_allowed");

  const articles = (await readIdList(kv, keyArticlesList())).filter((value) => value !== id);
  await kv.transaction([
    deleteOp(keyArticle(id)),
    putOp(keyArticlesList(), articles),
  ]);
  return c.body(null, 204);
}

function registerRoute(options, handler) {
  const route = createRoute({
    method: options.method,
    path: options.path,
    tags: options.tags,
    summary: options.summary,
    request: {
      params: options.params,
      body: options.body ? {
        required: true,
        content: { "application/json": { schema: options.body } },
      } : undefined,
    },
    responses: responseSpec(options.response, options.status || 200),
  });
  app.openapi(route, handler);
}

function responseSpec(schema, status) {
  const responses = {
    400: jsonResponse(ErrorResponse, "Bad Request"),
    401: jsonResponse(ErrorResponse, "Unauthorized"),
    403: jsonResponse(ErrorResponse, "Forbidden"),
    404: jsonResponse(ErrorResponse, "Not Found"),
    409: jsonResponse(ErrorResponse, "Conflict"),
    422: jsonResponse(ErrorResponse, "Validation Error"),
    500: jsonResponse(ErrorResponse, "Internal Server Error"),
  };
  responses[status] = status === 204 ? { description: "No Content" } : jsonResponse(schema || z.object({ ok: z.boolean() }), "OK");
  return responses;
}

function jsonResponse(schema, description) {
  return { content: { "application/json": { schema } }, description };
}

class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

function bearerToken(c) {
  const authorization = c.req.header("authorization") || "";
  return authorization.toLowerCase().startsWith("bearer ") ? authorization.slice(7).trim() : "";
}

function formatZodErrors(error) {
  return error.issues.map((issue) => ({
    path: issue.path.length ? `$.${issue.path.join(".")}` : "$",
    code: issue.code,
  }));
}

function createDocsHtml(openApiPath, title) {
  return `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(title)} Docs</title>
    <style>
      body { margin: 0; font-family: system-ui, sans-serif; background: #f8fafc; color: #111827; }
      main { max-width: 1120px; margin: 0 auto; padding: 32px 20px; }
      h1 { margin: 0 0 8px; font-size: 28px; }
      .meta { color: #4b5563; margin-bottom: 24px; }
      .route { background: #fff; border: 1px solid #e5e7eb; border-radius: 8px; padding: 16px; margin: 12px 0; }
      .method { display: inline-block; min-width: 64px; font-weight: 700; color: #0f766e; }
      code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
      pre { overflow: auto; background: #111827; color: #e5e7eb; padding: 16px; border-radius: 8px; }
    </style>
  </head>
  <body>
    <main>
      <h1>${escapeHtml(title)}</h1>
      <div class="meta">OpenAPI: <code>${escapeHtml(openApiPath)}</code></div>
      <div id="routes"></div>
      <h2>Raw OpenAPI</h2>
      <pre id="raw">loading</pre>
    </main>
    <script>
      fetch(${JSON.stringify(openApiPath)}).then((response) => response.json()).then((doc) => {
        document.querySelector("#raw").textContent = JSON.stringify(doc, null, 2);
        document.querySelector("#routes").innerHTML = Object.entries(doc.paths).map(([path, methods]) => {
          return Object.entries(methods).map(([method, operation]) => {
            const summary = operation.summary ? " - " + operation.summary : "";
            return "<div class='route'><span class='method'>" + method.toUpperCase() + "</span><code>" + path + "</code>" + summary + "</div>";
          }).join("");
        }).join("");
      });
    </script>
  </body>
</html>`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;",
  })[char]);
}

async function readIdList(kv, key) {
  const list = await kv.getJson(key);
  return Array.isArray(list) ? list.filter((value) => typeof value === "string") : [];
}

function publicUser(user) {
  const { password_md5, ...safe } = user;
  return safe;
}

function withAuthor(article, author) {
  return {
    ...article,
    author: author ? publicUser(author) : null,
  };
}

function keyUser(id) {
  return key("users", id);
}

function keyEmail(email) {
  return key("index", "users", "email", email);
}

function keySession(token) {
  return key("sessions", token);
}

function keyArticle(id) {
  return key("articles", id);
}

function keyUsersList() {
  return key("meta", "users");
}

function keyArticlesList() {
  return key("meta", "articles");
}

function uniqueList(values) {
  return Array.from(new Set(values));
}

function createId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${randomHex(6)}`;
}

function createToken() {
  return `${Date.now().toString(36)}_${randomHex(24)}`;
}

function randomHex(byteLength) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function md5(input) {
  const bytes = md5Bytes(unescape(encodeURIComponent(input)));
  return bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function md5Bytes(input) {
  function add32(a, b) {
    return (a + b) & 0xffffffff;
  }
  function cmn(q, a, b, x, s, t) {
    a = add32(add32(a, q), add32(x, t));
    return add32((a << s) | (a >>> (32 - s)), b);
  }
  function ff(a, b, c, d, x, s, t) {
    return cmn((b & c) | (~b & d), a, b, x, s, t);
  }
  function gg(a, b, c, d, x, s, t) {
    return cmn((b & d) | (c & ~d), a, b, x, s, t);
  }
  function hh(a, b, c, d, x, s, t) {
    return cmn(b ^ c ^ d, a, b, x, s, t);
  }
  function ii(a, b, c, d, x, s, t) {
    return cmn(c ^ (b | ~d), a, b, x, s, t);
  }
  function md5cycle(state, block) {
    let [a, b, c, d] = state;
    a = ff(a, b, c, d, block[0], 7, -680876936);
    d = ff(d, a, b, c, block[1], 12, -389564586);
    c = ff(c, d, a, b, block[2], 17, 606105819);
    b = ff(b, c, d, a, block[3], 22, -1044525330);
    a = ff(a, b, c, d, block[4], 7, -176418897);
    d = ff(d, a, b, c, block[5], 12, 1200080426);
    c = ff(c, d, a, b, block[6], 17, -1473231341);
    b = ff(b, c, d, a, block[7], 22, -45705983);
    a = ff(a, b, c, d, block[8], 7, 1770035416);
    d = ff(d, a, b, c, block[9], 12, -1958414417);
    c = ff(c, d, a, b, block[10], 17, -42063);
    b = ff(b, c, d, a, block[11], 22, -1990404162);
    a = ff(a, b, c, d, block[12], 7, 1804603682);
    d = ff(d, a, b, c, block[13], 12, -40341101);
    c = ff(c, d, a, b, block[14], 17, -1502002290);
    b = ff(b, c, d, a, block[15], 22, 1236535329);
    a = gg(a, b, c, d, block[1], 5, -165796510);
    d = gg(d, a, b, c, block[6], 9, -1069501632);
    c = gg(c, d, a, b, block[11], 14, 643717713);
    b = gg(b, c, d, a, block[0], 20, -373897302);
    a = gg(a, b, c, d, block[5], 5, -701558691);
    d = gg(d, a, b, c, block[10], 9, 38016083);
    c = gg(c, d, a, b, block[15], 14, -660478335);
    b = gg(b, c, d, a, block[4], 20, -405537848);
    a = gg(a, b, c, d, block[9], 5, 568446438);
    d = gg(d, a, b, c, block[14], 9, -1019803690);
    c = gg(c, d, a, b, block[3], 14, -187363961);
    b = gg(b, c, d, a, block[8], 20, 1163531501);
    a = gg(a, b, c, d, block[13], 5, -1444681467);
    d = gg(d, a, b, c, block[2], 9, -51403784);
    c = gg(c, d, a, b, block[7], 14, 1735328473);
    b = gg(b, c, d, a, block[12], 20, -1926607734);
    a = hh(a, b, c, d, block[5], 4, -378558);
    d = hh(d, a, b, c, block[8], 11, -2022574463);
    c = hh(c, d, a, b, block[11], 16, 1839030562);
    b = hh(b, c, d, a, block[14], 23, -35309556);
    a = hh(a, b, c, d, block[1], 4, -1530992060);
    d = hh(d, a, b, c, block[4], 11, 1272893353);
    c = hh(c, d, a, b, block[7], 16, -155497632);
    b = hh(b, c, d, a, block[10], 23, -1094730640);
    a = hh(a, b, c, d, block[13], 4, 681279174);
    d = hh(d, a, b, c, block[0], 11, -358537222);
    c = hh(c, d, a, b, block[3], 16, -722521979);
    b = hh(b, c, d, a, block[6], 23, 76029189);
    a = hh(a, b, c, d, block[9], 4, -640364487);
    d = hh(d, a, b, c, block[12], 11, -421815835);
    c = hh(c, d, a, b, block[15], 16, 530742520);
    b = hh(b, c, d, a, block[2], 23, -995338651);
    a = ii(a, b, c, d, block[0], 6, -198630844);
    d = ii(d, a, b, c, block[7], 10, 1126891415);
    c = ii(c, d, a, b, block[14], 15, -1416354905);
    b = ii(b, c, d, a, block[5], 21, -57434055);
    a = ii(a, b, c, d, block[12], 6, 1700485571);
    d = ii(d, a, b, c, block[3], 10, -1894986606);
    c = ii(c, d, a, b, block[10], 15, -1051523);
    b = ii(b, c, d, a, block[1], 21, -2054922799);
    a = ii(a, b, c, d, block[8], 6, 1873313359);
    d = ii(d, a, b, c, block[15], 10, -30611744);
    c = ii(c, d, a, b, block[6], 15, -1560198380);
    b = ii(b, c, d, a, block[13], 21, 1309151649);
    a = ii(a, b, c, d, block[4], 6, -145523070);
    d = ii(d, a, b, c, block[11], 10, -1120210379);
    c = ii(c, d, a, b, block[2], 15, 718787259);
    b = ii(b, c, d, a, block[9], 21, -343485551);
    state[0] = add32(a, state[0]);
    state[1] = add32(b, state[1]);
    state[2] = add32(c, state[2]);
    state[3] = add32(d, state[3]);
  }
  function md5blk(str) {
    const block = [];
    for (let i = 0; i < 64; i += 4) {
      block[i >> 2] = str.charCodeAt(i) + (str.charCodeAt(i + 1) << 8) + (str.charCodeAt(i + 2) << 16) + (str.charCodeAt(i + 3) << 24);
    }
    return block;
  }
  const state = [1732584193, -271733879, -1732584194, 271733878];
  let i;
  for (i = 64; i <= input.length; i += 64) {
    md5cycle(state, md5blk(input.substring(i - 64, i)));
  }
  input = input.substring(i - 64);
  const tail = new Array(16).fill(0);
  for (i = 0; i < input.length; i += 1) {
    tail[i >> 2] |= input.charCodeAt(i) << ((i % 4) << 3);
  }
  tail[i >> 2] |= 0x80 << ((i % 4) << 3);
  if (i > 55) {
    md5cycle(state, tail);
    tail.fill(0);
  }
  tail[14] = input.length * 8;
  md5cycle(state, tail);
  const bytes = [];
  for (const value of state) {
    for (let j = 0; j < 4; j += 1) {
      bytes.push((value >> (j * 8)) & 0xff);
    }
  }
  return bytes;
}

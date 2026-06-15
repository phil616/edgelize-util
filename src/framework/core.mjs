import { createDocsHtml, createOpenApiDocument } from "./openapi.mjs";
import { validateSchema } from "./schema.mjs";

export class HttpError extends Error {
  constructor(status, code, details = undefined) {
    super(code);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function createApp(options = {}) {
  const middleware = [];
  const routes = [];
  const onError = options.onError || defaultErrorHandler;
  const notFoundCode = options.notFoundCode || "not_found";
  const providers = new Map();
  const info = {
    title: options.title || "Edge Mini API",
    version: options.version || "0.1.0",
    description: options.description || "",
  };

  function addRoute(method, path, routeMiddleware, args) {
    const { meta, handlers } = splitRouteArgs(args);
    routes.push({
      method,
      path: normalizePath(path),
      handlers: [...routeMiddleware, ...handlers],
      meta,
      ...compilePath(path),
    });
  }

  const app = createRouter("", [], true);

  Object.assign(app, {
    provide(name, provider) {
      providers.set(name, provider);
      return app;
    },

    useProviders(...names) {
      return useProviders(providers, names);
    },

    docs(path = "/docs", opts = {}) {
      const openApiPath = opts.openApiPath || "/openapi.json";
      app.get(openApiPath, { includeInOpenApi: false }, (context) => {
        return context.json(app.openapi());
      });
      app.get(path, { includeInOpenApi: false }, (context) => {
        return context.html(createDocsHtml(openApiPath, info.title));
      });
      return app;
    },

    openapi() {
      return createOpenApiDocument({ info, routes });
    },

    routes() {
      return routes.map(({ method, path, meta }) => ({ method, path, meta }));
    },

    async fetch(request, env, ctx) {
      const context = new Context(request, env, ctx, providers);
      try {
        const response = await runHandlers([...middleware, dispatchRoute], context);
        return response || context.noContent();
      } catch (error) {
        return onError(error, context);
      }
    },
  });

  function createRouter(prefix, routeMiddleware, isRoot = false) {
    const router = {
      use(handler) {
        if (isRoot) middleware.push(handler);
        else routeMiddleware.push(handler);
        return router;
      },

      group(path, ...handlers) {
        return createRouter(joinPaths(prefix, path), [...routeMiddleware, ...handlers]);
      },

      get(path, ...args) {
        addRoute("GET", joinPaths(prefix, path), routeMiddleware, args);
        return router;
      },

      post(path, ...args) {
        addRoute("POST", joinPaths(prefix, path), routeMiddleware, args);
        return router;
      },

      put(path, ...args) {
        addRoute("PUT", joinPaths(prefix, path), routeMiddleware, args);
        return router;
      },

      patch(path, ...args) {
        addRoute("PATCH", joinPaths(prefix, path), routeMiddleware, args);
        return router;
      },

      delete(path, ...args) {
        addRoute("DELETE", joinPaths(prefix, path), routeMiddleware, args);
        return router;
      },

      options(path, ...args) {
        addRoute("OPTIONS", joinPaths(prefix, path), routeMiddleware, args);
        return router;
      },
    };

    return router;
  }

  async function dispatchRoute(context) {
    const match = findRoute(routes, context.req.method, context.url.pathname);
    if (!match.route) {
      const status = match.methodAllowed ? 405 : 404;
      const code = match.methodAllowed ? "method_not_allowed" : notFoundCode;
      throw new HttpError(status, code);
    }

    context.params = match.params;
    return runHandlers(match.route.handlers, context);
  }

  return app;
}

class Context {
  constructor(request, env, ctx, providers) {
    this.req = request;
    this.env = env;
    this.ctx = ctx;
    this.providers = providers;
    this.url = new URL(request.url);
    this.params = {};
    this.query = this.url.searchParams;
    this.state = {};
    this.responseHeaders = new Headers();
    this.body = undefined;
  }

  json(value, status = 200, headers = {}) {
    return Response.json(value, {
      status,
      headers: mergeHeaders(this.responseHeaders, { "cache-control": "no-store", ...headers }),
    });
  }

  text(value, status = 200, headers = {}) {
    return new Response(value, {
      status,
      headers: mergeHeaders(this.responseHeaders, {
        "cache-control": "no-store",
        "content-type": "text/plain; charset=utf-8",
        ...headers,
      }),
    });
  }

  html(value, status = 200, headers = {}) {
    return new Response(value, {
      status,
      headers: mergeHeaders(this.responseHeaders, {
        "cache-control": "no-store",
        "content-type": "text/html; charset=utf-8",
        ...headers,
      }),
    });
  }

  noContent(status = 204, headers = {}) {
    return new Response(null, { status, headers: mergeHeaders(this.responseHeaders, headers) });
  }

  async readJson() {
    if (this.body !== undefined) return this.body;
    if (!this.req.headers.get("content-type")?.includes("application/json")) {
      throw new HttpError(415, "json_required");
    }
    try {
      this.body = await this.req.json();
      return this.body;
    } catch {
      throw new HttpError(400, "invalid_json");
    }
  }

  async bindJson(schema) {
    const input = await this.readJson();
    const result = validateSchema(schema, input);
    if (!result.ok) throw new HttpError(422, "validation_error", result.errors);
    return result.value;
  }

  param(name, defaultValue = undefined) {
    return this.params[name] ?? defaultValue;
  }

  queryValue(name, defaultValue = undefined) {
    return this.query.get(name) ?? defaultValue;
  }

  header(name, defaultValue = undefined) {
    return this.req.headers.get(name) ?? defaultValue;
  }

  set(name, value) {
    this.state[name] = value;
    return this;
  }

  get(name, defaultValue = undefined) {
    return this.state[name] ?? defaultValue;
  }

  async resolve(name) {
    if (this.state[name] !== undefined) return this.state[name];
    const provider = this.providers.get(name);
    if (!provider) throw new HttpError(500, "provider_not_found", { name });
    const value = await provider(this);
    this.state[name] = value;
    return value;
  }

  bearerToken() {
    const authorization = this.req.headers.get("authorization") || "";
    return authorization.toLowerCase().startsWith("bearer ") ? authorization.slice(7).trim() : "";
  }

  throw(status, code, details = undefined) {
    throw new HttpError(status, code, details);
  }
}

export function useProviders(providers, names) {
  return async (context, next) => {
    for (const name of names) {
      const provider = providers.get(name);
      if (!provider) throw new HttpError(500, "provider_not_found", { name });
      context.state[name] = await provider(context);
    }
    return next();
  };
}

async function runHandlers(handlers, context) {
  let index = -1;

  async function dispatch(position) {
    if (position <= index) throw new Error("next() called more than once");
    index = position;
    const handler = handlers[position];
    if (!handler) return undefined;
    return handler(context, () => dispatch(position + 1));
  }

  return dispatch(0);
}

function findRoute(routes, method, pathname) {
  let methodAllowed = false;
  for (const route of routes) {
    const params = route.match(pathname);
    if (!params) continue;
    if (route.method === method) return { route, params, methodAllowed: true };
    methodAllowed = true;
  }
  return { route: null, params: {}, methodAllowed };
}

function compilePath(path) {
  const names = [];
  const parts = normalizePath(path).split("/").filter(Boolean);
  const pattern = parts.map((part) => {
    if (part.startsWith(":")) {
      names.push(part.slice(1));
      return "([^/]+)";
    }
    return escapeRegex(part);
  }).join("/");
  const regex = new RegExp(`^/${pattern}$`);

  return {
    match(pathname) {
      const matched = normalizePath(pathname).match(regex);
      if (!matched) return null;
      const params = {};
      names.forEach((name, index) => {
        params[name] = decodeURIComponent(matched[index + 1]);
      });
      return params;
    },
  };
}

function splitRouteArgs(args) {
  if (args.length > 0 && isRouteMeta(args[0])) {
    return { meta: args[0], handlers: args.slice(1) };
  }
  return { meta: {}, handlers: args };
}

function isRouteMeta(value) {
  return Boolean(value) && typeof value === "object" && typeof value !== "function" && !(value instanceof Response);
}

function joinPaths(prefix, path) {
  const left = normalizePath(prefix);
  const right = normalizePath(path);
  if (left === "/") return right;
  if (right === "/") return left;
  return `${left}${right}`;
}

function normalizePath(path) {
  const normalized = `/${String(path || "").replace(/^\/+|\/+$/g, "")}`;
  return normalized === "/" ? "/" : normalized;
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function mergeHeaders(base, extra) {
  const headers = new Headers(base);
  for (const [key, value] of Object.entries(extra || {})) {
    headers.set(key, value);
  }
  return headers;
}

function defaultErrorHandler(error, context) {
  if (error instanceof HttpError) {
    const body = { error: error.code };
    if (error.details !== undefined) body.details = error.details;
    return context.json(body, error.status);
  }
  console.error("request failed", error && error.message ? error.message : error);
  return context.json({ error: "internal_error" }, 500);
}

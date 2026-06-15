export function logger(options = {}) {
  const log = options.log || console.log;
  return async (context, next) => {
    const started = Date.now();
    const response = await next();
    log(`${context.req.method} ${context.url.pathname} ${response.status} ${Date.now() - started}ms`);
    return response;
  };
}

export function requestId(options = {}) {
  const header = options.header || "x-request-id";
  return async (context, next) => {
    const existing = context.req.headers.get(header);
    const id = existing || randomId();
    context.set("requestId", id);
    context.responseHeaders.set(header, id);
    return next();
  };
}

export function secureHeaders() {
  return async (context, next) => {
    context.responseHeaders.set("x-content-type-options", "nosniff");
    context.responseHeaders.set("referrer-policy", "no-referrer");
    return next();
  };
}

function randomId() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

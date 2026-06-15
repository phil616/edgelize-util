export function cors(options = {}) {
  const origin = options.origin || "*";
  const methods = options.methods || "GET,POST,PUT,PATCH,DELETE,OPTIONS";
  const headers = options.headers || "Authorization, Content-Type";
  const maxAge = options.maxAge || "86400";

  return async (context, next) => {
    context.responseHeaders.set("access-control-allow-origin", origin);
    context.responseHeaders.set("access-control-allow-methods", methods);
    context.responseHeaders.set("access-control-allow-headers", headers);
    context.responseHeaders.set("access-control-max-age", maxAge);

    if (context.req.method === "OPTIONS") {
      return context.noContent();
    }
    return withCors(await next(), origin, methods, headers, maxAge);
  };
}

function withCors(response, origin, methods, headers, maxAge) {
  const nextHeaders = new Headers(response.headers);
  nextHeaders.set("access-control-allow-origin", origin);
  nextHeaders.set("access-control-allow-methods", methods);
  nextHeaders.set("access-control-allow-headers", headers);
  nextHeaders.set("access-control-max-age", maxAge);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: nextHeaders,
  });
}

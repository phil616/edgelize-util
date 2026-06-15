export function createOpenApiDocument({ info, routes }) {
  const paths = {};
  for (const route of routes) {
    if (route.meta.includeInOpenApi === false) continue;
    const path = toOpenApiPath(route.path);
    paths[path] ||= {};
    paths[path][route.method.toLowerCase()] = {
      tags: route.meta.tags || [],
      summary: route.meta.summary || "",
      description: route.meta.description || "",
      requestBody: route.meta.body ? jsonRequestBody(route.meta.body) : undefined,
      responses: route.meta.responses || defaultResponses(route.meta.response),
    };
    removeUndefined(paths[path][route.method.toLowerCase()]);
  }

  return {
    openapi: "3.1.0",
    info,
    paths,
  };
}

export function createDocsHtml(openApiPath, title) {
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

function jsonRequestBody(schema) {
  return {
    required: true,
    content: {
      "application/json": {
        schema: toOpenApi(schema),
      },
    },
  };
}

function defaultResponses(schema) {
  const responses = {
    200: { description: "OK" },
    400: { description: "Bad Request" },
    401: { description: "Unauthorized" },
    404: { description: "Not Found" },
    422: { description: "Validation Error" },
  };
  if (schema) {
    responses[200].content = {
      "application/json": { schema: toOpenApi(schema) },
    };
  }
  return responses;
}

function toOpenApi(schema) {
  return schema && typeof schema.toOpenApi === "function" ? schema.toOpenApi() : schema || {};
}

function toOpenApiPath(path) {
  return path.replace(/:([^/]+)/g, "{$1}");
}

function removeUndefined(value) {
  for (const key of Object.keys(value)) {
    if (value[key] === undefined) delete value[key];
  }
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

using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "api", worker = .apiWorker),
  ],
  sockets = [
    (name = "http", address = "*:8080", http = (), service = "api"),
  ],
);

const apiWorker :Workerd.Worker = (
  modules = [
    (name = "api.mjs", esModule = embed "src/api.mjs"),
    (name = "framework/index.mjs", esModule = embed "src/framework/index.mjs"),
    (name = "framework/core.mjs", esModule = embed "src/framework/core.mjs"),
    (name = "framework/cors.mjs", esModule = embed "src/framework/cors.mjs"),
    (name = "framework/httpkvdb.mjs", esModule = embed "src/framework/httpkvdb.mjs"),
    (name = "framework/schema.mjs", esModule = embed "src/framework/schema.mjs"),
    (name = "framework/openapi.mjs", esModule = embed "src/framework/openapi.mjs"),
    (name = "framework/middleware.mjs", esModule = embed "src/framework/middleware.mjs"),
  ],
  compatibilityDate = "2026-06-15",
  bindings = [
    (name = "HTTPKVDB_URL", fromEnvironment = "HTTPKVDB_URL"),
    (name = "APIKEY", fromEnvironment = "APIKEY"),
    (name = "USERSPACE", fromEnvironment = "USERSPACE"),
    (name = "HTTPKVDB_API_KEY", fromEnvironment = "HTTPKVDB_API_KEY"),
    (name = "HTTPKVDB_USERSPACE", fromEnvironment = "HTTPKVDB_USERSPACE"),
  ],
);

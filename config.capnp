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
    (name = "api.mjs", esModule = embed "dist/api.mjs"),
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

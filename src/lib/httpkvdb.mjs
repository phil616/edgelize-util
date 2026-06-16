const JSON_TYPE = "application/json";

export class HttpKvdbError extends Error {
  constructor(status, code) {
    super(code);
    this.name = "HttpKvdbError";
    this.status = status;
    this.code = code;
  }
}

export function createHttpKvdb(env, options = {}) {
  return new HttpKvdb(env, options);
}

export function putOp(key, value) {
  return { method: "PUT", key, value };
}

export function deleteOp(key) {
  return { method: "DELETE", key };
}

export function createKeyspace(prefix) {
  const base = String(prefix || "").replace(/^\/+|\/+$/g, "");
  return (...segments) => [base, ...segments.map(cleanSegment)].filter(Boolean).join("/");
}

class HttpKvdb {
  constructor(env, options = {}) {
    this.service = env.HTTPKVDB;
    this.baseUrl = normalizeBaseUrl(options.baseUrl || env.HTTPKVDB_URL || "");
    this.apiKey = options.apiKey || env.APIKEY || env.HTTPKVDB_API_KEY || "";
    this.userspace = options.userspace || env.USERSPACE || env.HTTPKVDB_USERSPACE || "";
    this.timeoutMs = options.timeoutMs || 30000;
  }

  async ready() {
    if (!this.apiKey || !this.userspace || (!this.baseUrl && !this.service)) {
      return { ok: false, error: "missing_httpkvdb_env" };
    }
    try {
      const response = await this.fetchPublic("/readyz");
      return { ok: response.ok, status: response.status };
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : "request_failed" };
    }
  }

  async getJson(key) {
    const response = await this.request("GET", key);
    if (response.status === 404) return null;
    await expectOk(response);
    return response.json();
  }

  async putJson(key, value) {
    const response = await this.request("PUT", key, JSON.stringify(value), { "content-type": JSON_TYPE });
    await expectOk(response);
  }

  async delete(key, options = {}) {
    const response = await this.request("DELETE", key);
    if (response.status === 404 && options.missingOk) return;
    await expectOk(response);
  }

  async transaction(ops) {
    if (!ops.length) return;

    const create = await this.fetch("/v1/tx", {
      method: "POST",
      headers: { "content-type": JSON_TYPE },
      body: JSON.stringify({ total_ops: ops.length, timeout_ms: this.timeoutMs }),
    });
    await expectOk(create);

    const tx = await create.json();
    const txId = tx.tx_id || tx.id;
    if (!txId) throw new Error("HTTPKVDB transaction response missing tx_id");

    for (let index = 0; index < ops.length; index += 1) {
      await this.addTransactionOp(txId, index + 1, ops[index]);
    }

    const commit = await this.fetch(`/v1/tx/${encodeURIComponent(txId)}/commit`, {
      method: "POST",
      headers: { "content-type": JSON_TYPE },
      body: JSON.stringify({ total_ops: ops.length }),
    });
    await expectOk(commit);

    const result = await commit.json();
    if (Array.isArray(result.results)) {
      const failed = result.results.find((item) => Number(item.status) >= 400);
      if (failed) throw new Error(`HTTPKVDB transaction op ${failed.seq} failed: ${failed.error || failed.status}`);
    }
  }

  async addTransactionOp(txId, seq, op) {
    const headers = {
      "x-kv-op": op.method,
      "x-kv-key": encodeKey(op.key),
      "x-kv-op-id": `${txId}-${seq}-${op.method.toLowerCase()}`,
    };
    const init = { method: "POST", headers };

    if (op.method === "PUT") {
      headers["content-type"] = JSON_TYPE;
      init.body = JSON.stringify(op.value);
    }

    const response = await this.fetch(`/v1/tx/${encodeURIComponent(txId)}/ops/${seq}`, init);
    await expectOk(response);
  }

  request(method, key, body = undefined, headers = {}) {
    return this.fetch(`/api/v1/${encodeURIComponent(this.userspace)}/${encodeKey(key)}`, {
      method,
      headers,
      body,
    });
  }

  fetch(path, init = {}) {
    if (!this.apiKey || !this.userspace || (!this.baseUrl && !this.service)) {
      throw new HttpKvdbError(500, "httpkvdb_not_configured");
    }
    const headers = new Headers(init.headers || {});
    headers.set("APIKey", this.apiKey);
    return this.fetchPublic(path, { ...init, headers });
  }

  fetchPublic(path, init = {}) {
    if (this.baseUrl) return fetch(`${this.baseUrl}${path}`, init);
    return this.service.fetch(`http://httpkvdb${path}`, init);
  }
}

function normalizeBaseUrl(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

async function expectOk(response) {
  if (response.ok) return;
  let detail = "";
  try {
    detail = await response.text();
  } catch {
    detail = response.statusText;
  }
  throw new Error(`HTTPKVDB ${response.status}: ${detail.slice(0, 160)}`);
}

function encodeKey(key) {
  return encodeURIComponent(key);
}

function cleanSegment(value) {
  return String(value).replace(/^\/+|\/+$/g, "");
}

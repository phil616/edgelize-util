let token = localStorage.getItem("edgeDemoToken") || "";
let currentUser = null;
let apiBase = localStorage.getItem("edgeDemoApiBase") || "http://127.0.0.1:8080";
const API_PREFIX = "/api/v1";

const authForm = document.querySelector("#auth-form");
const profileForm = document.querySelector("#profile-form");
const articleForm = document.querySelector("#article-form");
const output = document.querySelector("#output");
const statusEl = document.querySelector("#status");
const usersEl = document.querySelector("#users");
const articlesEl = document.querySelector("#articles");
const apiBaseInput = document.querySelector("#api-base");

apiBaseInput.value = apiBase;

document.querySelector("#save-api-btn").addEventListener("click", async () => {
  apiBase = normalizeApiBase(apiBaseInput.value);
  apiBaseInput.value = apiBase;
  localStorage.setItem("edgeDemoApiBase", apiBase);
  await showResult(api("/health"));
});

document.querySelector("#register-btn").addEventListener("click", async () => {
  const body = formData(authForm);
  await showResult(api("/auth/register", { method: "POST", body }));
});

authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const result = await api("/auth/login", { method: "POST", body: formData(authForm) });
  if (result.ok) {
    token = result.data.token;
    currentUser = result.data.user;
    localStorage.setItem("edgeDemoToken", token);
    fillProfile(currentUser);
    await refreshAll();
  }
  print(result);
  renderStatus();
});

document.querySelector("#logout-btn").addEventListener("click", async () => {
  if (token) await showResult(api("/auth/logout", { method: "POST" }));
  token = "";
  currentUser = null;
  localStorage.removeItem("edgeDemoToken");
  profileForm.reset();
  renderStatus();
});

profileForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!currentUser) return;
  const body = formData(profileForm);
  if (!body.password) delete body.password;
  const result = await api(`/users/${currentUser.id}`, { method: "PUT", body });
  if (result.ok) {
    currentUser = result.data.user;
    fillProfile(currentUser);
    await refreshAll();
  }
  print(result);
  renderStatus();
});

document.querySelector("#delete-user-btn").addEventListener("click", async () => {
  if (!currentUser || !confirm("删除当前用户？")) return;
  const result = await api(`/users/${currentUser.id}`, { method: "DELETE" });
  print(result);
  if (result.ok) {
    token = "";
    currentUser = null;
    localStorage.removeItem("edgeDemoToken");
    profileForm.reset();
    await refreshAll();
  }
  renderStatus();
});

articleForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const body = formData(articleForm);
  const id = body.id;
  delete body.id;
  const result = await api(id ? `/articles/${id}` : "/articles", { method: id ? "PUT" : "POST", body });
  if (result.ok) {
    articleForm.reset();
    await refreshAll();
  }
  print(result);
});

document.querySelector("#reset-article-btn").addEventListener("click", () => articleForm.reset());
document.querySelector("#refresh-btn").addEventListener("click", refreshAll);
document.querySelector("#health-btn").addEventListener("click", () => showResult(api("/health")));

async function bootstrap() {
  renderStatus();
  if (!token) {
    await showResult(api("/health"));
    return;
  }
  const result = await api("/session");
  if (result.ok) {
    currentUser = result.data.user;
    fillProfile(currentUser);
    await refreshAll();
  } else {
    token = "";
    localStorage.removeItem("edgeDemoToken");
    print(result);
  }
  renderStatus();
}

async function refreshAll() {
  if (!token) {
    usersEl.innerHTML = "";
    articlesEl.innerHTML = "";
    return;
  }
  const [users, articles] = await Promise.all([api("/users"), api("/articles")]);
  if (users.ok) renderUsers(users.data.users);
  if (articles.ok) renderArticles(articles.data.articles);
  print({ ok: users.ok && articles.ok, data: { users: users.data, articles: articles.data } });
}

function renderUsers(users) {
  usersEl.innerHTML = users.map((user) => `
    <div class="item">
      <strong>${escapeHtml(user.name)}</strong>
      <small>${escapeHtml(user.email)} · ${escapeHtml(user.id)}</small>
    </div>
  `).join("");
}

function renderArticles(articles) {
  articlesEl.innerHTML = articles.map((article) => `
    <div class="item">
      <strong>${escapeHtml(article.title)}</strong>
      <small>${escapeHtml(article.author?.name || "unknown")} · ${escapeHtml(article.updated_at)}</small>
      <p>${escapeHtml(article.body).slice(0, 180)}</p>
      <div class="actions">
        <button type="button" data-edit="${escapeHtml(article.id)}">编辑</button>
        <button type="button" class="danger" data-delete="${escapeHtml(article.id)}">删除</button>
      </div>
    </div>
  `).join("");

  articlesEl.querySelectorAll("[data-edit]").forEach((button) => {
    button.addEventListener("click", async () => {
      const result = await api(`/articles/${button.dataset.edit}`);
      if (result.ok) fillArticle(result.data.article);
      print(result);
    });
  });
  articlesEl.querySelectorAll("[data-delete]").forEach((button) => {
    button.addEventListener("click", async () => {
      const result = await api(`/articles/${button.dataset.delete}`, { method: "DELETE" });
      print(result);
      if (result.ok) await refreshAll();
    });
  });
}

function fillProfile(user) {
  profileForm.elements.id.value = user.id;
  profileForm.elements.email.value = user.email;
  profileForm.elements.name.value = user.name;
  profileForm.elements.password.value = "";
}

function fillArticle(article) {
  articleForm.elements.id.value = article.id;
  articleForm.elements.title.value = article.title;
  articleForm.elements.body.value = article.body;
}

async function showResult(promise) {
  const result = await promise;
  print(result);
  return result;
}

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body) headers.set("content-type", "application/json");
  if (token) headers.set("authorization", `Bearer ${token}`);

  let response;
  try {
    response = await fetch(`${apiBase}${API_PREFIX}${path}`, {
      method: options.method || "GET",
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  } catch (error) {
    return {
      ok: false,
      status: 0,
      data: {
        error: "network_error",
        message: error?.message || "request failed",
        apiBase,
      },
    };
  }

  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { ok: response.ok, status: response.status, data };
}

function normalizeApiBase(value) {
  const trimmed = String(value || "").trim();
  return (trimmed || "http://127.0.0.1:8080").replace(/\/+$/, "");
}

function formData(form) {
  return Object.fromEntries(new FormData(form).entries());
}

function renderStatus() {
  statusEl.textContent = currentUser ? `${currentUser.name} 已登录` : "未登录";
}

function print(value) {
  output.textContent = JSON.stringify(value, null, 2);
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;",
  })[char]);
}

bootstrap();

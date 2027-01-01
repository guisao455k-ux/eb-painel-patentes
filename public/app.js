const API = (window.EB_CONFIG?.API_BASE || "").replace(/\/$/, "");
const $ = (id) => document.getElementById(id);
let META = { patentes: [], divisoes: [], oauthConfigured: false };
let ME = null;
let TARGET = null;

async function api(path, options = {}) {
  const res = await fetch(API + path, {
    credentials: "include",
    headers: { "content-type": "application/json", "x-central-request": "1", ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erro ${res.status}`);
  return data;
}
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function rankChip(p) {
  if (!p.patente) return `<span class="rank-chip" style="--rank:#9aa3b2">${esc(p.registroMensagem || "Registro não encontrado.")}</span>`;
  return `<span class="rank-chip" style="--rank:${esc(p.patenteCor || "#c4b5fd")}">${esc(p.patente)}</span>`;
}
const registroTexto = (p) => p.registroMensagem || "Registro não encontrado.";
function divisionChips(divisoes, removable = false) {
  if (!divisoes?.length) return '<span class="muted">Nenhuma divisão</span>';
  return divisoes.map((d) =>
    `<span class="chip">${esc(d.sigla)}<small>posto ${d.indice}</small>${
      removable ? `<button type="button" class="chip-x" data-remove-div="${esc(d.sigla)}" aria-label="Remover ${esc(d.sigla)}">×</button>` : ""
    }</span>`).join("");
}

function renderMe(p) {
  ME = p;
  $("authView").classList.add("hidden");
  $("dashboardView").classList.remove("hidden");
  $("logoutBtn").classList.remove("hidden");
  $("accountName").textContent = p.displayName;
  $("accountRole").innerHTML = `@${esc(p.username)} · ${rankChip(p)}`;
  $("avatarInitial").textContent = (p.displayName || "?").slice(0, 1).toUpperCase();
  if (p.avatarUrl) {
    $("accountAvatar").src = p.avatarUrl;
    $("accountAvatar").classList.remove("hidden");
    $("avatarInitial").classList.add("hidden");
  }
  $("myRank").innerHTML = rankChip(p);
  $("myDivisions").textContent = p.divisoes.length ? p.divisoes.map((d) => d.sigla).join(" · ") : "—";
  $("myCdp").textContent = p.cdp === null || p.cdp === undefined ? "—" : `${p.cdp}h`;
  $("fUsername").textContent = "@" + p.username;
  $("fDisplay").textContent = p.displayName;
  $("fId").textContent = p.id;
  $("fVerified").innerHTML = p.verificado
    ? '<span class="ok">✓ Verificada via OAuth Roblox</span>' : "Não verificada";
  $("fDivisions").innerHTML = divisionChips(p.divisoes);
  const reg = $("fRegistro");
  if (reg) reg.textContent = registroTexto(p);
  if (p.isAdmin) {
    $("navAdmin").classList.remove("hidden");
    $("navAudit").classList.remove("hidden");
  }
}

function renderTarget(p) {
  TARGET = p;
  $("playerResult").classList.remove("hidden");
  $("playerResult").innerHTML = `
    <div class="result-head">${p.avatarUrl ? `<img class="avatar-img" src="${esc(p.avatarUrl)}" alt="">` : ""}
      <div><strong>${esc(p.displayName)}</strong><small>@${esc(p.username)} · ID ${p.id}</small></div>
      ${rankChip(p)}</div>
    <div class="result-grid">
      <span>Divisões<b>${p.divisoes.length ? p.divisoes.map((d) => `${d.sigla} (${d.indice})`).join(", ") : "—"}</b></span>
      <span>CDP<b>${p.cdp === null || p.cdp === undefined ? "—" : p.cdp + "h"}</b></span>
      <span>Registro<b>${esc(registroTexto(p))}</b></span>
      <span>Verificação<b>${p.verificado ? "OAuth ✓" : "Pendente"}</b></span>
    </div>`;
  $("actionArea").classList.remove("hidden");
  $("targetName").textContent = p.displayName;
  $("targetMeta").textContent = `@${p.username} · ID ${p.id} · ${p.patente || registroTexto(p)}`;
  $("targetInitial").textContent = (p.displayName || "?").slice(0, 1).toUpperCase();
  if (p.avatarUrl) {
    $("targetAvatar").src = p.avatarUrl;
    $("targetAvatar").classList.remove("hidden");
    $("targetInitial").classList.add("hidden");
  } else {
    $("targetAvatar").classList.add("hidden");
    $("targetInitial").classList.remove("hidden");
  }
  $("rankSelect").value = p.patente || "Civil";
  $("cdpInput").value = p.cdp ?? 0;
  $("divisionChips").innerHTML = divisionChips(p.divisoes); // remoção não suportada pelo jogo
}

function adminMsg(text, ok = false) {
  const el = $("adminMessage");
  el.textContent = text;
  el.className = "message " + (ok ? "ok" : "err");
}

async function adminAction(payload) {
  if (!TARGET) return;
  const resumo = payload.type === "rank" ? `patente ${payload.value}`
    : payload.type === "cdp" ? `CDP ${payload.value}h`
    : payload.type === "division_add" ? `divisão ${payload.sigla} posto ${payload.indice}`
    : `remover divisão ${payload.sigla}`;
  if (!window.confirm(`Confirmar alteração de ${resumo} para @${TARGET.username}?`)) return;
  adminMsg("Registrando alteração… Aguardando sincronização.", true);
  try {
    const data = await api("/api/admin/action", {
      method: "POST",
      body: JSON.stringify({ targetId: TARGET.id, ...payload }),
    });
    renderTarget(data.player);
    adminMsg(data.message, true);
    if (ME && data.player.id === ME.id) renderMe({ ...ME, ...data.player });
  } catch (e) {
    adminMsg(e.message);
  }
}

async function loadAudit() {
  try {
    const { audit } = await api("/api/admin/audit?limit=60");
    $("auditList").innerHTML = audit.length ? audit.map((a) => `
      <div class="audit-row">
        <span class="audit-action">${esc(a.action)}</span>
        <div><strong>${esc(a.actorName || a.actorId)}</strong> → ${esc(a.targetName || a.targetId || "—")}
        <small>${esc(a.details?.patenteAnterior !== undefined || a.details?.patenteNova !== undefined
          ? `Patente: ${a.details.patenteAnterior || "sem registro"} → ${a.details.patenteNova || "—"}`
          : JSON.stringify(a.details))}</small></div>
        <time>${new Date(a.createdAt * 1000).toLocaleString("pt-BR")}</time>
      </div>`).join("") : '<p class="muted">Nenhum registro ainda.</p>';
  } catch (e) {
    $("auditList").innerHTML = `<p class="message err">${esc(e.message)}</p>`;
  }
}

function switchView(name) {
  document.querySelectorAll(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === name));
  $("viewOverview").classList.toggle("hidden", name !== "overview");
  $("viewAdmin").classList.toggle("hidden", name !== "admin");
  $("viewAudit").classList.toggle("hidden", name !== "audit");
  $("pageTitle").textContent = { overview: "Visão geral", admin: "Administração", audit: "Auditoria" }[name];
  if (name === "audit") loadAudit();
}

async function init() {
  const params = new URLSearchParams(location.search);
  if (params.get("loginError")) {
    $("authMessage").textContent = params.get("loginError");
    $("authMessage").className = "message err";
    history.replaceState({}, "", location.pathname);
  }
  try { META = await api("/api/meta"); } catch { /* meta opcional na tela de login */ }
  if (!META.oauthConfigured) {
    $("authMessage").textContent =
      "Login com Roblox aguardando configuração do app OAuth no servidor. O painel abre assim que o dono concluir a configuração.";
    $("authMessage").className = "message warn";
  }
  $("rankSelect").innerHTML = META.patentes
    .filter((r) => r.name !== "Dono")
    .map((r) => `<option value="${esc(r.name)}">${esc(r.name)}</option>`).join("");
  $("divisionSelect").innerHTML = META.divisoes.map((d) => `<option value="${d}">${d}</option>`).join("");

  try {
    const { player } = await api("/api/me");
    renderMe(player);
  } catch { /* sem login: fica na tela de entrada */ }
}

document.querySelectorAll(".nav-item").forEach((b) =>
  b.addEventListener("click", () => switchView(b.dataset.view)));
$("logoutBtn").addEventListener("click", async () => {
  await api("/oauth/logout", { method: "POST" }).catch(() => {});
  location.reload();
});
$("searchForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const username = $("playerSearch").value.trim();
  if (!username) return;
  adminMsg("Pesquisando no Roblox…", true);
  try {
    const { player, message } = await api(`/api/admin/search?username=${encodeURIComponent(username)}`);
    renderTarget(player);
    adminMsg(`${message || registroTexto(player)} @${player.username} (ID ${player.id}).`, player.registroStatus === "encontrado");
  } catch (err) { adminMsg(err.message); }
});
$("clearTarget").addEventListener("click", () => {
  TARGET = null;
  $("actionArea").classList.add("hidden");
  $("playerResult").classList.add("hidden");
  $("playerSearch").value = "";
  $("playerSearch").focus();
});
$("applyRank").addEventListener("click", () => adminAction({ type: "rank", value: $("rankSelect").value }));
$("applyCdp").addEventListener("click", () => adminAction({ type: "cdp", value: Number($("cdpInput").value) }));
$("addDivision").addEventListener("click", () =>
  adminAction({ type: "division_add", sigla: $("divisionSelect").value, indice: Number($("divisionIndice").value) }));
$("refreshAudit").addEventListener("click", loadAudit);

init();

// Central de Patentes — Exército Brasileiro (Roblox)
// Backend unificado: OAuth 2.0 oficial do Roblox (PKCE + state), painel do
// jogador, painel administrativo com teto de permissão por hierarquia,
// auditoria persistida e fila de comandos (bridge) para o servidor do jogo.
//
// Segredos SOMENTE em variáveis de ambiente. Nunca exponha
// ROBLOX_CLIENT_SECRET / ROBLOX_BRIDGE_SECRET / SESSION_SECRET no navegador.
import "dotenv/config";
import express from "express";
import helmet from "helmet";
import cors from "cors";
import rateLimit from "express-rate-limit";
import Database from "better-sqlite3";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 3000);
const OWNER_ID = Number(process.env.OWNER_USER_ID || 4416411445);
const DB_PATH = process.env.DATABASE_PATH || path.join(__dirname, "data", "central-patentes.sqlite");
const BRIDGE_SECRET = process.env.ROBLOX_BRIDGE_SECRET || "";
const SESSION_SECRET = process.env.SESSION_SECRET || process.env.JWT_SECRET || "";
const ADMIN_IDS = new Set(
  (process.env.ADMIN_USER_IDS || "").split(",").map((x) => x.trim()).filter(Boolean)
);

const OAUTH = {
  clientId: (process.env.ROBLOX_CLIENT_ID || "").trim(),
  clientSecret: (process.env.ROBLOX_CLIENT_SECRET || "").trim(),
  redirectUri: (process.env.ROBLOX_REDIRECT_URI || "").trim(),
};
const oauthConfigured = Boolean(
  OAUTH.clientId && OAUTH.clientSecret && OAUTH.redirectUri &&
  !OAUTH.clientId.startsWith("COLE_") && !OAUTH.clientSecret.startsWith("COLE_")
);
if (!oauthConfigured) {
  console.warn("[central] OAuth Roblox ainda não configurado: /health sobe, login retorna erro de configuração pendente.");
}
if (!BRIDGE_SECRET || BRIDGE_SECRET.length < 24) {
  console.warn("[central] ROBLOX_BRIDGE_SECRET ausente/curto: endpoints da bridge recusam acesso.");
}
if (!SESSION_SECRET || SESSION_SECRET.length < 24) {
  console.warn("[central] SESSION_SECRET ausente/curto: defina uma chave longa em produção.");
}

// ---------------------------------------------------------------------------
// Hierarquia (do menor para o maior). [E-D] roxo-claro, abaixo apenas de
// Sub-Criadores e Dono, conforme pedido do Gui.
// ---------------------------------------------------------------------------
const RANKS = [
  ["Civil", "#9aa3b2"],
  ["Recruta", "#a8b5a0"],
  ["Soldado", "#8fbf7f"],
  ["Cabo", "#7fc97f"],
  ["3º Sargento", "#6fd08c"],
  ["2º Sargento", "#5fd68f"],
  ["1º Sargento", "#4fe08f"],
  ["Subtenente", "#3fe6a0"],
  ["Aspirante", "#35e0b8"],
  ["2º Tenente", "#2fd4c8"],
  ["1º Tenente", "#35c4e0"],
  ["Capitão", "#3fb0e6"],
  ["Major", "#4f9be6"],
  ["Tenente-Coronel", "#5f86e6"],
  ["Coronel", "#6f72e6"],
  ["General de Brigada", "#7d63e6"],
  ["General de Divisão", "#8a56e6"],
  ["General de Exército", "#974be6"],
  ["Marechal", "#a842e0"],
  ["Comandante", "#b83fd8"],
  ["Comandante-Geral", "#c73cc9"],
  ["Superintendente", "#d63ab4"],
  ["Diretor-Geral", "#e2389e"],
  ["Diretor", "#ea3a86"],
  ["Sócio", "#f04a6e"],
  ["Vice-Presidente", "#f45a54"],
  ["Presidente", "#f97316"],
  ["[E-D] Equipe de Desenvolvimento", "#c4b5fd"], // roxo-claro
  ["Sub-Criadores", "#a78bfa"],
  ["Dono", "#facc15"],
].map(([name, color], level) => ({ name, color, level }));
const RANK_BY_NAME = new Map(RANKS.map((r) => [r.name, r]));
const ED_LEVEL = RANK_BY_NAME.get("[E-D] Equipe de Desenvolvimento").level;
const OWNER_LEVEL = RANK_BY_NAME.get("Dono").level;
const DIVISIONS = ["BAC", "CIE", "CIGS", "BPE", "BFESP", "OF", "GD", "EB"];
const CDP_MAX = 720; // horas, mesmo teto do backend anterior

// ---------------------------------------------------------------------------
// Banco de dados
// ---------------------------------------------------------------------------
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.exec(`
CREATE TABLE IF NOT EXISTS players(
  user_id INTEGER PRIMARY KEY,
  username TEXT NOT NULL,
  display_name TEXT,
  avatar_url TEXT,
  rank_name TEXT NOT NULL DEFAULT 'Civil',
  rank_level INTEGER NOT NULL DEFAULT 0,
  divisions TEXT NOT NULL DEFAULT '{}',
  cdp INTEGER NOT NULL DEFAULT 0,
  verified INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions(
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_states(
  state_hash TEXT PRIMARY KEY,
  verifier TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS actions(
  id TEXT PRIMARY KEY,
  target_id INTEGER NOT NULL,
  target_name TEXT NOT NULL,
  action TEXT NOT NULL,
  value TEXT,
  sigla TEXT,
  indice INTEGER,
  actor_id INTEGER NOT NULL,
  actor_name TEXT,
  status TEXT NOT NULL DEFAULT 'queued',
  result TEXT,
  created_at INTEGER NOT NULL,
  sent_at INTEGER DEFAULT 0,
  done_at INTEGER
);
CREATE TABLE IF NOT EXISTS audit(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id INTEGER NOT NULL,
  actor_name TEXT,
  target_id INTEGER,
  target_name TEXT,
  action TEXT NOT NULL,
  details TEXT,
  created_at INTEGER NOT NULL
);
`);

const now = () => Math.floor(Date.now() / 1000);
const sha256 = (v) => crypto.createHash("sha256").update(String(v)).digest("hex");
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");

const getPlayer = db.prepare("SELECT * FROM players WHERE user_id=?");
const upsertPlayer = db.prepare(`
INSERT INTO players(user_id,username,display_name,avatar_url,rank_name,rank_level,divisions,cdp,verified,created_at,updated_at)
VALUES(@id,@username,@displayName,@avatarUrl,@rankName,@rankLevel,@divisions,@cdp,@verified,@now,@now)
ON CONFLICT(user_id) DO UPDATE SET
  username=excluded.username,
  display_name=COALESCE(excluded.display_name, players.display_name),
  avatar_url=COALESCE(excluded.avatar_url, players.avatar_url),
  verified=MAX(players.verified, excluded.verified),
  updated_at=excluded.updated_at
`);
const insertAudit = db.prepare(
  "INSERT INTO audit(actor_id,actor_name,target_id,target_name,action,details,created_at) VALUES(?,?,?,?,?,?,?)"
);
function audit(actor, target, action, details) {
  insertAudit.run(
    actor.user_id, actor.username, target?.user_id ?? null, target?.username ?? null,
    action, JSON.stringify(details ?? {}), now()
  );
}

function sanitizeDivisions(input) {
  const out = {};
  if (Array.isArray(input)) {
    for (const item of input) {
      const sigla = typeof item === "string" ? item : item?.sigla;
      const indice = typeof item === "string" ? 1 : Number(item?.indice ?? 1);
      if (DIVISIONS.includes(sigla) && Number.isInteger(indice) && indice >= 1 && indice <= 5) out[sigla] = indice;
    }
  } else if (input && typeof input === "object") {
    for (const [sigla, indiceRaw] of Object.entries(input)) {
      const indice = Number(indiceRaw);
      if (DIVISIONS.includes(sigla) && Number.isInteger(indice) && indice >= 1 && indice <= 5) out[sigla] = indice;
    }
  }
  return out;
}

function ensurePlayer({ id, username, displayName = null, avatarUrl = null, verified = 0 }) {
  const userId = Number(id);
  let row = getPlayer.get(userId);
  if (!row) {
    const isOwner = userId === OWNER_ID;
    upsertPlayer.run({
      id: userId, username: String(username), displayName, avatarUrl,
      rankName: isOwner ? "Dono" : "Civil", rankLevel: isOwner ? OWNER_LEVEL : 0,
      divisions: "{}", cdp: 0, verified, now: now(),
    });
  } else {
    upsertPlayer.run({
      id: userId, username: String(username), displayName, avatarUrl,
      rankName: row.rank_name, rankLevel: row.rank_level,
      divisions: row.divisions, cdp: row.cdp, verified, now: now(),
    });
  }
  row = getPlayer.get(userId);
  if (userId === OWNER_ID && row.rank_name !== "Dono") {
    db.prepare("UPDATE players SET rank_name='Dono', rank_level=?, updated_at=? WHERE user_id=?")
      .run(OWNER_LEVEL, now(), userId);
    row = getPlayer.get(userId);
  }
  return row;
}

function publicPlayer(row) {
  if (!row) return null;
  const rank = RANK_BY_NAME.get(row.rank_name) || RANKS[0];
  const divisions = sanitizeDivisions(JSON.parse(row.divisions || "{}"));
  return {
    id: row.user_id,
    username: row.username,
    displayName: row.display_name || row.username,
    avatarUrl: row.avatar_url || null,
    patente: row.rank_name,
    patenteNivel: row.rank_level,
    patenteCor: rank.color,
    divisoes: Object.entries(divisions).map(([sigla, indice]) => ({ sigla, indice })),
    cdp: row.cdp,
    verificado: Boolean(row.verified),
    dono: row.user_id === OWNER_ID,
    atualizadoEm: row.updated_at,
  };
}
const isAdminRow = (row) =>
  Boolean(row) && (row.user_id === OWNER_ID || row.rank_level >= ED_LEVEL || ADMIN_IDS.has(String(row.user_id)));

// ---------------------------------------------------------------------------
// HTTP / segurança
// ---------------------------------------------------------------------------
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:", "https://*.roblox.com", "https://*.rbxcdn.com"],
      connectSrc: ["'self'", "https://eb-patentes-api.onrender.com"],
      frameAncestors: ["'none'"],
    },
  },
  crossOriginResourcePolicy: { policy: "cross-origin" },
}));
const corsOrigins = (process.env.CORS_ORIGIN || "").split(",").map((x) => x.trim()).filter(Boolean);
app.use(cors({
  credentials: true,
  origin(origin, cb) {
    if (!origin || corsOrigins.includes(origin)) return cb(null, true);
    return cb(null, false);
  },
}));
app.use(express.json({ limit: "32kb" }));
app.use("/api", rateLimit({ windowMs: 60_000, limit: 150, standardHeaders: true, legacyHeaders: false }));
app.use("/oauth", rateLimit({ windowMs: 15 * 60_000, limit: 40, standardHeaders: true, legacyHeaders: false }));

// Proteção CSRF simples: POSTs da API exigem header próprio (o frontend envia).
// A bridge usa segredo próprio e fica fora desta regra.
app.use("/api", (req, res, next) => {
  if (req.method === "POST" && !req.path.startsWith("/bridge") && req.path !== "/roblox") {
    if (req.get("x-central-request") !== "1") {
      return res.status(403).json({ error: "Requisição recusada (proteção CSRF)." });
    }
  }
  next();
});

// ---------------------------------------------------------------------------
// Sessões (cookie httpOnly; só o hash do token fica no banco)
// ---------------------------------------------------------------------------
const COOKIE = "central_session";
function parseCookies(req) {
  const out = {};
  for (const part of String(req.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function createSession(res, userId) {
  const token = randomToken(32);
  const t = now();
  db.prepare("INSERT INTO sessions(token_hash,user_id,created_at,expires_at) VALUES(?,?,?,?)")
    .run(sha256(token), userId, t, t + 7 * 24 * 3600);
  const secure = process.env.NODE_ENV === "production";
  res.setHeader("Set-Cookie",
    `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${7 * 24 * 3600}${secure ? "; Secure" : ""}`);
}
function currentPlayer(req) {
  const token = parseCookies(req)[COOKIE];
  if (!token) return null;
  const s = db.prepare("SELECT * FROM sessions WHERE token_hash=? AND expires_at>?").get(sha256(token), now());
  if (!s) return null;
  return getPlayer.get(s.user_id) || null;
}
function requireLogin(req, res, next) {
  req.player = currentPlayer(req);
  if (!req.player) return res.status(401).json({ error: "Faça login com Roblox." });
  next();
}
function requireAdmin(req, res, next) {
  if (!isAdminRow(req.player)) {
    return res.status(403).json({ error: "Acesso restrito à administração ([E-D] ou superior)." });
  }
  next();
}
function bridgeAuth(req, res, next) {
  const sent = String(req.get("x-segredo") || "");
  const ok = BRIDGE_SECRET.length >= 24 && sent.length === BRIDGE_SECRET.length &&
    crypto.timingSafeEqual(Buffer.from(sent), Buffer.from(BRIDGE_SECRET));
  if (!ok) return res.status(401).json({ error: "Acesso de integração negado." });
  next();
}

// ---------------------------------------------------------------------------
// Roblox APIs públicas (username -> ID permanente, avatar)
// ---------------------------------------------------------------------------
async function robloxUserByUsername(username) {
  const r = await fetch("https://users.roblox.com/v1/usernames/users", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ usernames: [username], excludeBannedUsers: false }),
  });
  if (!r.ok) throw new Error("Não foi possível consultar o Roblox agora.");
  const data = await r.json();
  const u = data.data?.[0];
  if (!u) throw new Error("Nome de usuário Roblox não encontrado.");
  return u;
}
async function robloxAvatar(userId) {
  try {
    const r = await fetch(
      `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${userId}&size=150x150&format=Png&isCircular=false`
    );
    if (!r.ok) return null;
    const data = await r.json();
    return data.data?.[0]?.imageUrl || null;
  } catch { return null; }
}

// ---------------------------------------------------------------------------
// Rotas públicas / OAuth
// ---------------------------------------------------------------------------
app.get("/health", (_req, res) => res.json({
  ok: true, service: "EB Patentes API", oauthConfigured, bridgeConfigured: BRIDGE_SECRET.length >= 24,
}));

app.get("/api/meta", (_req, res) => res.json({
  oauthConfigured,
  patentes: RANKS,
  divisoes: DIVISIONS,
  cdpMax: CDP_MAX,
}));

app.get("/oauth/login", (req, res) => {
  if (!oauthConfigured) {
    const msg = "Login com Roblox ainda não configurado: falta criar o app OAuth e definir ROBLOX_CLIENT_ID, ROBLOX_CLIENT_SECRET e ROBLOX_REDIRECT_URI no servidor.";
    if (String(req.get("accept") || "").includes("application/json")) {
      return res.status(503).json({ error: msg, code: "OAUTH_NOT_CONFIGURED" });
    }
    return res.redirect("/?loginError=" + encodeURIComponent(msg));
  }
  const state = randomToken(32);
  const verifier = randomToken(48);
  db.prepare("INSERT INTO oauth_states(state_hash,verifier,expires_at) VALUES(?,?,?)")
    .run(sha256(state), verifier, now() + 600);
  const url = new URL("https://apis.roblox.com/oauth/v1/authorize");
  url.search = new URLSearchParams({
    client_id: OAUTH.clientId,
    redirect_uri: OAUTH.redirectUri,
    response_type: "code",
    scope: "openid profile",
    state,
    code_challenge: crypto.createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  }).toString();
  res.redirect(url.toString());
});

app.get("/oauth/callback", async (req, res) => {
  try {
    if (!oauthConfigured) throw new Error("Login com Roblox ainda não configurado no servidor.");
    const { code, state, error } = req.query;
    if (error) throw new Error("A autorização Roblox foi cancelada.");
    if (!code || !state) throw new Error("Resposta OAuth inválida. Tente entrar novamente.");
    const row = db.prepare("SELECT * FROM oauth_states WHERE state_hash=? AND expires_at>?")
      .get(sha256(String(state)), now());
    if (!row) throw new Error("Sessão de login expirada ou inválida (state). Tente entrar novamente.");
    db.prepare("DELETE FROM oauth_states WHERE state_hash=?").run(sha256(String(state)));

    const tokenRes = await fetch("https://apis.roblox.com/oauth/v1/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: String(code),
        redirect_uri: OAUTH.redirectUri,
        client_id: OAUTH.clientId,
        client_secret: OAUTH.clientSecret,
        code_verifier: row.verifier,
      }),
    });
    const tokenData = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok || !tokenData.access_token) {
      console.error("[oauth] falha ao trocar código:", tokenData?.error || tokenRes.status);
      throw new Error("O Roblox não concluiu a autenticação.");
    }
    const userRes = await fetch("https://apis.roblox.com/oauth/v1/userinfo", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const user = await userRes.json().catch(() => ({}));
    if (!userRes.ok || !user.sub) throw new Error("Não foi possível confirmar sua conta Roblox.");

    const userId = Number(user.sub);
    const username = user.preferred_username || user.nickname || user.name || `Roblox${userId}`;
    const displayName = user.name || user.nickname || username;
    const avatarUrl = user.picture || await robloxAvatar(userId);
    const player = ensurePlayer({ id: userId, username, displayName, avatarUrl, verified: 1 });
    audit(player, player, "login_oauth", {});
    createSession(res, userId);
    res.redirect("/");
  } catch (err) {
    console.error("[oauth]", err.message);
    res.redirect("/?loginError=" + encodeURIComponent(err.message || "Erro no login."));
  }
});

app.post("/oauth/logout", (req, res) => {
  const token = parseCookies(req)[COOKIE];
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash=?").run(sha256(token));
  res.setHeader("Set-Cookie", `${COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`);
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Painel do jogador
// ---------------------------------------------------------------------------
app.get("/api/me", requireLogin, async (req, res) => {
  let row = req.player;
  if (!row.avatar_url) {
    const avatarUrl = await robloxAvatar(row.user_id);
    if (avatarUrl) {
      db.prepare("UPDATE players SET avatar_url=? WHERE user_id=?").run(avatarUrl, row.user_id);
      row = getPlayer.get(row.user_id);
    }
  }
  res.json({ player: { ...publicPlayer(row), isAdmin: isAdminRow(row) } });
});

// ---------------------------------------------------------------------------
// Painel administrativo
// ---------------------------------------------------------------------------
app.get("/api/admin/search", requireLogin, requireAdmin, async (req, res) => {
  const username = String(req.query.username || "").trim().replace(/^@/, "");
  if (!/^[A-Za-z0-9_]{3,20}$/.test(username)) {
    return res.status(400).json({ error: "Digite um nome de usuário Roblox válido." });
  }
  try {
    const user = await robloxUserByUsername(username);
    const avatarUrl = await robloxAvatar(user.id);
    const row = ensurePlayer({
      id: user.id, username: user.name, displayName: user.displayName || user.name, avatarUrl, verified: 0,
    });
    res.json({ player: publicPlayer(row) });
  } catch (e) {
    res.status(404).json({ error: e.message || "Jogador não encontrado." });
  }
});

app.get("/api/admin/player/:id", requireLogin, requireAdmin, (req, res) => {
  const row = getPlayer.get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: "Jogador ainda não cadastrado na Central." });
  res.json({ player: publicPlayer(row) });
});

app.get("/api/admin/audit", requireLogin, requireAdmin, (req, res) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit || 50)));
  const rows = db.prepare("SELECT * FROM audit ORDER BY id DESC LIMIT ?").all(limit);
  res.json({
    audit: rows.map((r) => ({
      id: r.id, actorId: r.actor_id, actorName: r.actor_name,
      targetId: r.target_id, targetName: r.target_name, action: r.action,
      details: JSON.parse(r.details || "{}"), createdAt: r.created_at,
    })),
  });
});

// Teto de permissão: ninguém altera quem está acima ou no mesmo nível;
// [E-D] só abaixo de Sub-Criadores/Dono; Dono protegido de terceiros;
// ninguém concede a patente Dono pelo painel.
function permissionError(actor, target, newRankLevel = null) {
  const actorIsOwner = actor.user_id === OWNER_ID;
  if (target.user_id === OWNER_ID && !actorIsOwner) return "O Dono é protegido contra alterações de terceiros.";
  if (newRankLevel !== null && newRankLevel >= OWNER_LEVEL) return "A patente Dono não pode ser concedida pelo painel.";
  if (actorIsOwner) return null;
  if (target.rank_level >= actor.rank_level) return "Você não pode alterar quem está no seu nível ou acima.";
  if (newRankLevel !== null && newRankLevel >= actor.rank_level) {
    return "Você só pode atribuir patentes abaixo da sua.";
  }
  return null;
}

app.post("/api/admin/action", requireLogin, requireAdmin, (req, res) => {
  const actor = req.player;
  const body = req.body || {};
  // Aceita o formato novo {targetId,type,...} e o legado {targetName,action,...}
  const typeMap = { definir: "rank", div: "division_add", divremover: "division_remove", cdp: "cdp", semcdp: "cdp" };
  const type = body.type || typeMap[body.action];
  if (!["rank", "division_add", "division_remove", "cdp"].includes(type)) {
    return res.status(400).json({ error: "Ação não permitida." });
  }
  let target = null;
  if (body.targetId !== undefined) target = getPlayer.get(Number(body.targetId));
  else if (body.targetName) {
    target = db.prepare("SELECT * FROM players WHERE username=? COLLATE NOCASE").get(String(body.targetName));
  }
  if (!target) return res.status(404).json({ error: "Jogador não cadastrado. Pesquise pelo username primeiro." });

  let queueAction, queueValue = null, queueSigla = null, queueIndice = null, details = {};

  if (type === "rank") {
    const rank = RANK_BY_NAME.get(String(body.value || ""));
    if (!rank) return res.status(400).json({ error: "Patente inválida." });
    if (target.user_id === OWNER_ID) return res.status(403).json({ error: "A patente do Dono não pode ser alterada pelo painel." });
    const err = permissionError(actor, target, rank.level);
    if (err) return res.status(403).json({ error: err });
    details = { de: target.rank_name, para: rank.name };
    db.prepare("UPDATE players SET rank_name=?, rank_level=?, updated_at=? WHERE user_id=?")
      .run(rank.name, rank.level, now(), target.user_id);
    queueAction = "definir"; queueValue = rank.name;
  } else if (type === "division_add" || type === "division_remove") {
    const sigla = String(body.sigla || "").toUpperCase();
    if (!DIVISIONS.includes(sigla)) return res.status(400).json({ error: "Divisão inválida." });
    const indice = body.indice === undefined ? 1 : Number(body.indice);
    if (type === "division_add" && (!Number.isInteger(indice) || indice < 1 || indice > 5)) {
      return res.status(400).json({ error: "Posto de divisão deve ser de 1 a 5." });
    }
    const err = permissionError(actor, target);
    if (err) return res.status(403).json({ error: err });
    const divisions = sanitizeDivisions(JSON.parse(target.divisions || "{}"));
    if (type === "division_add") {
      // Posto máximo de divisão (5 = Criador) só o Dono concede, como no backend anterior.
      if (indice === 5 && actor.user_id !== OWNER_ID) {
        return res.status(403).json({ error: "Somente o Dono pode atribuir o posto máximo de divisão." });
      }
      divisions[sigla] = indice;
      queueAction = "div"; queueSigla = sigla; queueIndice = indice;
      details = { divisao: sigla, posto: indice };
    } else {
      delete divisions[sigla];
      queueAction = "divremover"; queueSigla = sigla;
      details = { divisao: sigla, removida: true };
    }
    // Divisão NUNCA mexe na patente geral (e vice-versa).
    db.prepare("UPDATE players SET divisions=?, updated_at=? WHERE user_id=?")
      .run(JSON.stringify(divisions), now(), target.user_id);
  } else if (type === "cdp") {
    const value = body.action === "semcdp" ? 0 : Number(body.value);
    if (!Number.isInteger(value) || value < 0 || value > CDP_MAX) {
      return res.status(400).json({ error: `CDP deve ser um inteiro entre 0 e ${CDP_MAX}.` });
    }
    const err = permissionError(actor, target);
    if (err) return res.status(403).json({ error: err });
    details = { de: target.cdp, para: value };
    db.prepare("UPDATE players SET cdp=?, updated_at=? WHERE user_id=?").run(value, now(), target.user_id);
    queueAction = value === 0 ? "semcdp" : "cdp"; queueValue = String(value);
  }

  const actionId = crypto.randomUUID();
  db.prepare(`INSERT INTO actions(id,target_id,target_name,action,value,sigla,indice,actor_id,actor_name,status,created_at)
              VALUES(?,?,?,?,?,?,?,?,?,'queued',?)`)
    .run(actionId, target.user_id, target.username, queueAction, queueValue, queueSigla, queueIndice,
      actor.user_id, actor.username, now());
  audit(actor, target, type, details);
  res.json({
    ok: true,
    message: "Alteração registrada na Central e enfileirada para o jogo (aplica quando o servidor do jogo sincronizar).",
    player: publicPlayer(getPlayer.get(target.user_id)),
    action: { id: actionId, status: "queued" },
  });
});

app.get("/api/admin/action/:id", requireLogin, requireAdmin, (req, res) => {
  const a = db.prepare("SELECT * FROM actions WHERE id=?").get(String(req.params.id));
  if (!a) return res.status(404).json({ error: "Solicitação não encontrada." });
  res.json({ id: a.id, status: a.status, result: a.result || null, createdAt: a.created_at, doneAt: a.done_at });
});

// ---------------------------------------------------------------------------
// Bridge backend <-> servidor Roblox (segredo em header x-segredo)
// O jogo envia perfis online + resultados, e recebe a fila de comandos.
// ---------------------------------------------------------------------------
function handleBridgeSync(req, res) {
  const body = req.body || {};
  const t = now();
  for (const p of Array.isArray(body.online) ? body.online : []) {
    const id = Number(p?.id);
    if (!Number.isInteger(id) || id <= 0 || !p?.nome) continue;
    const row = ensurePlayer({
      id, username: String(p.nome), displayName: p.displayName ? String(p.displayName) : null, verified: 1,
    });
    // Se há comando pendente para este jogador, não sobrescreve patente/
    // divisões/CDP com o estado antigo do jogo antes de o comando aplicar.
    const pending = db.prepare(
      "SELECT 1 FROM actions WHERE target_id=? AND status IN ('queued','sent') LIMIT 1"
    ).get(id);
    if (pending || id === OWNER_ID) continue;
    const updates = [];
    const params = { id, now: t };
    if (typeof p.patente === "string" && RANK_BY_NAME.has(p.patente) && p.patente !== "Dono") {
      updates.push("rank_name=@rankName", "rank_level=@rankLevel");
      params.rankName = p.patente;
      params.rankLevel = RANK_BY_NAME.get(p.patente).level;
    }
    if (p.divisoes !== undefined) {
      updates.push("divisions=@divisions");
      params.divisions = JSON.stringify(sanitizeDivisions(p.divisoes));
    }
    if (p.cdp !== undefined && Number.isInteger(Number(p.cdp)) && Number(p.cdp) >= 0 && Number(p.cdp) <= CDP_MAX) {
      updates.push("cdp=@cdp");
      params.cdp = Number(p.cdp);
    }
    if (updates.length) {
      db.prepare(`UPDATE players SET ${updates.join(",")}, updated_at=@now WHERE user_id=@id`).run(params);
    }
    void row;
  }
  for (const done of Array.isArray(body.feitos) ? body.feitos : []) {
    if (!done?.id) continue;
    const ok = done.ok !== false;
    db.prepare("UPDATE actions SET status=?, result=?, done_at=? WHERE id=?")
      .run(ok ? "done" : "failed", String(done.resultado || (ok ? "Concluído" : "Falhou")), t, String(done.id));
  }
  const rows = db.prepare(
    "SELECT * FROM actions WHERE status IN ('queued','sent') AND (sent_at=0 OR sent_at<?) ORDER BY created_at LIMIT 30"
  ).all(t - 20);
  const fila = rows.map((a) => {
    db.prepare("UPDATE actions SET status='sent', sent_at=? WHERE id=?").run(t, a.id);
    return {
      id: a.id, nome: a.target_name, targetId: a.target_id, acao: a.action,
      valor: a.value, sigla: a.sigla, indice: a.indice, por: a.actor_id,
    };
  });
  res.json({ fila });
}
app.post("/api/bridge/sync", bridgeAuth, handleBridgeSync);
app.post("/api/roblox", bridgeAuth, handleBridgeSync); // compatibilidade com o desenho anterior

app.post("/api/bridge/result", bridgeAuth, (req, res) => {
  const { id, resultado, ok } = req.body || {};
  if (!id) return res.status(400).json({ error: "Informe o id da ação." });
  const info = db.prepare("UPDATE actions SET status=?, result=?, done_at=? WHERE id=?")
    .run(ok === false ? "failed" : "done", String(resultado || "Concluído"), now(), String(id));
  if (!info.changes) return res.status(404).json({ error: "Ação não encontrada." });
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Frontend estático + fallback
// ---------------------------------------------------------------------------
app.use(express.static(path.join(__dirname, "public"), { index: "index.html", maxAge: "5m" }));
app.get("*", (req, res) => {
  if (req.path.startsWith("/api/")) return res.status(404).json({ error: "Rota não encontrada." });
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, "0.0.0.0", () =>
  console.log(`Central de Patentes ouvindo na porta ${PORT} (OAuth ${oauthConfigured ? "configurado" : "PENDENTE"})`));

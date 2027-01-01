import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import jwt from "jsonwebtoken";
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import "dotenv/config";

const app = express();
const PORT = Number(process.env.PORT || 3000);
const BRIDGE_SECRET = process.env.ROBLOX_BRIDGE_SECRET || "";
const JWT_SECRET = process.env.JWT_SECRET || "";
const OWNER_ID = Number(process.env.OWNER_USER_ID || 4416411445);
const DB_PATH = process.env.DATABASE_PATH || "./data/eb-patentes.sqlite";

if (!BRIDGE_SECRET || BRIDGE_SECRET.length < 24 || !JWT_SECRET || JWT_SECRET.length < 24) {
  throw new Error("Configure ROBLOX_BRIDGE_SECRET e JWT_SECRET com pelo menos 24 caracteres.");
}
fs.mkdirSync(path.dirname(DB_PATH), {recursive:true});
const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.exec(`
CREATE TABLE IF NOT EXISTS codes(user_id INTEGER PRIMARY KEY, code TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS profiles(user_id INTEGER PRIMARY KEY, username TEXT NOT NULL, rank_name TEXT, rank_index INTEGER DEFAULT 0, owner INTEGER DEFAULT 0, official INTEGER DEFAULT 0, cdp INTEGER DEFAULT 0, divisions TEXT DEFAULT '{}', updated_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS links(user_id INTEGER PRIMARY KEY, username TEXT NOT NULL, verified_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS actions(id TEXT PRIMARY KEY, target_name TEXT NOT NULL, action TEXT NOT NULL, value TEXT, sigla TEXT, indice INTEGER, actor_id INTEGER NOT NULL, status TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL, sent_at INTEGER DEFAULT 0);
`);
const saveProfile = db.prepare(`INSERT INTO profiles(user_id,username,rank_name,rank_index,owner,official,cdp,divisions,updated_at)
VALUES(@id,@nome,@patente,@n,@dono,@oficial,@cdp,@divisoes,@now)
ON CONFLICT(user_id) DO UPDATE SET username=excluded.username,rank_name=excluded.rank_name,rank_index=excluded.rank_index,owner=excluded.owner,official=excluded.official,cdp=excluded.cdp,divisions=excluded.divisions,updated_at=excluded.updated_at`);
const getProfile = db.prepare("SELECT * FROM profiles WHERE user_id=?");
const pendingActions = db.prepare("SELECT * FROM actions WHERE status IN ('queued','sent') AND (sent_at=0 OR sent_at<?) ORDER BY created_at LIMIT 30");
const markSent = db.prepare("UPDATE actions SET status='sent',sent_at=? WHERE id=?");
const markDone = db.prepare("UPDATE actions SET status='done',result=? WHERE id=?");
const getAction = db.prepare("SELECT * FROM actions WHERE id=?");

app.use(helmet({crossOriginResourcePolicy:false}));
const allowed = (process.env.CORS_ORIGIN || "").split(",").map(x=>x.trim()).filter(Boolean);
app.use(cors({origin(origin,cb){ if(!origin || allowed.includes(origin) || allowed.includes("*")) return cb(null,true); cb(new Error("Origem não autorizada pelo CORS.")); }}));
app.use(express.json({limit:"32kb"}));
app.use("/api", rateLimit({windowMs:60_000,limit:100,standardHeaders:true,legacyHeaders:false}));

function bridge(req,res,next) {
  if (req.get("x-segredo") !== BRIDGE_SECRET) return res.status(401).json({error:"Acesso de integração negado."});
  next();
}
function bearer(req,res,next) {
  try {
    const raw=(req.get("authorization")||"").replace(/^Bearer\s+/i,"");
    req.session=jwt.verify(raw,JWT_SECRET);
    next();
  } catch { res.status(401).json({error:"Sessão expirada. Vincule sua conta novamente."}); }
}
function admin(req,res,next) {
  const p=getProfile.get(Number(req.session.userId));
  if (!p || !(p.owner || p.rank_index>=22)) return res.status(403).json({error:"Acesso reservado à Equipe de Desenvolvimento ou superior."});
  req.actor=p; next();
}
function publicProfile(row) {
  if(!row) return null;
  return {id:row.user_id,nome:row.username,patente:row.rank_name||"Civil",n:row.rank_index||0,dono:!!row.owner,oficial:!!row.official,cdp:row.cdp||0,divisoes:JSON.parse(row.divisions||"{}"),updatedAt:row.updated_at};
}
async function robloxUser(username) {
  const r=await fetch("https://users.roblox.com/v1/usernames/users",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({usernames:[username],excludeBannedUsers:false})});
  if(!r.ok) throw new Error("Não foi possível consultar o Roblox agora.");
  const data=await r.json(); const u=data.data?.[0];
  if(!u) throw new Error("Nome de usuário Roblox não encontrado.");
  return u;
}
async function robloxDescription(userId) {
  const r=await fetch(`https://users.roblox.com/v1/users/${userId}`);
  if(!r.ok) throw new Error("Não foi possível ler a bio pública do Roblox.");
  const data=await r.json(); return data.description||"";
}

app.get("/health",(req,res)=>res.json({ok:true,service:"EB Patentes API"}));

// Chamado pelo servidor do Roblox quando um jogador usa .vincular.
app.post("/api/codigo",bridge,(req,res)=>{
  const p=req.body||{};
  if(!Number.isInteger(Number(p.id)) || !p.nome) return res.status(400).json({error:"Perfil inválido."});
  const code="EB-"+String(Math.floor(100000+Math.random()*900000));
  const now=Math.floor(Date.now()/1000);
  db.prepare("INSERT OR REPLACE INTO codes(user_id,code,expires_at,created_at) VALUES(?,?,?,?)").run(Number(p.id),code,now+1800,now);
  saveProfile.run({id:Number(p.id),nome:String(p.nome),patente:String(p.patente||"Civil"),n:Number(p.n||0),dono:p.dono?1:0,oficial:p.oficial?1:0,cdp:Number(p.cdp||0),divisoes:JSON.stringify(p.divisoes||{}),now});
  res.json({codigo:code,expiraEm:now+1800});
});

// O jogo envia perfis online e os resultados das ações da rodada anterior.
app.post("/api/roblox",bridge,(req,res)=>{
  const body=req.body||{}, now=Math.floor(Date.now()/1000);
  for(const p of (Array.isArray(body.online)?body.online:[])) {
    if(!Number.isInteger(Number(p.id)) || !p.nome) continue;
    saveProfile.run({id:Number(p.id),nome:String(p.nome),patente:String(p.patente||"Civil"),n:Number(p.n||0),dono:p.dono?1:0,oficial:p.oficial?1:0,cdp:Number(p.cdp||0),divisoes:JSON.stringify(p.divisoes||{}),now});
  }
  for(const done of (Array.isArray(body.feitos)?body.feitos:[])) {
    if(done?.id) markDone.run(String(done.resultado||"Concluído"),String(done.id));
  }
  const rows=pendingActions.all(now-20);
  const fila=rows.map(a=>{
    markSent.run(now,a.id);
    return {id:a.id,nome:a.target_name,acao:a.action,valor:a.value,sigla:a.sigla,indice:a.indice,por:a.actor_id};
  });
  res.json({fila});
});

// O código emitido pelo jogo só é aceito quando aparece na bio da conta informada.
app.post("/api/link/verify",async(req,res)=>{
  try {
    const username=String(req.body?.username||"").trim();
    if(!/^[A-Za-z0-9_]{3,20}$/.test(username)) return res.status(400).json({error:"Informe um nome de usuário Roblox válido."});
    const user=await robloxUser(username);
    const codeRow=db.prepare("SELECT * FROM codes WHERE user_id=? AND expires_at>?").get(user.id,Math.floor(Date.now()/1000));
    if(!codeRow) return res.status(400).json({error:"Não há código ativo para essa conta. Entre no jogo e use .vincular."});
    const description=await robloxDescription(user.id);
    if(!description.includes(codeRow.code)) return res.status(400).json({error:"Código não encontrado na bio. Cole o código completo na descrição do perfil e tente novamente."});
    const now=Math.floor(Date.now()/1000);
    db.prepare("INSERT OR REPLACE INTO links(user_id,username,verified_at) VALUES(?,?,?)").run(user.id,user.name,now);
    db.prepare("DELETE FROM codes WHERE user_id=?").run(user.id);
    const p=getProfile.get(user.id);
    const profile=publicProfile(p)||{id:user.id,nome:user.name,patente:"Civil",n:0,dono:false,cdp:0,divisoes:{}};
    const token=jwt.sign({userId:user.id},JWT_SECRET,{expiresIn:"12h"});
    res.json({token,profile});
  } catch(e) { res.status(502).json({error:e.message||"Falha ao verificar a conta."}); }
});

app.get("/api/me",bearer,(req,res)=>{
  const linked=db.prepare("SELECT * FROM links WHERE user_id=?").get(Number(req.session.userId));
  if(!linked) return res.status(401).json({error:"Conta não vinculada."});
  res.json({profile:publicProfile(getProfile.get(Number(req.session.userId)))||{id:linked.user_id,nome:linked.username,patente:"Civil",n:0,dono:false,cdp:0,divisoes:{}}});
});

app.get("/api/admin/search",bearer,admin,async(req,res)=>{
  try {
    const username=String(req.query.username||"").trim();
    if(!/^[A-Za-z0-9_]{3,20}$/.test(username)) return res.status(400).json({error:"Digite um nome de usuário válido."});
    const user=await robloxUser(username);
    const profile=publicProfile(getProfile.get(user.id));
    res.json({player:{userId:user.id,name:user.name,displayName:user.displayName,profile}});
  } catch(e) { res.status(404).json({error:e.message||"Jogador não encontrado."}); }
});

app.post("/api/admin/action",bearer,admin,(req,res)=>{
  const {targetName,action,value,sigla,indice}=req.body||{};
  if(!/^[A-Za-z0-9_]{3,20}$/.test(String(targetName||""))) return res.status(400).json({error:"Nome de jogador inválido."});
  if(!["definir","div","cdp","semcdp"].includes(action)) return res.status(400).json({error:"Ação não permitida."});
  if(Number(req.actor.owner)===0 && action==="definir") {
    const idx=PATENTES.indexOf(String(value));
    if(idx<0 || idx>=Number(req.actor.rank_index)) return res.status(403).json({error:"Você só pode atribuir patentes abaixo da sua."});
  }
  if(action==="div") {
    if(!DIVISIONS.includes(String(sigla)) || !Number.isInteger(Number(indice)) || Number(indice)<1 || Number(indice)>5) return res.status(400).json({error:"Divisão ou posto inválido."});
    if(Number(indice)>=4 && Number(req.actor.rank_index)<22) return res.status(403).json({error:"Somente E-D ou superior pode atribuir esse posto."});
    if(Number(indice)===5 && !req.actor.owner) return res.status(403).json({error:"Somente o dono pode atribuir Criador de divisão."});
  }
  if(action==="cdp" && (!Number.isFinite(Number(value)) || Number(value)<0 || Number(value)>720)) return res.status(400).json({error:"CDP deve ficar entre 0 e 720 horas."});
  const id=cryptoRandomId();
  const now=Math.floor(Date.now()/1000);
  db.prepare("INSERT INTO actions(id,target_name,action,value,sigla,indice,actor_id,status,created_at) VALUES(?,?,?,?,?,?,?,?,?)")
    .run(id,String(targetName),action,value===undefined?null:String(value),sigla||null,indice===undefined?null:Number(indice),Number(req.session.userId),"queued",now);
  res.json({id,status:"queued"});
});
app.get("/api/admin/action/:id",bearer,admin,(req,res)=>{
  const a=getAction.get(String(req.params.id));
  if(!a || a.actor_id!==Number(req.session.userId)) return res.status(404).json({error:"Solicitação não encontrada."});
  res.json({id:a.id,status:a.status,result:a.result||null});
});

function cryptoRandomId() {
  return randomUUID();
}
const PATENTES=["Civil","Recruta","Soldado","Cabo","3º Sargento","2º Sargento","1º Sargento","Subtenente","Aspirante","2º Tenente","1º Tenente","Capitão","Major","Tenente-Coronel","Coronel","General de Brigada","General de Divisão","General de Exército","Marechal","Sócio","Vice-Presidente","Presidente","[E-D] Equipe de Desenvolvimento","Sub-Criadores"];
const DIVISIONS=["BAC","CIE","CIGS","BPE","BFESP","OF","GD","EB"];

app.listen(PORT,"0.0.0.0",()=>console.log(`EB Patentes API ouvindo na porta ${PORT}`));

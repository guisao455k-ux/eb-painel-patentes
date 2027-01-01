(() => {
  const API = (window.EB_CONFIG?.API_BASE || "").replace(/\/$/, "");
  const $ = (id) => document.getElementById(id);
  let token = localStorage.getItem("eb_session") || "";
  let selected = null;
  const ranks = [
    "Civil","Recruta","Soldado","Cabo","3º Sargento","2º Sargento","1º Sargento","Subtenente",
    "Aspirante","2º Tenente","1º Tenente","Capitão","Major","Tenente-Coronel","Coronel",
    "General de Brigada","General de Divisão","General de Exército","Marechal","Sócio",
    "Vice-Presidente","Presidente","[E-D] Equipe de Desenvolvimento","Sub-Criadores"
  ];
  const divisions = ["BAC","CIE","CIGS","BPE","BFESP","OF","GD","EB"];
  const divisionRanks = ["Estagiário","Praças","Agentes","Sub-Criador","Criador"];

  function message(el, text, type="") { el.textContent = text; el.className = "message " + type; }
  async function request(path, options={}) {
    if (!API || API.includes("COLOQUE-SUA")) throw new Error("O endereço da API ainda não foi configurado.");
    const headers = {"Content-Type":"application/json", ...(options.headers || {})};
    if (token) headers.Authorization = "Bearer " + token;
    const response = await fetch(API + path, {...options, headers});
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "Não foi possível concluir a solicitação.");
    return data;
  }
  function showDashboard(profile) {
    $("authView").classList.add("hidden");
    $("dashboardView").classList.remove("hidden");
    $("logoutBtn").classList.remove("hidden");
    $("accountName").textContent = profile.nome || "Conta Roblox";
    $("accountRole").textContent = profile.patente || "Conta verificada";
    $("avatarInitial").textContent = (profile.nome || "R").slice(0,1).toUpperCase();
    $("myRank").textContent = profile.patente || "Civil";
    const divs = profile.divisoes || {};
    const names = Object.keys(divs).filter(k => divisions.includes(k));
    $("myDivisions").textContent = names.length ? names.map(k => `[${k}]`).join(" · ") : "Nenhuma";
    const left = Math.max(0, Number(profile.cdp || 0) - Math.floor(Date.now()/1000));
    $("myCdp").textContent = left ? `${Math.floor(left/3600)}h ${Math.floor(left%3600/60)}m` : "Liberado";
    if (profile.dono || Number(profile.n || 0) >= 22) $("adminPanel").classList.remove("hidden");
    fillSelects();
  }
  function fillSelects() {
    $("rankSelect").innerHTML = ranks.map((r,i)=>`<option value="${i}">${r}</option>`).join("");
    $("divisionSelect").innerHTML = divisions.map(d=>`<option value="${d}">${d}</option>`).join("");
    $("divisionRankSelect").innerHTML = divisionRanks.map((r,i)=>`<option value="${i+1}">${r}</option>`).join("");
  }
  async function loadSession() {
    if (!token) return;
    try { const data = await request("/api/me"); showDashboard(data.profile); }
    catch { token = ""; localStorage.removeItem("eb_session"); }
  }
  $("verifyBtn").addEventListener("click", async () => {
    const username = $("username").value.trim();
    if (!username) return message($("authMessage"), "Digite seu nome de usuário do Roblox.", "error");
    $("verifyBtn").disabled = true; $("verifyBtn").textContent = "Consultando perfil...";
    try {
      const data = await request("/api/link/verify", {method:"POST",body:JSON.stringify({username})});
      token = data.token; localStorage.setItem("eb_session", token);
      message($("authMessage"), "Perfil verificado. Acesso liberado.", "success");
      showDashboard(data.profile);
    } catch (e) { message($("authMessage"), e.message, "error"); }
    finally { $("verifyBtn").disabled = false; $("verifyBtn").innerHTML = 'Verificar perfil <span>→</span>'; }
  });
  $("logoutBtn").addEventListener("click", () => {
    token = ""; localStorage.removeItem("eb_session"); selected = null;
    $("dashboardView").classList.add("hidden"); $("authView").classList.remove("hidden"); $("logoutBtn").classList.add("hidden");
  });
  async function searchPlayer() {
    const username = $("playerSearch").value.trim();
    if (!username) return;
    $("searchBtn").disabled = true; $("playerResult").classList.remove("hidden");
    $("playerResult").textContent = "Consultando conta Roblox...";
    $("actionArea").classList.add("hidden");
    try {
      const data = await request("/api/admin/search?username="+encodeURIComponent(username));
      selected = data.player;
      $("playerResult").textContent = `Conta encontrada: @${selected.name} · ID ${selected.userId}`;
      $("targetName").textContent = selected.name;
      $("targetMeta").textContent = selected.profile?.patente || "Patente ainda não sincronizada";
      $("targetInitial").textContent = selected.name.slice(0,1).toUpperCase();
      $("actionArea").classList.remove("hidden");
    } catch(e) { $("playerResult").textContent = e.message; }
    finally { $("searchBtn").disabled = false; }
  }
  $("searchBtn").addEventListener("click", searchPlayer);
  $("playerSearch").addEventListener("keydown", e => { if (e.key === "Enter") searchPlayer(); });
  $("clearTarget").addEventListener("click", () => { selected=null; $("actionArea").classList.add("hidden"); $("playerResult").classList.add("hidden"); $("playerSearch").value=""; });
  async function submitAction(payload, label) {
    if (!selected) return;
    message($("actionMessage"), "Enviando solicitação ao servidor do jogo...");
    try {
      const data = await request("/api/admin/action", {method:"POST",body:JSON.stringify({targetName:selected.name,...payload})});
      message($("actionMessage"), "Solicitação enviada. Aguardando o Roblox confirmar...", "");
      const started = Date.now();
      let result;
      while (Date.now()-started < 65000) {
        await new Promise(resolve=>setTimeout(resolve,2200));
        result = await request("/api/admin/action/"+data.id);
        if (result.status === "done") break;
        if (result.status === "error") throw new Error(result.result || "O jogo recusou a alteração.");
      }
      if (!result || result.status !== "done") throw new Error("O jogo ainda não confirmou. Atualize a página e confira antes de repetir.");
      const finalText = result.result || label+" concluído.";
      const rejected = /não consegui|não é possível|inválid|falha|somente|apenas|abaixo da sua|fora da hierarquia|não autorizado|não pode/i.test(finalText);
      message($("actionMessage"), finalText, rejected ? "error" : "success");
    } catch(e) { message($("actionMessage"), e.message, "error"); }
  }
  $("setRankBtn").addEventListener("click", () => submitAction({action:"definir",value:ranks[Number($("rankSelect").value)]},"Patente aplicada"));
  $("setDivisionBtn").addEventListener("click", () => submitAction({action:"div",sigla:$("divisionSelect").value,indice:Number($("divisionRankSelect").value)},"Divisão aplicada"));
  $("setCdpBtn").addEventListener("click", () => {
    const hours = Number($("cdpHours").value);
    if (!Number.isFinite(hours) || hours < 0 || hours > 720) return message($("actionMessage"), "Informe um CDP entre 0 e 720 horas.", "error");
    submitAction({action:"cdp",value:hours},"CDP definido");
  });
  $("clearCdpBtn").addEventListener("click", () => submitAction({action:"semcdp"},"CDP removido"));
  loadSession();
})();

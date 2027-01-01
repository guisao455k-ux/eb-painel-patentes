--[[
	CentralBridge.server.lua — adaptador de ponte Central de Patentes <-> jogo

	ONDE COLOCAR: ServerScriptService (Script de servidor, NUNCA LocalScript).
	O segredo abaixo fica só no servidor; jogador não enxerga Script de
	ServerScriptService.

	COMO FUNCIONA:
	- A cada INTERVALO segundos, este script envia para a API os jogadores
	  online (id, nome e, SE existirem, os atributos de patente/CDP/divisões)
	  e os resultados dos comandos anteriores.
	- A API devolve a fila de comandos feitos no site:
	  acao = "definir" (patente geral), "div" (adicionar divisão),
	  "divremover" (remover divisão), "cdp" / "semcdp".
	- Cada comando é aplicado chamando as funções de LIGAÇÃO abaixo.

	⚠️ LIGAÇÃO COM O SEU JOGO (obrigatório revisar):
	Este adaptador NÃO inventa funções do seu projeto. As funções
	AplicarPatenteGeral / AplicarDivisao / RemoverDivisao / AplicarCDP vêm
	com uma implementação mínima por Attributes (CentralPatente etc.) para
	não quebrar nada, mas isso NÃO muda tag, cor nem patente de verdade.
	Para aplicar de verdade, ligue cada função ao seu sistema existente:
	  - ServerStorage.Modules.DJ        -> onde provavelmente mora a lógica
	  - ServerScriptService.DJ_Dono     -> comandos do dono (.patente etc.)
	  - ServerScriptService.Etiquetas   -> tags/cores acima da cabeça
	Exemplo (ajuste aos nomes REAIS do seu código):
	  local DJ = require(ServerStorage.Modules.DJ)
	  -- return DJ.DefinirPatente(player, patente)  -- se essa função existir
	Preserve os comandos, tags e cores que já funcionam: a ponte só chama
	o que já existe, ela não substitui nenhum sistema.

	REQUISITOS:
	- Game Settings > Security > Allow HTTP Requests = ligado.
	- SEGREDO igual ao ROBLOX_BRIDGE_SECRET configurado no Render.
]]

local HttpService = game:GetService("HttpService")
local Players = game:GetService("Players")

local SITE = "https://eb-patentes-api.onrender.com"
local SEGREDO = "COLOQUE_O_MESMO_ROBLOX_BRIDGE_SECRET_DO_RENDER"
local INTERVALO = 15 -- segundos entre sincronizações

----------------------------------------------------------------------
-- LIGAÇÃO COM O SISTEMA EXISTENTE — revise e conecte aqui.
-- Cada função deve retornar (true, "mensagem") se aplicou de verdade,
-- ou (false, "motivo") se não conseguiu. O resultado volta para a
-- Central e aparece no status da ação.
----------------------------------------------------------------------

local function AplicarPatenteGeral(player: Player, patente: string): (boolean, string)
	-- TODO (Gui): chamar a função real do seu sistema, ex.:
	--   local DJ = require(game.ServerStorage.Modules.DJ)
	--   return DJ.DefinirPatente(player, patente)
	-- e atualizar a etiqueta (ServerScriptService.Etiquetas) se ela não
	-- atualizar sozinha a partir da patente.
	player:SetAttribute("CentralPatente", patente)
	return false, "Adaptador não ligado ao sistema de patentes (só gravou atributo CentralPatente)."
end

local function AplicarDivisao(player: Player, sigla: string, posto: number): (boolean, string)
	-- TODO (Gui): ligar à divisão real. Divisão NÃO altera a patente geral.
	player:SetAttribute("CentralDivisao_" .. sigla, posto)
	return false, "Adaptador não ligado ao sistema de divisões (só gravou atributo)."
end

local function RemoverDivisao(player: Player, sigla: string): (boolean, string)
	-- TODO (Gui): remover a divisão real. NÃO altera a patente geral.
	player:SetAttribute("CentralDivisao_" .. sigla, nil)
	return false, "Adaptador não ligado ao sistema de divisões (só limpou atributo)."
end

local function AplicarCDP(player: Player, cdp: number): (boolean, string)
	-- TODO (Gui): ligar ao CDP real do jogo.
	player:SetAttribute("CentralCDP", cdp)
	return false, "Adaptador não ligado ao sistema de CDP (só gravou atributo)."
end

----------------------------------------------------------------------
-- Ponte (não precisa mexer daqui para baixo)
----------------------------------------------------------------------

local resultadosPendentes = {}

local function coletarOnline()
	local online = {}
	for _, player in ipairs(Players:GetPlayers()) do
		local item = {
			id = player.UserId,
			nome = player.Name,
			displayName = player.DisplayName,
		}
		-- Só envia o que realmente existe no jogador. Se o seu jogo guarda
		-- patente/CDP/divisões em outro lugar (DataStore, módulo DJ),
		-- leia de lá aqui — a Central não sobrescreve o que não for enviado.
		local patente = player:GetAttribute("CentralPatente")
		if typeof(patente) == "string" then
			item.patente = patente
		end
		local cdp = player:GetAttribute("CentralCDP")
		if typeof(cdp) == "number" then
			item.cdp = cdp
		end
		local divisoes = {}
		local temDivisao = false
		for _, sigla in ipairs({ "BAC", "CIE", "CIGS", "BPE", "BFESP", "OF", "GD", "EB" }) do
			local posto = player:GetAttribute("CentralDivisao_" .. sigla)
			if typeof(posto) == "number" then
				divisoes[sigla] = posto
				temDivisao = true
			end
		end
		if temDivisao then
			item.divisoes = divisoes
		end
		table.insert(online, item)
	end
	return online
end

local function aplicarComando(comando)
	local player = Players:FindFirstChild(comando.nome or "")
	-- Prefere o ID permanente quando o jogador está online com outro nome.
	if not player and comando.targetId then
		player = Players:GetPlayerByUserId(comando.targetId)
	end
	if not player then
		return false, "Jogador não está online neste servidor."
	end
	if comando.acao == "definir" then
		return AplicarPatenteGeral(player, tostring(comando.valor))
	elseif comando.acao == "div" then
		return AplicarDivisao(player, tostring(comando.sigla), tonumber(comando.indice) or 1)
	elseif comando.acao == "divremover" then
		return RemoverDivisao(player, tostring(comando.sigla))
	elseif comando.acao == "cdp" then
		return AplicarCDP(player, tonumber(comando.valor) or 0)
	elseif comando.acao == "semcdp" then
		return AplicarCDP(player, 0)
	end
	return false, "Ação desconhecida: " .. tostring(comando.acao)
end

local function sincronizar()
	local corpo = HttpService:JSONEncode({
		online = coletarOnline(),
		feitos = resultadosPendentes,
	})
	local ok, resposta = pcall(function()
		return HttpService:RequestAsync({
			Url = SITE .. "/api/bridge/sync",
			Method = "POST",
			Headers = {
				["Content-Type"] = "application/json",
				["x-segredo"] = SEGREDO,
			},
			Body = corpo,
		})
	end)
	if not ok then
		warn("[CentralBridge] Falha de HTTP:", resposta)
		return
	end
	if not resposta.Success then
		warn("[CentralBridge] API respondeu", resposta.StatusCode, resposta.Body)
		return
	end
	-- Resultados enviados com sucesso: limpa a lista.
	resultadosPendentes = {}
	local dados = HttpService:JSONDecode(resposta.Body)
	for _, comando in ipairs(dados.fila or {}) do
		local sucesso, mensagem = aplicarComando(comando)
		table.insert(resultadosPendentes, {
			id = comando.id,
			ok = sucesso,
			resultado = mensagem,
		})
		print(string.format("[CentralBridge] %s -> %s (%s)",
			tostring(comando.acao), tostring(comando.nome), tostring(mensagem)))
	end
end

if SEGREDO == "COLOQUE_O_MESMO_ROBLOX_BRIDGE_SECRET_DO_RENDER" then
	warn("[CentralBridge] Configure o SEGREDO igual ao ROBLOX_BRIDGE_SECRET do Render antes de usar.")
else
	task.spawn(function()
		while true do
			sincronizar()
			task.wait(INTERVALO)
		end
	end)
end

# Central de Patentes — Exército Brasileiro (Roblox)

Central completa com **login oficial Roblox via OAuth 2.0** (sem código na bio,
sem pedir senha), painel do jogador, painel administrativo com teto de
hierarquia validado no backend, auditoria e ponte segura com o servidor do jogo.

Este projeto unifica os dois anteriores: o desenho OAuth (PKCE + `state`) do
zip `central-patentes-oauth` e a fila de comandos/SQLite do backend que já
estava no ar (`eb-painel-patentes`), trocando a verificação por bio pelo OAuth.

## Estrutura

```
server.js                      Backend Node (Express + SQLite)
public/                        Site (HTML/CSS/JS, tema escuro roxo/lavanda)
  index.html  styles.css  app.js  config.js
roblox/CentralBridge.server.lua  Adaptador de ponte para colar no jogo
render.yaml                    Blueprint do Render (plano free)
.env.example                   Variáveis de ambiente (sem valores reais)
test/smoke.mjs                 Teste real das rotas (npm test)
```

## O que funciona

- **Entrar com Roblox**: OAuth 2.0 com PKCE (S256) e validação de `state`
  de uso único. Identidade pelo ID permanente (`sub`). Client Secret só no
  servidor. Sessão em cookie `httpOnly` (só o hash do token fica no banco).
- **Painel do jogador**: avatar, username, Display Name, ID, patente (com a
  cor da hierarquia — **[E-D] em roxo-claro**), todas as divisões, CDP e
  status de verificação.
- **Hierarquia**: Dono > Sub-Criadores > **[E-D] Equipe de Desenvolvimento** >
  Presidente > Vice-Presidente > Sócio > Diretor > Diretor-Geral >
  Superintendente > Comandante-Geral > Comandante > Coronel >
  Tenente-Coronel > Major > Capitão > … > Recruta > Civil.
- **Divisões simultâneas**: BAC, CIE, CIGS, BPE, BFESP, OF, GD, EB, cada uma
  com posto 1–5. Patente geral e divisões são independentes: mexer em uma
  nunca altera a outra.
- **Painel administrativo** ([E-D] ou superior, ou IDs em `ADMIN_USER_IDS`):
  pesquisar por username (resolve o ID permanente na API pública do Roblox),
  alterar patente, adicionar/remover divisões uma a uma, alterar CDP
  (0–720) e consultar a ficha. **Teto de permissão no backend**: ninguém
  altera quem está no mesmo nível ou acima; [E-D] não ultrapassa
  Sub-Criadores nem o Dono; o Dono é protegido de terceiros; a patente Dono
  não é concedida pelo painel; posto máximo de divisão (5) só o Dono concede.
- **Auditoria**: toda alteração registra quem fez, em quem, o quê e quando
  (aba Auditoria no painel).
- **Ponte com o jogo**: cada alteração entra numa fila; o script
  `CentralBridge` no servidor do jogo busca a fila com o segredo
  (`x-segredo`), aplica chamando o sistema existente e devolve o resultado.
  O status de cada ação (queued/sent/done/failed) é consultável.
- **Segurança**: helmet + CSP, rate limit, proteção CSRF por header,
  validação de todas as entradas no servidor, segredos só em variáveis de
  ambiente, comparação do segredo da bridge em tempo constante.
- **Sobe sem OAuth configurado**: `/health` responde e o login retorna erro
  claro de configuração pendente — dá para fazer deploy antes de criar o app.

## 1. Criar o app OAuth no Roblox (passo do dono)

1. Abra o **Creator Dashboard** → **OAuth 2.0 Apps** → criar app.
2. Escopos: **`openid`** e **`profile`** (profile exige openid).
3. **Redirect URL** exatamente:
   `https://eb-patentes-api.onrender.com/oauth/callback`
4. Copie **Client ID** e **Client Secret**.
5. Passe os dois para configurar no Render **pelo caminho seguro** (nunca
   cole o Client Secret em chat público, no site ou no GitHub).
6. Complete dados públicos do app, política de privacidade e termos se o
   processo de publicação/revisão do Roblox pedir.

Docs oficiais: https://create.roblox.com/docs/cloud/auth/oauth2-overview

## 2. Hospedar no Render (grátis)

O site e a API são servidos pelo mesmo serviço (recomendado — sem CORS):

1. Envie esta pasta para um repositório GitHub.
2. No Render: **New → Blueprint** e conecte o repositório. O `render.yaml`
   já define plano **free**, `NODE_VERSION=22` (o `better-sqlite3` quebra no
   Node 26), health check em `/health` e as variáveis.
3. Preencha no painel do Render as variáveis `sync: false`:
   `ROBLOX_CLIENT_ID`, `ROBLOX_CLIENT_SECRET`, `ROBLOX_BRIDGE_SECRET`
   (gere uma chave longa; o mesmo valor vai no script do jogo) e
   `ADMIN_USER_IDS` (opcional).
4. Deploy e confira `https://eb-patentes-api.onrender.com/health`
   (`oauthConfigured: true` quando o app OAuth estiver ligado).
5. O site abre na raiz do mesmo endereço:
   `https://eb-patentes-api.onrender.com/`

> GitHub Pages: dá para publicar uma cópia estática de `public/`, apontando
> `public/config.js` (`API_BASE`) para a API do Render e liberando a origem
> em `CORS_ORIGIN`. Não é o caminho principal: o login OAuth e os cookies
> funcionam melhor com site e API na mesma origem (Render).

### Limites honestos do plano free

- O serviço **dorme** após inatividade; o primeiro acesso demora segundos.
- **Sem disco persistente**: o SQLite fica em `/tmp` e pode **resetar**
  quando o serviço reiniciar/redeployar (patentes registradas só na Central,
  sessões e auditoria podem se perder). Para persistência de verdade:
  disco pago do Render ou banco gerenciado externo.
- Enquanto o banco resetar, a fonte que repovoa a Central é a sincronização
  do jogo (jogadores online) + novos logins OAuth.

## 3. Ligar o jogo

1. No Roblox Studio, crie um **Script** em `ServerScriptService` e cole
   `roblox/CentralBridge.server.lua`.
2. Troque `SEGREDO` pelo mesmo valor de `ROBLOX_BRIDGE_SECRET` do Render.
3. **Game Settings → Security → Allow HTTP Requests** ligado.
4. **Ligue as funções de aplicação ao seu sistema real** — o adaptador vem
   com pontos de ligação comentados (`AplicarPatenteGeral`,
   `AplicarDivisao`, `RemoverDivisao`, `AplicarCDP`) e uma implementação
   mínima por Attributes que **não** muda tag/cor/patente de verdade.
   Conecte cada função ao que já existe (`ServerStorage.Modules.DJ`,
   `ServerScriptService.DJ_Dono`, `ServerScriptService.Etiquetas`),
   preservando comandos, tags e cores. Enquanto não ligar, o resultado
   volta para a Central como falha explicada — nada é dado como aplicado
   sem ser.
5. Teste controlado: altere uma patente pelo site com o jogador online no
   jogo e confira a tag/patente dentro do jogo e o status `done` da ação.

## 4. Rodar localmente e testar

Requer Node 20+ (use 22, igual ao Render).

```bash
npm install
cp .env.example .env   # preencha; p/ OAuth local cadastre também
                       # http://localhost:3000/oauth/callback no app Roblox
npm start              # http://localhost:3000
npm test               # teste real das rotas (33 verificações)
```

O `npm test` sobe o servidor sem OAuth, semeia sessões de teste no SQLite e
verifica: `/health`, login pendente com erro claro, 401 sem login, bridge
com/sem segredo, teto de permissão do [E-D], proteção do Dono, validação de
patente/divisão/CDP, independência patente × divisões, fila da bridge,
resultado da ação e auditoria.

## Variáveis de ambiente

| Variável | Uso |
|---|---|
| `ROBLOX_CLIENT_ID` / `ROBLOX_CLIENT_SECRET` | App OAuth (Creator Dashboard) |
| `ROBLOX_REDIRECT_URI` | `https://eb-patentes-api.onrender.com/oauth/callback` |
| `SESSION_SECRET` | Chave longa das sessões |
| `ROBLOX_BRIDGE_SECRET` | Segredo da ponte com o jogo (≥ 24 caracteres) |
| `OWNER_USER_ID` | ID permanente do Dono (`4416411445`) |
| `ADMIN_USER_IDS` | IDs extras com painel admin (teto continua valendo) |
| `CORS_ORIGIN` | Origens extras (ex.: cópia no GitHub Pages) |
| `DATABASE_PATH` | Caminho do SQLite |
| `PORT` | Porta (Render define sozinho) |

## O que ainda NÃO está provado

- O login OAuth de ponta a ponta só pode ser testado depois que o app OAuth
  existir e as credenciais estiverem no Render.
- A aplicação dentro do jogo só está provada depois de ligar o adaptador
  aos scripts reais (DJ/DJ_Dono/Etiquetas) e testar com jogador online.
  Até lá, alterações valem na Central e ficam enfileiradas com status visível.

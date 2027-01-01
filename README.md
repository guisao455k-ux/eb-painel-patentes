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
public/                        Site (HTML/CSS/JS, fundo preto/verde escuro)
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
- **Hierarquia real do jogo** (lida de `ServerStorage.Modules.DJ`):
  Civil (n 0) < Recruta (1) < Soldado (2) < Cabo (3) < 3º Sargento (4) <
  2º Sargento (5) < 1º Sargento (6) < Subtenente (7) < Aspirante (8) <
  2º Tenente (9) < 1º Tenente (10) < Capitão (11) < Major (12) <
  Tenente-Coronel (13) < Coronel (14) < General de Brigada (15) <
  General de Divisão (16) < General de Exército (17) < Marechal (18) <
  Sócio (19) < Vice-Presidente (20) < Presidente (21) <
  **[E-D] Equipe de Desenvolvimento** (22, roxo-claro) <
  Sub-Criadores (23) < Dono/[D-J] Dono do Jogo (255).
  **Não existem** Comandante, Comandante-Geral, Superintendente,
  Diretor-Geral nem Diretor no jogo — foram removidos do site para a fila
  nunca mandar uma patente que `DJ.achar` não encontra.
- **Divisões simultâneas**: BAC, CIE, CIGS, BPE, BFESP, OF, GD, EB, cada uma
  com posto 1–5. Patente geral e divisões são independentes: mexer em uma
  nunca altera a outra.
- **Painel administrativo** (Sócio ou superior, ou IDs em `ADMIN_USER_IDS`):
  pesquisar por username (resolve o ID permanente na API pública do Roblox),
  alterar patente, adicionar divisões uma a uma, alterar CDP (0–720,
  **só [E-D] ou superior**, igual ao jogo) e consultar a ficha.
  **Remoção de divisão não é suportada pelo jogo** (o `DJ_Dono` só tem a
  ação `div` de aplicar posto): o site bloqueia com mensagem clara em vez
  de enfileirar um comando que falharia; para rebaixar, atribua um posto
  menor na mesma divisão. **Teto de permissão no backend** (igual ao
  `DJ_Dono.agir`): só atribui patente igual ou inferior à sua; alvo no
  mesmo nível ou acima é bloqueado (só gerencia abaixo); auto-promoção
  proibida; o Dono é protegido de terceiros. Ver seção "Atualização".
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

A ponte **já existe no jogo**, dentro do `ServerScriptService.DJ_Dono`:
a cada 15s ele faz `POST SITE + "/api/roblox"` com header `x-segredo`,
enviando `{online = [perfil], feitos = [{id, resultado}]}` e recebendo
`{fila = [{id, nome, acao, valor, sigla, indice, por}]}`. O perfil é
`{id, nome, patente, n, cdp, divisoes, dv, dr}` e as ações da fila são
`div` (aplicar divisão) ou, via `agir()`, `definir`/`cdp`/`semcdp`/
`recrutar`/`subir`/`descer`/`cf` — exatamente o formato que este backend
produz e consome. O armazenamento real é o DataStore `EB_PatentesDJ`,
chave `tostring(userId)`.

1. No `DJ_Dono`, preencher `SITE = "https://eb-patentes-api.onrender.com"`
   e `SEGREDO` com o mesmo valor de `ROBLOX_BRIDGE_SECRET` do Render
   (hoje estão vazios/placeholder no jogo).
2. **Game Settings → Security → Allow HTTP Requests** ligado e place
   publicado (privado já basta) para DataStore/HTTP funcionarem.
3. Teste controlado: altere uma patente pelo site com o jogador online no
   jogo e confira a tag/patente dentro do jogo e o status `done` da ação.

`roblox/CentralBridge.server.lua` é um adaptador antigo, anterior à leitura
dos scripts reais; com a ponte do `DJ_Dono` ele não é necessário.

## 4. Rodar localmente e testar

Requer Node 20+ (use 22, igual ao Render).

```bash
npm install
cp .env.example .env   # preencha; p/ OAuth local cadastre também
                       # http://localhost:3000/oauth/callback no app Roblox
npm start              # http://localhost:3000
npm test               # teste real das rotas (79 verificações)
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

---

## Atualização — permissões, registro real e integração pendente

### Quem pode atribuir e teto igual-ou-inferior

Podem usar os comandos de atribuição: **Sócio, Vice-Presidente, Presidente,
[E-D] Equipe de Desenvolvimento, Sub-Criadores e Criador/Dono** (IDs extras
em `ADMIN_USER_IDS` abrem o painel, mas o teto continua sendo a patente real
do ator). Regra obrigatória validada no backend:

- Administrador só atribui patente **igual ou inferior** à sua.
  Sócio não dá Presidente; Presidente não dá Sub-Criador; Sub-Criador não dá
  Criador; o Criador/Dono atribui qualquer patente.
- Alvo no **mesmo nível ou acima** do ator é bloqueado — só gerencia quem
  está abaixo (igual ao `DJ_Dono.agir`: alvo com `n >= chefe.n` é barrado).
- **CDP/semcdp só [E-D] ou superior** (`chefe.n >= 22` no jogo); Sócio,
  Vice-Presidente e Presidente recebem 403 claro.
- **Auto-promoção proibida**: ator não altera a própria patente, divisão ou
  CDP (o Dono já é o máximo e é protegido contra terceiros).
- Patente geral e divisões são independentes; múltiplas divisões simultâneas
  são preservadas ao alterar qualquer uma delas.

**Teto de posto de divisão igual ao jogo** (`DJ_Dono.aplicarDivisao`,
`teto = clamp(staff - 18, 1, 5)`): Sócio → posto 1; Vice-Presidente → 2;
Presidente → 3; [E-D] → 4; Sub-Criadores → 5; Criador/Dono → 5. Não há
regra de "posto próprio maior" — o jogo é a fonte da verdade e rejeitaria.
**Remoção de divisão**: o `DJ_Dono` não tem ação de remover na fila (só
`div` aplicar), então o site bloqueia a remoção com a mensagem "Remoção de
divisão ainda não suportada pelo jogo" e não enfileira nada.

### Registro real — nada de patente fictícia

Cada jogador tem `registroStatus` na API e na interface:

| Status | Mensagem exibida |
|---|---|
| `encontrado` | Registro encontrado. |
| `nao_encontrado` | Registro não encontrado. |
| `aguardando_sincronizacao` | Aguardando sincronização. |
| `erro` | Erro ao consultar o Roblox. |

Sem registro sincronizado do jogo, `patente`, `divisoes` e `cdp` voltam
`null`/vazios — **nunca Civil ou Recruta inventado**. Busca administrativa
não cria patente padrão. Atribuir algo a quem não tem registro marca
`aguardando_sincronizacao` até a bridge confirmar com dados do jogo.

Quando o jogo sincroniza um perfil com patente `"Civil"` e `divisoes: {}`,
isso é registro real (jogador online lido pelo sistema do jogo) e aparece
como `encontrado`. **Limitação real do jogo**: o `ler()` do DJ cria
`{n = 0}` para quem está online e não tem registro (fallback de grupo),
então um Civil sincronizado pode ser alguém sem registro no DataStore
`EB_PatentesDJ` (chave `tostring(userId)`, schema
`{n, cdp, divisoes = {sigla = indice 1..5}, dv/dr legado, f, cf}`) —
o site não tem como distinguir esse caso do Civil gravado de verdade.

### Auditoria

Toda alteração registra ator (ID e username), afetado (ID e username),
ação, patente anterior e nova (`patenteAnterior`/`patenteNova`; divisão e
CDP guardam `de`/`para` equivalentes) e data/hora (`createdAt` + `data` ISO).

### Variáveis de ambiente no Render

| Variável | Valor/uso |
|---|---|
| `ROBLOX_CLIENT_ID` / `ROBLOX_CLIENT_SECRET` | App OAuth do Creator Dashboard (secret só no Render) |
| `ROBLOX_REDIRECT_URI` | `https://eb-patentes-api.onrender.com/oauth/callback` |
| `SESSION_SECRET` | Chave longa gerada (≥ 24 caracteres) |
| `ROBLOX_BRIDGE_SECRET` | Segredo da ponte com o jogo (≥ 24; mesmo valor no script do jogo) |
| `OWNER_USER_ID` | `4416411445` |
| `ADMIN_USER_IDS` | Opcional; IDs extras com painel (teto pela patente continua valendo) |
| `CORS_ORIGIN` | `https://guisao455k-ux.github.io` (só se usar cópia no Pages) |
| `DATABASE_PATH` | `/tmp/central-patentes.sqlite` no plano free |
| `NODE_VERSION` | `22` |
| `ROBLOX_OPEN_CLOUD_API_KEY` | Chave Open Cloud **somente leitura** do DataStore (opcional; sem ela, registro só via sincronização online). Nunca no chat, navegador ou GitHub |
| `ROBLOX_UNIVERSE_ID` | `10795369870` (padrão no código) |
| `ROBLOX_DATASTORE_NAME` | `EB_PatentesDJ` (padrão no código) |

### Roblox Open Cloud — leitura offline do DataStore (implementada)

Place `132320579715583`, Universe `10795369870`.

**Para que serve:** quem já tem patente no jogo mas nunca entrou online com
a Central ligada aparecia como "Registro não encontrado" (ex.: Sub-Criador
que não sincronizou). Com a chave configurada, a busca administrativa, a
consulta de jogador e o `/api/me` leem o registro real direto do DataStore
`EB_PatentesDJ` (chave `tostring(userId)`, schema
`{n, cdp, divisoes = {sigla = indice 1..5}, dv/dr legado, f, cf}`; número
puro é o formato legado `{n = numero}`) via
`GET https://apis.roblox.com/cloud/v2/universes/{universe}/data-stores/{dataStore}/entries/{userId}`
com header `x-api-key`, escopo global, timeout de 5s.

Regras da leitura:

- **Somente leitura.** Escrita continua pela fila/bridge do jogo
  (`DJ_Dono`), que valida a hierarquia de novo dentro do Roblox — escrever
  direto no DataStore pularia essas validações.
- Achou registro → grava local como `encontrado`/sincronizado (patente pelo
  índice: `0` = Civil real, `23` = Sub-Criadores; Dono continua Dono).
- `404` → `nao_encontrado` de verdade. Erro HTTP/rede → status `erro`
  ("Erro ao consultar o Roblox.") **sem apagar** o dado local existente.
- Alteração local pendente na fila (`queued`/`sent`) **não** é
  sobrescrita: mantém `aguardando_sincronizacao` até o jogo aplicar.
- Sem chave configurada, nada muda: `/health` mostra
  `openCloudConfigured: false` e o registro só vem da sincronização online.

**Como criar a chave (Gui, uma vez só):**

1. Creator Dashboard → **Open Cloud → API Keys** → **Create API Key**.
2. Nome livre (ex.: `Central de Patentes - leitura`). Em **Access
   Permissions**, adicione o universe `10795369870` com escopo **somente
   leitura de DataStore** — `universe-datastores.objects:read` ou o
   equivalente de leitura que a tela mostrar. Não dê escopo de escrita nem
   de outros sistemas.
3. **IP allowlist:** deixe sem restrição ou `0.0.0.0/0` — o Render free
   muda de IP, então travar por IP quebraria a leitura.
4. **Validade:** a mais longa disponível (a chave é só de leitura e fica
   guardada no Render).
5. Copie a chave e coloque **somente** na variável
   `ROBLOX_OPEN_CLOUD_API_KEY` do serviço `eb-patentes-api` no Render
   (Environment), pelo painel. Nunca cole no chat, no site, no navegador
   ou no GitHub. `ROBLOX_UNIVERSE_ID` e `ROBLOX_DATASTORE_NAME` já têm os
   valores certos como padrão.
6. Depois do redeploy, confira `https://eb-patentes-api.onrender.com/health`
   com `openCloudConfigured: true` e busque um jogador com patente que
   esteja offline: deve aparecer a patente real com "Registro encontrado.".

### O que falta para fechar a integração real

Os scripts reais já foram lidos no RuStudio (`DJ`, `DJ_Dono`): DataStore
`EB_PatentesDJ`, hierarquia de 23 patentes + Civil + Dono (255), regras de
`agir()`/`aplicarDivisao` e a ponte de fila já existente no `DJ_Dono` —
este site foi alinhado a tudo isso. Falta só ligar e provar:

1. Preencher `SITE` e `SEGREDO` no `DJ_Dono` (ver seção 3) com o segredo
   igual ao `ROBLOX_BRIDGE_SECRET` do Render.
2. Publicar o place (privado já basta), ligar **Allow HTTP Requests** e
   testar com jogador online: alterar no site → conferir tag/patente no
   jogo → status `done`. Sem esse teste, a sincronização ao vivo continua
   **não provada**.

### Como publicar esta versão

Enviar `server.js`, `public/` e `test/` atualizados ao repositório
`guisao455k-ux/eb-painel-patentes` (branch `main`); o Render redeploya
sozinho pelo Blueprint. Conferir `/health` e testar login OAuth. Nenhum
deploy foi feito nesta etapa de ajustes.

### Testes desta etapa

`npm test` — **90 passaram, 0 falharam** (Node local; Open Cloud testado
com mock HTTP local, sem chave real e sem rede externa): sem chave
`openCloudConfigured: false`; com chave, busca admin lê Sub-Criador offline
(`n = 23`, divisões validadas), `404` → não encontrado de verdade, número
legado → patente pelo índice, erro `500` → status `erro` sem apagar local,
alteração pendente na fila não é sobrescrita, `/api/me` lê Civil real
offline — além de: sem registro, Civil
real, patente intermediária, Sócio/Vice/Presidente/[E-D]/Sub-Criador/Criador
com acesso, Marechal barrado, igual permitido, acima e mesmo nível negados,
auto-promoção negada, CDP só [E-D]+, teto de posto de divisão igual ao
jogo (1/2/3/4/5/5), remoção de divisão bloqueada, patentes inexistentes
(Diretor/Comandante/Superintendente) recusadas, hierarquia do `/api/meta`
com os índices reais do DJ, independência patente × divisão com várias
divisões, sincronização bridge (fila → resultado `done`) e auditoria com
anterior/nova/data.

**Não testado com o jogo real**: aplicação de patente/divisão/CDP dentro do
Roblox e sincronização ao vivo — dependem de preencher `SITE`/`SEGREDO` no
`DJ_Dono`, publicar o place, ligar HTTP Requests e testar com jogador
online. Nenhum deploy foi feito nesta etapa.

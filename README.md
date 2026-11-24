# cotaseg

Cotação de seguro auto em várias seguradoras ao mesmo tempo. O corretor preenche um formulário,
a API grava a cotação e responde na hora; workers consultam cada seguradora em paralelo, cada uma
com seu contrato, e a tela acompanha o resultado chegando.

O foco é a parte difícil: **integrar seguradoras que falham de jeitos diferentes sem que uma derrube
as outras, sem perder mensagem e sem processar nada duas vezes.**

```mermaid
flowchart LR
  W[Next.js] -->|POST /quotes + Idempotency-Key| A[API Elysia]
  A -->|1 transação: quote + results + outbox| P[(PostgreSQL)]
  R[Relay do outbox] -->|SKIP LOCKED| P
  R -->|publish + confirm| Q{{RabbitMQ provider.jobs}}
  Q --> K[Worker]
  K -->|timeout + circuit breaker| S1[Atlas]
  K --> S2[Boreal]
  K --> S3[Cobalto]
  K -->|falha transitória| RT{{retry 1s / 4s / 16s}} -->|TTL + dead-letter| Q
  K -->|esgotou| DLQ{{provider.dlq}}
  K -->|UPDATE guardado| P
  W -->|polling GET /quotes/:id| A
```

## Stack

Bun · TypeScript · ElysiaJS · Prisma · PostgreSQL · RabbitMQ (amqplib) · Next.js 15 · React 19 ·
Tailwind v4 · Zod (schemas compartilhados entre front e back) · jose (JWT) · pino · bun test · GitHub Actions.

```
apps/
  api/            Elysia: auth, cotações, admin de seguradoras, Swagger em /docs
  worker/         relay do outbox + consumidor das filas
  insurers-sim/   três seguradoras fictícias por HTTP, com falha controlável
  web/            Next.js: login, formulário, acompanhamento da cotação
packages/
  contracts/      schemas Zod e tipos usados pelo front e pelo back
  database/       schema Prisma, migrations, seed
  providers/      interface InsuranceProvider, um adapter por seguradora, circuit breaker
tests/            unit + integração com Postgres e RabbitMQ reais
```

## Rodando

Requer Bun e Docker.

```bash
cp .env.example .env
bun install
bun run infra:up          # Postgres :5434, RabbitMQ :5672 (painel em :15672, guest/guest)
bun run db:migrate
bun run db:seed           # ana@cotaseg.dev / bruno@cotaseg.dev / admin@cotaseg.dev — senha123

# um terminal para cada
bun run dev:sim
bun run dev:api           # http://localhost:4000/docs
bun run dev:worker
bun run dev:web           # http://localhost:3100
```

Para ver a resiliência funcionando, derrube uma seguradora no simulador e faça uma cotação:

```bash
curl -XPOST localhost:4100/__chaos -H 'content-type: application/json' \
  -d '{"provider":"cobalto","down":true}'          # ou {"failRate":0.5} / {"extraLatencyMs":5000}
```

## Decisões

**Seguradoras fictícias, contratos diferentes de propósito.** Atlas fala JSON em inglês com prêmio em
reais (`number`); Boreal fala português, manda centavos como `string` e recusa carro de aplicativo;
Cobalto responde `status=OK;premium=1234.56;n=6` em texto puro via GET. Cada adapter
(`packages/providers`) converte tudo para centavos inteiros e classifica o erro como **transitório**
(rede, timeout, 5xx, 429 → retry) ou **definitivo** (4xx, resposta fora do contrato → FAILED na hora).
Seguradora nova = uma classe que implementa `InsuranceProvider` + uma linha no registro + uma no seed.

**Transactional outbox em vez de publicar direto da API.** Gravar a cotação no banco e publicar no
RabbitMQ são duas escritas; se a segunda falha, a cotação fica pendurada para sempre. A API grava
a cotação, um resultado `PENDING` por seguradora ativa e um evento de outbox por resultado **na mesma
transação**. O relay publica com `FOR UPDATE SKIP LOCKED` (vários relays não publicam a mesma linha) e
só marca `published_at` depois do confirm do broker.

**Backoff com uma fila por degrau.** `provider.retry.1000ms`, `…4000ms`, `…16000ms`, cada uma com
`x-message-ttl` e dead-letter de volta para `provider.jobs`. TTL por mensagem numa fila única teria
bloqueio de cabeça de fila: uma mensagem de 16 s seguraria as de 1 s atrás dela.

**Idempotência em três pontos.**
- *HTTP:* `Idempotency-Key` obrigatória, única por corretor. Mesma chave + mesmo corpo devolve a
  cotação original (200); corpo diferente → 409. Requisições simultâneas com a mesma chave perdem no
  índice único e devolvem a vencedora — testado com 5 em paralelo.
- *Consumidor:* resultado já terminal, ou mensagem de tentativa anterior à registrada, é descartada.
- *Finalização:* `UPDATE … WHERE status IN (PENDING, RETRYING)`; se outra entrega já finalizou, conta 0
  e nada mais acontece.

**Fechar a cotação sem corrida.** A cotação vira `COMPLETED` quando o último resultado termina. Duas
seguradoras terminando juntas em `READ COMMITTED` podiam cada uma ver a outra pendente e ninguém
fechar; a finalização trava a linha da cotação (`FOR UPDATE`) antes, serializando só as seguradoras
da mesma cotação.

**Circuit breaker por seguradora, em memória do worker.** Abre após N falhas transitórias seguidas,
recusa chamadas pelo cooldown, depois libera uma chamada de teste. Com circuito aberto o resultado
vira `UNAVAILABLE` na hora, sem gastar retries. Com vários workers cada um tem o seu circuito — isso
atrasa a abertura, não tira a proteção; compartilhar via Redis seria o próximo passo se importasse.

**Concorrência controlada pelo `prefetch`** do canal (`WORKER_CONCURRENCY`, padrão 10): é o teto de
chamadas simultâneas que um worker faz às seguradoras.

**Autorização por recurso.** Corretor só lê as próprias cotações; a de outro corretor responde **404**,
não 403, para não confirmar que existe. Admin lê tudo e liga/desliga seguradoras, mas não cota.

**Login.** Senha com Argon2id (`Bun.password`), JWT HS256 de 15 min, limite de 5 tentativas por e-mail
em 15 min, e verificação de um hash qualquer quando o e-mail não existe para o tempo de resposta não
revelar quem tem conta. Login, criação de cotação e mudança em seguradora vão para `audit_logs`.

## Testes

```bash
bun run infra:up
DATABASE_URL=postgresql://cotaseg:cotaseg@localhost:5434/cotaseg_test bun run db:deploy
bun test
```

35 testes, rodando contra Postgres e RabbitMQ reais e o simulador por HTTP — nada de mock de fila
ou de banco. Os de pipeline sobem API, relay, worker e seguradoras e verificam:

- as três cotam e a cotação conclui; outbox fica todo publicado;
- seguradora fora do ar: as outras cotam, ela esgota 4 tentativas, vira `FAILED` e cai na DLQ;
- falha que se recupera no meio dos retries termina `QUOTED`;
- seguradora lenta estoura o timeout sem segurar as outras;
- após o circuito abrir, a cotação seguinte marca `UNAVAILABLE` sem chamar a seguradora;
- mensagem reentregue não processa de novo;
- recusa (`DECLINED`) não gera retry.

Os de API cobrem 401/403/404/409/422/429, idempotência (inclusive concorrente) e isolamento entre
corretores.

## Fora do escopo desta versão

Contratação e cancelamento de apólice, pagamentos com webhook, refresh token, dashboard de
indicadores, testes E2E com Playwright, OpenTelemetry e deploy na AWS. A interface
`InsuranceProvider` só tem `getQuote` por enquanto; `createPolicy`/`cancelPolicy` entram junto com a
fatia de apólices.

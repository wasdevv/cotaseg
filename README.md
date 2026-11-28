# cotaseg

Plataforma de cotação, contratação e gestão de seguro auto para corretoras que trabalham com várias seguradoras.
O corretor cota uma vez e recebe a resposta de todas. Contrata a melhor, acompanha a emissão, as parcelas e o
cancelamento, e o segurado tem o próprio acesso.

A parte difícil é o centro do projeto: **cada seguradora tem API, formato e jeito de falhar diferentes, e
nenhuma delas pode derrubar as outras, perder uma mensagem, emitir duas apólices ou cobrar duas vezes.**

| Painel | Cotação com uma seguradora fora do ar | Apólice e parcelas |
|---|---|---|
| ![Painel](docs/screenshots/painel.png) | ![Cotação](docs/screenshots/cotacao.png) | ![Apólice](docs/screenshots/apolice.png) |

> As seguradoras (Atlas, Boreal, Cobalto) e o gateway de pagamento são **fictícios**. Um simulador HTTP
> imita cada um com contrato próprio e falhas controláveis, e é contra ele que os testes rodam.

## Arquitetura

```mermaid
flowchart LR
  W[Next.js] -->|REST + JWT| A[API Elysia]
  A -->|uma transação: estado + outbox| P[(PostgreSQL)]
  R[Relay do outbox] -->|SKIP LOCKED| P
  R -->|publish + confirm| Q{{RabbitMQ}}
  Q --> K[Worker]
  K -->|timeout + circuit breaker| S[Seguradoras]
  K -->|cobrança idempotente| G[Gateway de pagamento]
  G -->|webhook assinado HMAC| A
  K -.->|conciliação de webhook perdido| G
  K -->|SES| E[E-mail]
  A -->|URL assinada| S3[(S3)]
```

Cada tipo de job (`quote`, `policy`, `payment`, `email`) tem fila principal, filas de espera para o backoff
(1s → 4s → 16s, uma fila por degrau) e DLQ. Nenhuma requisição HTTP espera seguradora nem gateway.

| Módulo | O que tem |
|---|---|
| Clientes | carteira por corretor, busca por nome/CPF, histórico de alterações, documentos (PDF/JPEG/PNG) com URL que expira, convite do segurado |
| Cotações | uma requisição consulta todas as seguradoras ativas em paralelo; comparação e linha do tempo ao vivo |
| Seguradoras | adapter por seguradora (Strategy + Adapter), timeout configurável no painel, circuit breaker |
| Apólices | contratação, emissão assíncrona idempotente, recusa, cancelamento, renovação |
| Pagamentos | parcelas, cobrança no gateway, webhook assinado, conciliação, nova tentativa após recusa |
| Administração | usuários e convites, perfis ADMIN/BROKER/CUSTOMER, liga/desliga seguradora |
| Relatórios | painel com conversão, receita e latência p95 por seguradora; relatório mensal em CSV |
| Auditoria | quem fez o quê, quando, com antes/depois; tela de operação com o que está parado |

## Stack

Bun · TypeScript · ElysiaJS · Prisma · PostgreSQL · RabbitMQ · Next.js 15 · React 19 · Tailwind v4 ·
Redis · Zod (schemas compartilhados entre front e back) · pino · OpenTelemetry · Sentry (opcional) ·
Playwright · Docker · Terraform (AWS: ECS Fargate, RDS, Amazon MQ, ElastiCache, S3, SES, ALB, ACM) ·
GitHub Actions.

```
apps/
  api/            Elysia: auth, clientes, cotações, apólices, pagamentos, painel, admin, Swagger em /docs
  worker/         relay do outbox, consumidores por tipo de job, agendador de cobrança, conciliação
  insurers-sim/   três seguradoras fictícias + gateway de pagamento sandbox, com falhas controláveis
  web/            Next.js
packages/
  contracts/      schemas Zod e tipos usados no front e no back
  database/       schema Prisma, migrations, seed, outbox
  providers/      interface InsuranceProvider, adapters, circuit breaker
  billing/        parcelas, cliente do gateway, assinatura de webhook, liquidação
  observability/  logger, métricas Prometheus, Sentry
infra/terraform/  AWS
tests/            unitários e integração (Postgres e RabbitMQ reais)
e2e/              Playwright
```

## Rodando

Requer Bun ≥ 1.4 e Docker.

```bash
cp .env.example .env
bun install
bun run infra:up          # Postgres :5434, RabbitMQ :5672 (painel :15672), Redis :6379, S3 :9090, Jaeger :16686
bun run db:migrate
bun run db:seed           # ana@cotaseg.dev, bruno@cotaseg.dev (corretores), admin@cotaseg.dev — senha123

bun run dev:sim           # um terminal para cada
bun run dev:api           # http://localhost:4000/docs
bun run dev:worker
bun run dev:web           # http://localhost:3100
```

Ou tudo em contêineres: `docker compose --profile app up -d --build` (o front sobe na porta `WEB_PORT`, padrão 3100).

Para ver a resiliência, derrube algo no simulador e use a tela:

```bash
curl -XPOST localhost:4100/__chaos -H 'content-type: application/json' -d '{"provider":"cobalto","down":true}'
curl -XPOST localhost:4100/__chaos -H 'content-type: application/json' -d '{"provider":"atlas","slowAfterIssueMs":5000}'
curl -XPOST localhost:4100/__chaos/gateway -H 'content-type: application/json' -d '{"dropWebhooks":true}'
```

## Testes

```bash
DATABASE_URL=postgresql://cotaseg:cotaseg@localhost:5434/cotaseg_test bun run db:deploy   # uma vez
bun test                  # 119 testes: unitários + integração contra Postgres, RabbitMQ e o simulador por HTTP
bun run test:e2e          # 12 cenários Playwright com a pilha inteira, desktop e 390px
```

Nada de mock de banco ou de fila. Os testes de ponta a ponta sobem API, relay, worker, RabbitMQ e o simulador, e
verificam entre outras coisas:

- uma seguradora fora do ar não impede as outras, esgota os retries e cai na DLQ;
- seguradora lenta estoura o timeout sem segurar as outras; circuito aberto nem chama;
- **a seguradora emite, mas a resposta estoura o timeout: o retry recebe a mesma apólice** (o simulador
  confere que houve duas chamadas e uma emissão só);
- emissão sem confirmação fica `PROCESSING` com o erro à vista, e o admin reprocessa;
- webhook duplicado: um evento, um pagamento, uma linha de auditoria; webhook perdido: a conciliação liquida;
- assinatura errada ou replay antigo no webhook → 401 e nada gravado;
- refresh token reapresentado depois de rotacionado derruba a família inteira de sessões;
- cinco requisições simultâneas com a mesma `Idempotency-Key` criam uma cotação só;
- corretor não vê cliente, cotação, apólice nem parcela de outro (404, não 403);
- números do painel conferidos contra uma carteira gravada à mão.

## Carga

`bun run load -- --users 50 --count 2000` cria 2.000 cotações (6.000 chamadas a seguradoras) por 50
clientes HTTP simultâneos e mede até o pipeline zerar. Medido numa máquina de desenvolvimento (16 núcleos,
WSL2), tudo local, com as seguradoras simuladas respondendo em 40–700 ms:

| `WORKER_CONCURRENCY` | API: `POST /quotes` | p99 da API | Pipeline drenado em | Vazão do pipeline |
|---|---|---|---|---|
| 10 | 476 req/s | 194 ms | 157,8 s | 12,7 cotações/s |
| 50 | 418 req/s | 164 ms | 32,7 s | 61,1 cotações/s |
| 100 | 428 req/s | 168 ms | 17,4 s | 114,8 cotações/s |

A API aceita a cotação em ~100 ms independente de quantas estejam na fila: o custo é gravar estado e
outbox, não falar com a seguradora. O pipeline cresce quase linear com a concorrência porque o gargalo é a
espera pela seguradora (Lei de Little: ~250 ms médios × 10 em voo ≈ 40 chamadas/s ≈ 13 cotações/s). Depois
de cada rodada, conferido no banco: 6.000 resultados, nenhuma cotação com resultado faltando ou duplicado,
nenhuma concluída duas vezes, outbox zerado.

O teste de carga achou dois bugs, corrigidos: o worker morria se o RabbitMQ aceitasse o healthcheck antes
de aceitar AMQP (agora tenta de novo com espera crescente), e ficava vivo sem consumir nada se a conexão
caísse depois (agora sai com código 1 para o ECS ou o compose subir outro).

## Decisões

**Outbox transacional.** Gravar no banco e publicar no RabbitMQ são duas escritas; se a segunda falha, a
cotação fica pendurada. Todo job nasce na mesma transação do estado que o originou, e um relay publica com
`FOR UPDATE SKIP LOCKED`, marcando a linha só depois do confirm do broker.

**Idempotência em cada borda.** HTTP: `Idempotency-Key` por usuário (mesmo corpo devolve o original, corpo
diferente → 409). Seguradora: a emissão leva o id da apólice como chave. Gateway: a cobrança leva
`parcela:tentativa`. Consumidor: `UPDATE ... WHERE status IN (...)`, então a reentrega não muda nada.

**Falha sem confirmação não vira recusa.** Se a seguradora não respondeu, não dá para dizer que não emitiu.
A apólice fica `PROCESSING` com `lastError`, aparece na tela de operação, e o reprocesso é seguro pela chave.

**Fechar a cotação sem corrida.** O último resultado fecha a cotação; a finalização trava a linha da cotação
(`FOR UPDATE`) para duas seguradoras terminando juntas não verem uma à outra pendente.

**Webhook: assinatura sobre o corpo cru**, tolerância de 5 minutos contra replay, registro do evento pela
chave do gateway e liquidação na mesma transação. Webhook e conciliação usam a mesma função de liquidação.

**Sessão.** Argon2id; access token JWT de 15 min só em memória no front; refresh em cookie `HttpOnly`,
`SameSite=Lax`, restrito a `/auth`, rotacionado a cada uso, com detecção de reuso. Recuperação de senha
guarda só o hash do token, vale 30 min e derruba as sessões. Limite de 5 tentativas de login por e-mail.

**Autorização por recurso.** Cada consulta passa pelo recorte do perfil (admin tudo, corretor a carteira,
segurado o que é dele). Fora do recorte a resposta é 404, para não confirmar que o recurso existe.

**Dinheiro em centavos inteiros**, do adapter ao banco. Parcelas somam exatamente o prêmio (resto na
primeira); vencimento respeita fim de mês. Taxa sem base aparece como "—", não como 0%.

**Observabilidade.** Um trace OpenTelemetry atravessa front → API → outbox → RabbitMQ → worker → seguradora:
a API continua o `traceparent` recebido, grava-o no payload do job, e o worker abre o span do job e um span
por chamada externa (seguradora, gateway, e-mail). Os retries entram no mesmo trace. Instrumentação manual,
porque o Bun não roda a auto-instrumentação do Node; sem `OTEL_EXPORTER_OTLP_ENDPOINT` os spans são no-op.
`x-request-id` também vai para o job, ligando os logs. Métricas Prometheus por rota (padrão, nunca a URL com
id), por seguradora e por tipo de job; backlog do outbox e estado dos circuitos como gauges. Logs com
redação de token, senha e CPF.

**Estado compartilhado no Redis.** Circuit breaker e limite de login valem para todas as réplicas: falhas
vistas por workers diferentes somam, e no meio-aberto só uma chamada de teste passa no conjunto (transições
atômicas em Lua, relógio do próprio Redis). Com o Redis fora, cada processo cai para a versão local e avisa.

## Deploy na AWS

`infra/terraform` descreve VPC em duas AZs, ALB com TLS, ECS Fargate (api, worker, web, sim) com Service
Connect, RDS Postgres, Amazon MQ, S3, SES com DKIM, Secrets Manager e papéis IAM mínimos. O workflow
`Deploy` (manual, atrás do ambiente `production`) usa OIDC, publica as imagens com a tag do commit, roda a
migração como tarefa avulsa e só atualiza os serviços se ela sair com código 0.

## Limites conhecidos

- Seguradoras e gateway são simulados. O adapter S3 roda nos testes contra um S3 compatível (s3mock), que não
  verifica assinatura nem expiração da URL — isso quem garante é o S3. O envio por SES (`SesMailer`) não é
  exercitado; em dev e nos testes o e-mail vai para o log.
- A infraestrutura foi validada com `terraform validate`, nunca aplicada.
- Os números de carga são de uma máquina local com seguradoras simuladas; não medem rede real nem RDS.

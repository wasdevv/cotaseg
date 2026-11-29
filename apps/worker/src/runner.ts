import type { ConfirmChannel } from "amqplib";
import { captureError, childContext, contextFrom, SpanKind, SpanStatusCode, tracer, type Context } from "@cotaseg/observability";
import type { Logger } from "pino";
import { queues, type JobKind } from "./topology";

/** Falha que vale tentar de novo. `data` chega intacto em onRetry/onDead. */
export class Transient extends Error {
  constructor(
    message: string,
    readonly data: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "Transient";
  }
}

export type Job<T> = T & { attempt: number; traceId?: string; traceparent?: string };

export interface JobHandler<T> {
  kind: JobKind;
  /**
   * Resolve = ack. Lança Transient (ou qualquer erro) = retry com backoff, depois DLQ.
   * `ctx` é o contexto do span do job: chamadas externas abrem spans filhos dele.
   */
  handle(job: Job<T>, log: Logger, ctx: Context): Promise<void>;
  onRetry?(job: Job<T>, err: Transient, log: Logger): Promise<void>;
  /** Tentativas esgotadas: registrar o estado final antes de a mensagem ir para a DLQ. */
  onDead?(job: Job<T>, err: Transient, log: Logger): Promise<void>;
}

/**
 * Consome a fila de um tipo de job. Todo efeito (retry, DLQ, estado no banco) termina antes
 * do ack, então queda do processo no meio só causa reentrega — e os handlers são idempotentes.
 * Erro inesperado (banco fora, bug) segue o mesmo caminho do transitório: backoff e, no fim,
 * DLQ — mensagem venenosa não fica girando para sempre.
 */
export type JobOutcome = "ok" | "retry" | "dead" | "requeued";

export async function consume<T>(
  ch: ConfirmChannel,
  h: JobHandler<T>,
  retryDelaysMs: number[],
  baseLog: Logger,
  inflight: Set<Promise<unknown>>,
  observe: (kind: string, outcome: JobOutcome, seconds: number) => void = () => {},
) {
  const q = queues(h.kind);
  const { consumerTag } = await ch.consume(q.main, (msg) => {
    if (!msg) return;
    // Rastreia o job em andamento para o shutdown esperar por ele antes de fechar o canal.
    const p = run(msg).finally(() => inflight.delete(p));
    inflight.add(p);
  });
  return consumerTag;

  async function run(msg: import("amqplib").ConsumeMessage) {
    let job: Job<T>;
    try {
      job = { attempt: 1, ...JSON.parse(msg.content.toString()) };
    } catch {
      baseLog.error({ kind: h.kind }, "mensagem ilegível descartada");
      return ch.nack(msg, false, false);
    }
    const log = baseLog.child({ kind: h.kind, attempt: job.attempt, traceId: job.traceId });
    const started = performance.now();
    // Mesmo trace da requisição que criou o job, em todas as tentativas: o retry aparece
    // como mais um span do mesmo trace, não como um trace novo e solto.
    const span = tracer().startSpan(
      `${h.kind} job`,
      { kind: SpanKind.CONSUMER, attributes: { "messaging.system": "rabbitmq", "messaging.destination.name": q.main, "cotaseg.attempt": job.attempt } },
      contextFrom(job.traceparent),
    );
    const done = (outcome: JobOutcome) => {
      observe(h.kind, outcome, (performance.now() - started) / 1000);
      span.setAttribute("cotaseg.outcome", outcome);
      if (outcome !== "ok") span.setStatus({ code: SpanStatusCode.ERROR, message: outcome });
      span.end();
    };
    const ctx = childContext(span);

    try {
      await h.handle(job, log, ctx);
      done("ok");
      return ch.ack(msg);
    } catch (raw) {
      span.recordException(raw as Error);
      const err = raw instanceof Transient ? raw : new Transient(`erro interno: ${(raw as Error).message}`);
      if (!(raw instanceof Transient)) {
        log.error({ err: raw }, "erro inesperado no handler");
        captureError(raw, { kind: h.kind, traceId: job.traceId });
      }
      try {
        const delay = retryDelaysMs[job.attempt - 1];
        if (delay !== undefined) {
          log.warn({ err: err.message, delay }, "falha transitória, reagendando");
          await h.onRetry?.(job, err, log);
          ch.sendToQueue(q.retry(delay), Buffer.from(JSON.stringify({ ...job, attempt: job.attempt + 1 })), { persistent: true });
          done("retry");
        } else {
          log.error({ err: err.message }, "tentativas esgotadas, indo para a DLQ");
          await h.onDead?.(job, err, log);
          ch.sendToQueue(q.dlq, Buffer.from(JSON.stringify({ ...job, error: err.message })), { persistent: true });
          done("dead");
        }
        await ch.waitForConfirms();
        ch.ack(msg);
      } catch (fatal) {
        // Nem o retry deu para registrar (broker/banco fora): devolve e tenta mais tarde.
        log.error({ err: fatal }, "falha ao reagendar, devolvendo à fila");
        done("requeued");
        await Bun.sleep(1_000);
        try {
          ch.nack(msg, false, true);
        } catch {
          // Canal já fechado: o broker reentrega sozinho a mensagem sem ack.
        }
      }
    }
  }
}

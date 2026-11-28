import type { PrismaClient } from "@cotaseg/database";
import type { Mailer } from "../mailer";
import { inSpan, SpanKind } from "@cotaseg/observability";
import { Transient, type JobHandler } from "../runner";

/**
 * Envio de e-mail é at-least-once: se o processo cair entre o SES aceitar e o UPDATE, o
 * e-mail sai duas vezes. Para mensagens transacionais (redefinição, confirmação) é o lado
 * certo do trade-off — perder o e-mail é pior que repeti-lo.
 */
export function emailHandler(db: PrismaClient, mailer: Mailer): JobHandler<{ emailId: string }> {
  return {
    kind: "email",
    async handle(job, _log, ctx) {
      const email = await db.email.findUnique({ where: { id: job.emailId } });
      if (!email || email.status === "SENT") return;
      try {
        const { messageId } = await inSpan("email send", ctx, { "cotaseg.email_id": email.id }, () =>
          mailer.send({ to: email.to, subject: email.subject, text: email.text }),
        SpanKind.CLIENT);
        await db.email.update({ where: { id: email.id }, data: { status: "SENT", sentAt: new Date(), providerMessageId: messageId, error: null } });
      } catch (err) {
        throw new Transient(`envio falhou: ${(err as Error).message}`);
      }
    },
    async onDead(job, err) {
      await db.email.update({ where: { id: job.emailId }, data: { status: "FAILED", error: err.message } });
    },
  };
}

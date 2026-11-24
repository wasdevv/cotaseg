import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import type { Logger } from "pino";

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(mail: OutgoingMail): Promise<{ messageId: string }>;
}

/** Dev e testes: registra no log e guarda em memória (os testes leem `sent`). */
export class MemoryMailer implements Mailer {
  readonly sent: OutgoingMail[] = [];
  constructor(private readonly log?: Logger) {}
  async send(mail: OutgoingMail) {
    this.sent.push(mail);
    this.log?.info({ to: mail.to, subject: mail.subject, text: mail.text }, "e-mail (dev)");
    return { messageId: `dev-${this.sent.length}` };
  }
}

export class SesMailer implements Mailer {
  private readonly client: SESv2Client;
  constructor(
    private readonly from: string,
    region = process.env.AWS_REGION ?? "us-east-1",
  ) {
    this.client = new SESv2Client({ region });
  }
  async send(mail: OutgoingMail) {
    const out = await this.client.send(
      new SendEmailCommand({
        FromEmailAddress: this.from,
        Destination: { ToAddresses: [mail.to] },
        Content: { Simple: { Subject: { Data: mail.subject, Charset: "UTF-8" }, Body: { Text: { Data: mail.text, Charset: "UTF-8" } } } },
      }),
    );
    return { messageId: out.MessageId ?? "" };
  }
}

export function mailerFromEnv(log: Logger): Mailer {
  return process.env.MAILER === "ses" ? new SesMailer(process.env.MAIL_FROM ?? "no-reply@cotaseg.dev") : new MemoryMailer(log);
}

import { mkdir } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Onde moram os documentos dos clientes. O front nunca recebe a chave, só uma URL que expira.
 * Não há delete: remover documento é lógico (deleted_at), o arquivo fica para a auditoria.
 */
export interface Storage {
  put(key: string, data: Blob): Promise<void>;
  /** URL de download válida por `expiresIn` segundos. */
  signedUrl(key: string, expiresIn: number, fileName: string): string;
}

/** `attachment` com nome ASCII de reserva e o nome real em UTF-8 (RFC 6266/5987): "CNH João.pdf" chega certo. */
export function contentDisposition(fileName: string) {
  const ascii = fileName.normalize("NFD").replace(/[^\x20-\x7e]/g, "").replace(/["\\]/g, "") || "documento";
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

export interface S3Options {
  bucket: string;
  region?: string;
  /** S3 compatível (s3mock em dev/testes). Na AWS, omitido: usa o endpoint regional e as credenciais da tarefa. */
  endpoint?: string;
  accessKeyId?: string;
  secretAccessKey?: string;
}

/** Produção: S3 pelo cliente nativo do Bun, URL pré-assinada do próprio S3. */
export class S3Storage implements Storage {
  private readonly s3: Bun.S3Client;
  constructor(o: S3Options) {
    this.s3 = new Bun.S3Client(o);
  }
  async put(key: string, data: Blob) {
    await this.s3.write(key, data, { type: data.type });
  }
  signedUrl(key: string, expiresIn: number, fileName: string) {
    return this.s3.presign(key, { expiresIn, contentDisposition: contentDisposition(fileName) });
  }
}

/**
 * Dev e testes: disco local, com URL assinada por HMAC e com validade — o mesmo contrato da
 * URL pré-assinada do S3, servida pela rota GET /files/*.
 */
export class LocalStorage implements Storage {
  private readonly root: string;
  constructor(
    root: string,
    private readonly baseUrl: string,
    private readonly secret: string,
  ) {
    this.root = resolve(root);
  }

  path(key: string) {
    const p = resolve(join(this.root, key));
    if (!p.startsWith(this.root + sep)) throw new Error("chave fora do diretório de armazenamento");
    return p;
  }
  async put(key: string, data: Blob) {
    const p = this.path(key);
    await mkdir(dirname(p), { recursive: true });
    await Bun.write(p, data);
  }

  private sign(key: string, exp: number) {
    return createHmac("sha256", this.secret).update(`${key}\n${exp}`).digest("base64url");
  }
  signedUrl(key: string, expiresIn: number, fileName: string) {
    const exp = Math.floor(Date.now() / 1000) + expiresIn;
    const qs = new URLSearchParams({ exp: String(exp), sig: this.sign(key, exp), name: fileName });
    return `${this.baseUrl}/files/${key}?${qs}`;
  }
  verify(key: string, exp: string, sig: string) {
    const e = Number(exp);
    if (!Number.isInteger(e) || e < Date.now() / 1000) return false;
    const a = Buffer.from(this.sign(key, e));
    const b = Buffer.from(sig);
    return a.length === b.length && timingSafeEqual(a, b);
  }
}

export function storageFromEnv(baseUrl: string, secret: string, env = process.env): Storage {
  if (!env.S3_BUCKET) return new LocalStorage(env.STORAGE_DIR ?? "storage", baseUrl, secret);
  return new S3Storage({
    bucket: env.S3_BUCKET,
    region: env.AWS_REGION,
    endpoint: env.S3_ENDPOINT,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
  });
}

/** Tipo real pelos primeiros bytes — não confia no content-type nem na extensão do upload. */
export function sniff(bytes: Uint8Array): { type: string; ext: string } | null {
  const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (starts(0x25, 0x50, 0x44, 0x46, 0x2d)) return { type: "application/pdf", ext: "pdf" };
  if (starts(0xff, 0xd8, 0xff)) return { type: "image/jpeg", ext: "jpg" };
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { type: "image/png", ext: "png" };
  return null;
}

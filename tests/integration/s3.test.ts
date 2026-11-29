import { beforeEach, describe, expect, test } from "bun:test";
import { contentDisposition, S3Storage } from "../../apps/api/src/storage";
import { client, cpf, db, makeApp, quotePayload, resetDb } from "../helpers";

/**
 * O adapter S3 contra um S3 de verdade em contêiner (s3mock). Prova a fiação nossa — chave,
 * tipo, nome do arquivo, bytes, URL pré-assinada. Expiração e assinatura quem garante é o S3;
 * o s3mock não as verifica, então isso NÃO é testado aqui.
 */
const s3 = new S3Storage({
  bucket: "cotaseg-test",
  endpoint: process.env.S3_ENDPOINT ?? "http://localhost:9090",
  accessKeyId: "test",
  secretAccessKey: "test",
  region: "us-east-1",
});
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x25, 0xe2, 0xe3, 0x0a]);

test("grava, gera URL pré-assinada e devolve os mesmos bytes, tipo e nome", async () => {
  const key = `customers/${crypto.randomUUID()}/doc.pdf`;
  await s3.put(key, new Blob([PDF], { type: "application/pdf" }));
  const url = s3.signedUrl(key, 60, "CNH João.pdf");
  expect(url).toContain("X-Amz-Signature=");
  expect(url).toContain("X-Amz-Expires=60");

  const res = await fetch(url);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("application/pdf");
  expect(res.headers.get("content-disposition")).toBe(contentDisposition("CNH João.pdf"));
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(PDF);
});

test("nome com acento e aspas vira cabeçalho válido, com o nome real em UTF-8", () => {
  expect(contentDisposition('CNH "João".pdf')).toBe(`attachment; filename="CNH Joao.pdf"; filename*=UTF-8''CNH%20%22Jo%C3%A3o%22.pdf`);
});

describe("fluxo de documentos da API com S3", () => {
  const app = makeApp({}, { storage: s3 });
  const { req, token } = client(app);
  beforeEach(resetDb);

  test("upload pela API vai para o bucket e o download pela URL devolve o arquivo", async () => {
    const t = await token("ana@t.dev");
    await req("POST", "/quotes", { token: t, key: "k", body: quotePayload() });
    const customer = await db.customer.findFirstOrThrow({ where: { cpf: cpf() } });

    const form = new FormData();
    form.append("kind", "CRLV");
    form.append("file", new File([PDF], "crlv.pdf", { type: "application/pdf" }));
    const up = await req("POST", `/customers/${customer.id}/documents`, { token: t, body: form });
    expect(up.status).toBe(201);
    const doc = (await up.json()) as { id: string };
    const stored = await db.customerDocument.findUniqueOrThrow({ where: { id: doc.id } });
    expect(stored.storageKey).toStartWith(`customers/${customer.id}/`);

    const { url } = (await (await req("GET", `/customers/${customer.id}/documents/${doc.id}/url`, { token: t })).json()) as { url: string };
    expect(url).toStartWith("http://localhost:9090/cotaseg-test/");
    const dl = await fetch(url);
    expect(new Uint8Array(await dl.arrayBuffer())).toEqual(PDF);
  });
});

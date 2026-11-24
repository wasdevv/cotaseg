export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export const problem = (status: number, message: string, details?: unknown) =>
  json(status, { error: message, ...(details ? { details } : {}) });

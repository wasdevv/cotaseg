import { ProviderError } from "./types";

/** fetch que traduz falha de rede, timeout e status HTTP em ProviderError classificado. */
export async function call(url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal });
  } catch (err) {
    const name = (err as Error).name;
    const msg = name === "TimeoutError" || name === "AbortError" ? "timeout" : `network: ${(err as Error).message}`;
    throw new ProviderError(msg, true);
  }
  if (res.status >= 500 || res.status === 429) throw new ProviderError(`HTTP ${res.status}`, true);
  if (!res.ok) throw new ProviderError(`HTTP ${res.status}`, false);
  return res;
}

export function malformed(provider: string, detail: string): never {
  throw new ProviderError(`${provider}: resposta fora do contrato (${detail})`, false);
}

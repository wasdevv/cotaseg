"use client";

const BASE = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export type Role = "ADMIN" | "BROKER" | "CUSTOMER";
export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: Role;
}

/**
 * Access token só em memória (some ao fechar a aba, fora do alcance de quem lê o storage).
 * O refresh mora num cookie HttpOnly que o JS nunca vê; /auth/refresh troca um pelo outro.
 */
let accessToken: string | null = null;
let refreshing: Promise<SessionUser | null> | null = null;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

async function raw(path: string, init: RequestInit = {}) {
  const isForm = init.body instanceof FormData;
  return fetch(`${BASE}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      ...(isForm ? {} : { "content-type": "application/json" }),
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      ...init.headers,
    },
  });
}

/**
 * Um refresh por vez: duas abas ou dois requests disparando refresh juntos apresentariam
 * o mesmo cookie duas vezes, e a API trataria o segundo como roubo (reuso) e derrubaria a sessão.
 */
export function refreshSession(): Promise<SessionUser | null> {
  refreshing ??= (async () => {
    try {
      const res = await raw("/auth/refresh", { method: "POST" });
      if (!res.ok) {
        accessToken = null;
        return null;
      }
      const body = (await res.json()) as { token: string; user: SessionUser };
      accessToken = body.token;
      return body.user;
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res = await raw(path, init);
  if (res.status === 401 && !path.startsWith("/auth/")) {
    if (await refreshSession()) res = await raw(path, init);
    else if (typeof window !== "undefined") window.location.href = "/login";
  }
  if (res.headers.get("content-type")?.includes("text/csv")) {
    if (!res.ok) throw new ApiError(res.status, `HTTP ${res.status}`);
    return (await res.blob()) as T;
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? `HTTP ${res.status}`, body.details);
  return body as T;
}

export async function login(email: string, password: string) {
  const body = await api<{ token: string; user: SessionUser }>("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
  accessToken = body.token;
  return body.user;
}

export async function logout() {
  await api("/auth/logout", { method: "POST" }).catch(() => {});
  accessToken = null;
}

export const post = <T,>(path: string, body?: unknown, headers?: Record<string, string>) =>
  api<T>(path, { method: "POST", body: body instanceof FormData ? body : JSON.stringify(body ?? {}), headers });
export const patch = <T,>(path: string, body: unknown) => api<T>(path, { method: "PATCH", body: JSON.stringify(body) });
export const del = <T,>(path: string) => api<T>(path, { method: "DELETE" });

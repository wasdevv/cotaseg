"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "./api";

/** GET com estado de carregamento/erro e `reload`. `path` null = não busca ainda. */
export function useApi<T>(path: string | null, opts: { pollMs?: number; until?: (d: T) => boolean } = {}) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    if (!path) return;
    try {
      setData(await api<T>(path));
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [path]);

  useEffect(() => {
    setLoading(true);
    void load();
  }, [load]);

  const { pollMs, until } = opts;
  useEffect(() => {
    if (!pollMs || !data || until?.(data)) return;
    const t = setTimeout(load, pollMs);
    return () => clearTimeout(t);
  }, [pollMs, until, data, load]);

  return { data, error, loading, reload: load };
}

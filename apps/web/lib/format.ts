export const brl = (cents: number | null | undefined) =>
  cents == null ? "—" : (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export const pct = (v: number | null | undefined) => (v == null ? "—" : `${(v * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`);

export const date = (v: string | Date | null | undefined) =>
  v == null ? "—" : new Date(v).toLocaleDateString("pt-BR", { timeZone: "UTC" });

export const dateTime = (v: string | Date | null | undefined) =>
  v == null ? "—" : new Date(v).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });

export const cpfMask = (cpf: string) => cpf.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4");

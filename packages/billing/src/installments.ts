/**
 * Divide o prêmio em parcelas inteiras de centavos. O resto da divisão vai na primeira:
 * a soma sempre bate com o prêmio, sem centavo perdido em arredondamento.
 */
export function splitInstallments(totalCents: number, n: number, firstDue: Date) {
  if (!Number.isInteger(totalCents) || totalCents <= 0) throw new Error("prêmio inválido");
  if (!Number.isInteger(n) || n < 1) throw new Error("número de parcelas inválido");
  const base = Math.floor(totalCents / n);
  const rest = totalCents - base * n;
  return Array.from({ length: n }, (_, i) => ({
    number: i + 1,
    amountCents: base + (i === 0 ? rest : 0),
    dueDate: addMonths(firstDue, i),
  }));
}

/** Soma meses mantendo o dia, ou o último dia do mês quando ele não existe (31/01 → 28/02). */
export function addMonths(d: Date, months: number) {
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d.getUTCDate(), lastDay)));
}

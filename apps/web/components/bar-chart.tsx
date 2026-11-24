"use client";

import { useState } from "react";

/**
 * Barras de uma série só (small multiple): sem legenda, o título nomeia a série.
 * Cor da série 1 da paleta validada para fundo escuro; texto sempre em tinta neutra.
 * Barras finas com 2px de folga, topo arredondado em 4px e base reta no eixo.
 */
const SERIES = "#3987e5";
const H = 140;
const PAD_TOP = 16;
const PAD_BOTTOM = 20;

function barPath(x: number, y: number, w: number, h: number) {
  const r = Math.min(4, w / 2, h);
  const base = y + h;
  return `M${x},${base} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${base} Z`;
}

export function BarChart({ title, data, format = (v) => String(v) }: { title: string; data: { label: string; value: number }[]; format?: (v: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...data.map((d) => d.value));
  const width = 600;
  const slot = width / Math.max(1, data.length);
  const barW = Math.max(2, slot - 2);
  const plotH = H - PAD_TOP - PAD_BOTTOM;
  const total = data.reduce((a, d) => a + d.value, 0);
  const h = hover === null ? null : data[hover];

  return (
    <figure className="rounded-lg border border-zinc-800 bg-zinc-900 p-4">
      <figcaption className="mb-2 flex items-baseline justify-between gap-2">
        <span className="font-semibold text-zinc-200">{title}</span>
        <span className="text-xs tabular-nums text-zinc-400">
          {h ? `${h.label}: ${format(h.value)}` : `total no período: ${format(total)}`}
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${width} ${H}`} className="h-36 w-full" role="img" aria-label={`${title}: total ${format(total)}`} onMouseLeave={() => setHover(null)}>
        <line x1={0} x2={width} y1={H - PAD_BOTTOM} y2={H - PAD_BOTTOM} stroke="#3f3f46" strokeWidth={1} />
        <text x={0} y={10} fontSize={10} fill="#a1a1aa">
          máx. {format(max)}
        </text>
        {data.map((d, i) => {
          const bh = (d.value / max) * plotH;
          const x = i * slot + 1;
          return (
            <g key={d.label}>
              {d.value > 0 && <path d={barPath(x, H - PAD_BOTTOM - bh, barW, bh)} fill={SERIES} opacity={hover === null || hover === i ? 1 : 0.45} />}
              {/* Alvo de hover da altura toda: maior que a barra, inclusive nas de valor zero. */}
              <rect x={i * slot} y={0} width={slot} height={H} fill="transparent" onMouseEnter={() => setHover(i)}>
                <title>{`${d.label}: ${format(d.value)}`}</title>
              </rect>
            </g>
          );
        })}
        <text x={0} y={H - 4} fontSize={10} fill="#a1a1aa">
          {data[0]?.label}
        </text>
        <text x={width} y={H - 4} fontSize={10} fill="#a1a1aa" textAnchor="end">
          {data.at(-1)?.label}
        </text>
      </svg>
      <details className="mt-2 text-xs text-zinc-400">
        <summary className="cursor-pointer">Ver como tabela</summary>
        <table className="mt-2 w-full tabular-nums">
          <tbody>
            {data.map((d) => (
              <tr key={d.label}>
                <td className="py-0.5">{d.label}</td>
                <td className="text-right text-zinc-200">{format(d.value)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

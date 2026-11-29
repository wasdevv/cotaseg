import { expect, test } from "bun:test";
import { Registry } from "@cotaseg/observability";

test("contador, gauge e histograma no formato do Prometheus", () => {
  const r = new Registry();
  const c = r.counter("jobs_total", "jobs");
  const g = r.gauge("backlog", "fila");
  const h = r.histogram("dur_seconds", "duração", [0.1, 1]);
  c.inc({ kind: "quote" });
  c.inc({ kind: "quote" });
  g.set(7);
  h.observe(0.05, { route: "/x" });
  h.observe(0.5, { route: "/x" });
  const out = r.render();
  expect(out).toContain('jobs_total{kind="quote"} 2');
  expect(out).toContain("backlog 7");
  expect(out).toContain('dur_seconds_bucket{route="/x",le="0.1"} 1');
  expect(out).toContain('dur_seconds_bucket{route="/x",le="1"} 2');
  expect(out).toContain('dur_seconds_bucket{route="/x",le="+Inf"} 2');
  expect(out).toContain('dur_seconds_count{route="/x"} 2');
});

test("label com aspas e quebra de linha é escapada", () => {
  const r = new Registry();
  r.counter("x", "x").inc({ v: 'a"b\nc' });
  expect(r.render()).toContain('x{v="a\\"b\\nc"} 1');
});

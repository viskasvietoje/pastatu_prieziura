"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { Supplier } from "@prisma/client";
import { SUPPLIERS } from "@/lib/suppliers";
import { longMonth, shortMonth, yearOf, type MonthKey, type Range } from "./period-picker";

/** Fixed categorical slots: a supplier keeps its color whatever is shown. */
export const SUPPLIER_COLOR: Record<Supplier, string> = {
  ESO: "#257de0",
  ENEFIT: "#f47230",
  MIESTO_GIJOS: "#00b894",
  VILNIAUS_VANDENYS: "#f2a600",
};
const SINGLE_COLOR = "#257de0";

export type ChartInvoice = {
  supplier: Supplier;
  key: MonthKey;
  netMilli: number;
  totalMilli: number;
  kwh: number | null;
  quantity: number | null;
};

type Metric = "cost" | "price" | "elec" | "heat" | "water";
type Kind = "stacked" | "grouped" | "line" | "area" | "share";
type Group = "month" | "quarter" | "year";

const METRICS: Array<{ id: Metric; label: string }> = [
  { id: "cost", label: "Išlaidos, €" },
  { id: "price", label: "Elektros tarifas, €/kWh" },
  { id: "elec", label: "Elektra, kWh (ESO)" },
  { id: "heat", label: "Šiluma, kWh (Miesto gijos)" },
  { id: "water", label: "Vanduo, m³ (Vilniaus vandenys)" },
];
const KINDS: Array<{ id: Kind; label: string }> = [
  { id: "stacked", label: "Sudėti stulpeliai" },
  { id: "grouped", label: "Stulpeliai greta" },
  { id: "line", label: "Linijos" },
  { id: "area", label: "Plotai" },
  { id: "share", label: "Dalys" },
];
const GROUPS: Array<{ id: Group; label: string }> = [
  { id: "month", label: "Mėnesiai" },
  { id: "quarter", label: "Ketvirčiai" },
  { id: "year", label: "Metai" },
];

type Series = { id: string; label: string; color: string };
type Bucket = { key: string; label: string; sub: string | null; title: string; values: Record<string, number | null> };

const eur = new Intl.NumberFormat("lt-LT", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = new Intl.NumberFormat("lt-LT", { maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat("lt-LT", { notation: "compact", maximumFractionDigits: 1 });

function buckets(range: Range, group: Group) {
  const out: Array<{ key: string; label: string; sub: string | null; title: string; months: MonthKey[] }> = [];
  for (let k = range.from; k <= range.to; k++) {
    const y = yearOf(k);
    const q = Math.floor((k % 12) / 3);
    const key = group === "month" ? String(k) : group === "quarter" ? `${y}-Q${q}` : String(y);
    const last = out[out.length - 1];
    if (last?.key === key) {
      last.months.push(k);
      continue;
    }
    out.push(
      group === "month"
        ? { key, label: shortMonth(k), sub: k % 12 === 0 || k === range.from ? String(y) : null, title: longMonth(k), months: [k] }
        : group === "quarter"
          ? { key, label: `${["I", "II", "III", "IV"][q]} ketv.`, sub: q === 0 || k === range.from ? String(y) : null, title: `${y} m. ${["I", "II", "III", "IV"][q]} ketv.`, months: [k] }
          : { key, label: String(y), sub: null, title: `${y} m.`, months: [k] }
    );
  }
  return out;
}

/** A round axis maximum and its ticks. */
function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const top = Math.ceil(max / step) * step;
  return Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
}

export function SupplierChart({
  invoices,
  prices,
  range,
  withVat,
}: {
  invoices: ChartInvoice[];
  prices: Map<MonthKey, number>;
  range: Range;
  withVat: boolean;
}) {
  const [metric, setMetric] = useState<Metric>("cost");
  const [kind, setKind] = useState<Kind>("stacked");
  const [group, setGroup] = useState<Group>("month");
  const [hidden, setHidden] = useState<Set<Supplier>>(new Set());

  const multi = metric === "cost";
  const kinds = multi ? KINDS : KINDS.filter((k) => k.id === "stacked" || k.id === "line" || k.id === "area");
  const shownKind: Kind = kinds.some((k) => k.id === kind) ? kind : "stacked";

  const { series, data } = useMemo(() => {
    const bs = buckets(range, group);
    const inv = invoices.filter((i) => i.key >= range.from && i.key <= range.to);
    if (metric === "cost") {
      const series: Series[] = SUPPLIERS.filter((s) => !hidden.has(s.id)).map((s) => ({ id: s.id, label: s.name, color: SUPPLIER_COLOR[s.id] }));
      const data: Bucket[] = bs.map((b) => ({
        ...b,
        values: Object.fromEntries(
          series.map((s) => {
            const xs = inv.filter((i) => i.supplier === s.id && b.months.includes(i.key));
            return [s.id, xs.length ? xs.reduce((a, i) => a + (withVat ? i.totalMilli : i.netMilli), 0) / 1000 : null];
          })
        ),
      }));
      return { series, data };
    }
    const label = METRICS.find((m) => m.id === metric)!.label;
    const series: Series[] = [{ id: metric, label, color: SINGLE_COLOR }];
    const data: Bucket[] = bs.map((b) => {
      let v: number | null = null;
      if (metric === "price") {
        // Over a quarter or a year: the months' average.
        const ps = b.months.map((k) => prices.get(k)).filter((p): p is number => p !== undefined);
        v = ps.length ? ps.reduce((a, p) => a + p, 0) / ps.length / 1e6 : null;
      } else {
        const supplier: Supplier = metric === "elec" ? "ESO" : metric === "heat" ? "MIESTO_GIJOS" : "VILNIAUS_VANDENYS";
        const xs = inv.filter((i) => i.supplier === supplier && b.months.includes(i.key));
        const val = (i: ChartInvoice) => (metric === "elec" ? i.kwh : i.quantity);
        const known = xs.filter((i) => val(i) !== null);
        v = known.length ? known.reduce((a, i) => a + val(i)!, 0) : null;
      }
      return { ...b, values: { [metric]: v } };
    });
    return { series, data };
  }, [invoices, prices, range, group, metric, hidden, withVat]);

  const fmt = (v: number) => (metric === "price" ? `${v.toLocaleString("lt-LT", { minimumFractionDigits: 3, maximumFractionDigits: 3 })} €/kWh` : metric === "cost" ? `${eur.format(v)} €` : `${num.format(v)} ${metric === "water" ? "m³" : "kWh"}`);
  const empty = data.every((b) => Object.values(b.values).every((v) => v === null));

  return (
    <div className="panel supplier-chart-panel">
      <div className="chart-controls">
        <label className="chart-control">
          <span>Rodiklis</span>
          <select value={metric} onChange={(e) => setMetric(e.target.value as Metric)}>
            {METRICS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <label className="chart-control">
          <span>Grafikas</span>
          <select value={shownKind} onChange={(e) => setKind(e.target.value as Kind)}>
            {kinds.map((k) => (
              <option key={k.id} value={k.id}>
                {multi ? k.label : k.id === "stacked" ? "Stulpeliai" : k.label}
              </option>
            ))}
          </select>
        </label>
        {shownKind !== "share" && (
          <label className="chart-control">
            <span>Grupuoti</span>
            <select value={group} onChange={(e) => setGroup(e.target.value as Group)}>
              {GROUPS.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {multi && (
        <div className="chart-legend" role="group" aria-label="Tiekėjai">
          {SUPPLIERS.map((s) => {
            const off = hidden.has(s.id);
            return (
              <button
                key={s.id}
                type="button"
                className={`legend-item${off ? " off" : ""}`}
                aria-pressed={!off}
                onClick={() =>
                  setHidden((h) => {
                    const n = new Set(h);
                    if (off) n.delete(s.id);
                    else if (n.size < SUPPLIERS.length - 1) n.add(s.id);
                    return n;
                  })
                }
              >
                <span className={shownKind === "line" ? "key-line" : "key-rect"} style={{ background: SUPPLIER_COLOR[s.id] }} />
                {s.name}
              </button>
            );
          })}
        </div>
      )}

      {empty ? (
        <div className="chart-empty muted">Pasirinktam laikotarpiui duomenų nėra.</div>
      ) : shownKind === "share" ? (
        <ShareBar series={series} data={data} fmt={fmt} />
      ) : (
        <Plot series={series} data={data} kind={multi ? shownKind : shownKind === "stacked" ? "grouped" : shownKind} fmt={fmt} metric={metric} averaged={metric === "price" && group !== "month"} />
      )}
    </div>
  );
}

/** One whole split into the suppliers' parts, with the figures beside. */
function ShareBar({ series, data, fmt }: { series: Series[]; data: Bucket[]; fmt: (v: number) => string }) {
  const totals = series.map((s) => ({ ...s, v: data.reduce((a, b) => a + (b.values[s.id] ?? 0), 0) }));
  const all = totals.reduce((a, s) => a + s.v, 0);
  const parts = totals.filter((s) => s.v > 0);
  return (
    <div className="share">
      <div className="share-bar" role="img" aria-label="Tiekėjų dalys">
        {parts.map((s) => (
          <div key={s.id} className="share-seg" style={{ flexGrow: s.v, background: s.color }} title={`${s.label}: ${fmt(s.v)} (${((s.v / all) * 100).toLocaleString("lt-LT", { maximumFractionDigits: 1 })} %)`} />
        ))}
      </div>
      <ul className="share-list">
        {totals.map((s) => (
          <li key={s.id}>
            <span className="key-rect" style={{ background: s.color }} />
            <span className="share-name">{s.label}</span>
            <strong>{fmt(s.v)}</strong>
            <span className="share-pct">{all > 0 ? `${((s.v / all) * 100).toLocaleString("lt-LT", { maximumFractionDigits: 1 })} %` : "—"}</span>
          </li>
        ))}
        <li className="share-total">
          <span />
          <span className="share-name">Iš viso</span>
          <strong>{fmt(all)}</strong>
          <span className="share-pct">100 %</span>
        </li>
      </ul>
    </div>
  );
}

const H = 300;
const M = { top: 16, right: 16, bottom: 40, left: 64 };

function Plot({
  series,
  data,
  kind,
  fmt,
  metric,
  averaged,
}: {
  series: Series[];
  data: Bucket[];
  kind: Exclude<Kind, "share">;
  fmt: (v: number) => string;
  metric: Metric;
  averaged: boolean;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(320, e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const stacked = kind === "stacked" || kind === "area";
  const max = Math.max(
    0,
    ...data.map((b) =>
      stacked ? series.reduce((a, s) => a + (b.values[s.id] ?? 0), 0) : Math.max(0, ...series.map((s) => b.values[s.id] ?? 0))
    )
  );
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1];
  const iw = width - M.left - M.right;
  const ih = H - M.top - M.bottom;
  const band = iw / data.length;
  const y = (v: number) => M.top + ih - (v / top) * ih;
  const cx = (i: number) => M.left + band * i + band / 2;
  const tickLabel = (v: number) =>
    metric === "price" ? v.toLocaleString("lt-LT", { minimumFractionDigits: 2, maximumFractionDigits: 3 }) : top >= 10000 ? compact.format(v) : num.format(v);
  // Thin the x labels so they never collide.
  const every = Math.max(1, Math.ceil(46 / band));

  const marks: React.ReactNode[] = [];
  if (kind === "stacked" || kind === "grouped") {
    const n = kind === "grouped" ? series.length : 1;
    const bw = Math.max(3, Math.min(24, (band * 0.7 - (n - 1) * 2) / n));
    data.forEach((b, i) => {
      let base = 0;
      const visible = series.filter((s) => (b.values[s.id] ?? 0) > 0);
      visible.forEach((s, j) => {
        const v = b.values[s.id]!;
        const x = kind === "grouped" ? cx(i) - (n * bw + (n - 1) * 2) / 2 + series.indexOf(s) * (bw + 2) : cx(i) - bw / 2;
        const y0 = y(base);
        const y1 = y(base + v);
        // Stacks: a 2px surface gap above each lower segment; the top one gets the rounded end.
        const gap = kind === "stacked" && j < visible.length - 1 ? 2 : 0;
        const roundTop = kind === "grouped" || j === visible.length - 1;
        marks.push(<path key={`${b.key}-${s.id}`} d={barPath(x, y1 + gap, bw, Math.max(0, y0 - y1 - gap), roundTop ? 4 : 0)} fill={s.color} />);
        if (kind === "stacked") base += v;
      });
    });
  } else {
    let below = data.map(() => 0);
    series.forEach((s) => {
      const vals = data.map((b) => b.values[s.id]);
      const tops = vals.map((v, i) => (v === null ? null : (kind === "area" ? below[i] : 0) + v));
      const pts = tops.map((t, i) => (t === null ? null : ([cx(i), y(t)] as const)));
      const segments: Array<Array<readonly [number, number]>> = [];
      pts.forEach((p) => {
        if (!p) segments.push([]);
        else (segments[segments.length - 1] ?? segments[segments.push([]) - 1]).push(p);
      });
      if (kind === "area") {
        const lower = below;
        segments.forEach((seg, si) => {
          if (seg.length < 2) return;
          const idx = seg.map((p) => Math.round((p[0] - M.left - band / 2) / band));
          const bottom = idx.map((i) => [cx(i), y(lower[i])] as const).reverse();
          marks.push(<path key={`${s.id}-a${si}`} d={`M${[...seg, ...bottom].map((p) => p.join(",")).join("L")}Z`} fill={s.color} opacity={0.14} />);
        });
        below = below.map((b, i) => b + (vals[i] ?? 0));
      }
      segments.forEach((seg, si) => {
        if (seg.length > 1)
          marks.push(<path key={`${s.id}-l${si}`} d={`M${seg.map((p) => p.join(",")).join("L")}`} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />);
      });
      pts.forEach((p, i) => {
        const lonely = p && !pts[i - 1] && !pts[i + 1];
        if (p && (lonely || hover === i || data.length <= 18))
          marks.push(<circle key={`${s.id}-d${i}`} cx={p[0]} cy={p[1]} r={hover === i ? 5 : 4} fill={s.color} stroke="#fff" strokeWidth={2} />);
      });
    });
  }

  const hb = hover !== null ? data[hover] : null;
  const total = hb ? series.reduce((a, s) => a + (hb.values[s.id] ?? 0), 0) : 0;
  // The tooltip sits beside the hovered column, never over it.
  const tipX = hover !== null ? cx(hover) : 0;
  const tipStyle: React.CSSProperties =
    tipX + band / 2 + 240 < width ? { left: tipX + Math.max(band / 2, 8) + 8, top: M.top } : { right: width - tipX + Math.max(band / 2, 8) + 8, top: M.top };

  return (
    <div className="plot" ref={wrap} onMouseLeave={() => setHover(null)}>
      <svg width={width} height={H} role="img" aria-label="Grafikas">
        {ticks.map((t) => (
          <g key={t}>
            <line x1={M.left} x2={width - M.right} y1={y(t)} y2={y(t)} stroke="#e9edf3" strokeWidth={1} />
            <text x={M.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="axis-text">
              {tickLabel(t)}
            </text>
          </g>
        ))}
        {hover !== null && (kind === "stacked" || kind === "grouped") && (
          <rect x={M.left + band * hover} y={M.top} width={band} height={ih} fill="#f1f4f9" />
        )}
        {marks}
        {hover !== null && (kind === "line" || kind === "area") && (
          <line x1={cx(hover)} x2={cx(hover)} y1={M.top} y2={M.top + ih} stroke="#9aa6b8" strokeWidth={1} />
        )}
        <line x1={M.left} x2={width - M.right} y1={M.top + ih} y2={M.top + ih} stroke="#c9d1dd" strokeWidth={1} />
        {data.map((b, i) =>
          i % every === 0 || b.sub ? (
            <g key={b.key}>
              <text x={cx(i)} y={M.top + ih + 16} textAnchor="middle" className="axis-text">
                {i % every === 0 ? b.label : ""}
              </text>
              {b.sub && (
                <text x={cx(i)} y={M.top + ih + 31} textAnchor="middle" className="axis-text axis-year">
                  {b.sub}
                </text>
              )}
            </g>
          ) : null
        )}
        {data.map((b, i) => (
          <rect
            key={`hit-${b.key}`}
            x={M.left + band * i}
            y={M.top}
            width={band}
            height={ih}
            fill="transparent"
            tabIndex={0}
            aria-label={`${b.title}: ${series.map((s) => `${s.label} ${b.values[s.id] === null ? "—" : fmt(b.values[s.id]!)}`).join(", ")}`}
            onMouseEnter={() => setHover(i)}
            onFocus={() => setHover(i)}
            onBlur={() => setHover(null)}
          />
        ))}
      </svg>
      {hb && (
        <div className="chart-tip" style={tipStyle}>
          <div className="chart-tip-title">{hb.title}</div>
          {series.map((s) => (
            <div key={s.id} className="chart-tip-row">
              <span className="key-line" style={{ background: s.color }} />
              <strong>{hb.values[s.id] === null ? "—" : fmt(hb.values[s.id]!)}</strong>
              {series.length > 1 && <span className="muted">{s.label}</span>}
            </div>
          ))}
          {series.length > 1 && (
            <div className="chart-tip-row chart-tip-total">
              <span />
              <strong>{fmt(total)}</strong>
              <span className="muted">iš viso</span>
            </div>
          )}
          {averaged && <div className="muted">mėnesių vidurkis</div>}
        </div>
      )}
    </div>
  );
}

/** A bar growing up from the baseline: rounded data end, square at the base. */
function barPath(x: number, yTop: number, w: number, h: number, r: number) {
  if (h <= 0) return "";
  const rr = Math.min(r, w / 2, h);
  return `M${x},${yTop + h}V${yTop + rr}Q${x},${yTop} ${x + rr},${yTop}H${x + w - rr}Q${x + w},${yTop} ${x + w},${yTop + rr}V${yTop + h}Z`;
}

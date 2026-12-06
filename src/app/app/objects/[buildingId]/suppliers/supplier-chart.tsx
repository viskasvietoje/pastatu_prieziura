"use client";

import { useEffect, useRef, useState } from "react";
import type { Supplier } from "@prisma/client";
import { SUPPLIERS } from "@/lib/suppliers";
import {
  longMonth,
  shortMonth,
  yearOf,
  type MonthKey,
  type Range,
} from "./period-picker";

/** Fixed categorical slots: a supplier keeps its color whatever is shown. */
export const SUPPLIER_COLOR: Record<Supplier, string> = {
  ESO: "#257de0",
  ENEFIT: "#f47230",
  MIESTO_GIJOS: "#00b894",
  VILNIAUS_VANDENYS: "#f2a600",
};

export type ChartInvoice = {
  supplier: Supplier;
  key: MonthKey;
  netMilli: number;
  totalMilli: number;
};

type Metric = "all" | "electricity" | "heating" | "water";
type Kind = "stacked" | "grouped" | "line" | "area" | "pie" | "share";
type Group = "month" | "quarter" | "year";

/** What each choice shows: the suppliers whose invoices make it up. */
const METRICS: Array<{ id: Metric; label: string; suppliers: Supplier[] }> = [
  {
    id: "all",
    label: "Visos išlaidos",
    suppliers: ["ESO", "ENEFIT", "MIESTO_GIJOS", "VILNIAUS_VANDENYS"],
  },
  {
    id: "electricity",
    label: "Elektra (ESO ir Enefit)",
    suppliers: ["ESO", "ENEFIT"],
  },
  {
    id: "heating",
    label: "Šildymas (Miesto gijos)",
    suppliers: ["MIESTO_GIJOS"],
  },
  {
    id: "water",
    label: "Vanduo (Vilniaus vandenys)",
    suppliers: ["VILNIAUS_VANDENYS"],
  },
];
const KINDS: Array<{ id: Kind; label: string; multi?: boolean }> = [
  { id: "stacked", label: "Stulpeliai" },
  { id: "grouped", label: "Stulpeliai greta", multi: true },
  { id: "line", label: "Linijos" },
  { id: "area", label: "Plotai" },
  { id: "pie", label: "Skritulinė", multi: true },
  { id: "share", label: "Dalys", multi: true },
];
const GROUPS: Array<{ id: Group; label: string }> = [
  { id: "month", label: "Mėnesiai" },
  { id: "quarter", label: "Ketvirčiai" },
  { id: "year", label: "Metai" },
];

type Series = { id: string; label: string; color: string };
type Bucket = {
  key: string;
  label: string;
  sub: string | null;
  title: string;
  values: Record<string, number | null>;
};

const eur = new Intl.NumberFormat("lt-LT", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const num = new Intl.NumberFormat("lt-LT", { maximumFractionDigits: 0 });
const compact = new Intl.NumberFormat("lt-LT", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const pct = (v: number) =>
  `${v.toLocaleString("lt-LT", { maximumFractionDigits: 1 })} %`;

function buckets(range: Range, group: Group) {
  const out: Array<{
    key: string;
    label: string;
    sub: string | null;
    title: string;
    months: MonthKey[];
  }> = [];
  for (let k = range.from; k <= range.to; k++) {
    const y = yearOf(k);
    const q = Math.floor((k % 12) / 3);
    const key =
      group === "month"
        ? String(k)
        : group === "quarter"
          ? `${y}-Q${q}`
          : String(y);
    const last = out[out.length - 1];
    if (last?.key === key) {
      last.months.push(k);
      continue;
    }
    out.push(
      group === "month"
        ? {
            key,
            label: shortMonth(k),
            sub: k % 12 === 0 || k === range.from ? String(y) : null,
            title: longMonth(k),
            months: [k],
          }
        : group === "quarter"
          ? {
              key,
              label: `${["I", "II", "III", "IV"][q]} ketv.`,
              sub: q === 0 || k === range.from ? String(y) : null,
              title: `${y} m. ${["I", "II", "III", "IV"][q]} ketv.`,
              months: [k],
            }
          : { key, label: String(y), sub: null, title: `${y} m.`, months: [k] },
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
  range,
  withVat,
  filters,
}: {
  invoices: ChartInvoice[];
  range: Range;
  withVat: boolean;
  /** The period and VAT controls, shown first in the controls row. */
  filters: React.ReactNode;
}) {
  const [metric, setMetric] = useState<Metric>("all");
  const [kind, setKind] = useState<Kind>("stacked");
  const [group, setGroup] = useState<Group>("month");
  const [hidden, setHidden] = useState<Set<Supplier>>(new Set());

  const chosen = METRICS.find((m) => m.id === metric)!;
  const multi = chosen.suppliers.length > 1;
  const kinds = KINDS.filter((k) => multi || !k.multi);
  const shownKind: Kind = kinds.some((k) => k.id === kind) ? kind : "stacked";
  const visibleKey = chosen.suppliers.filter((s) => !hidden.has(s)).join(",");
  const visible = visibleKey.split(",") as Supplier[];

  // Cheap to work out on every render.
  const { series, data, order } = (() => {
    const bs = buckets(range, group);
    const inv = invoices.filter(
      (i) => i.key >= range.from && i.key <= range.to,
    );
    // Largest supplier of the period first: the bottom of a stack, the first
    // part, the first legend entry. Colors stay with the supplier.
    const totalOf = (id: Supplier) =>
      inv
        .filter((i) => i.supplier === id)
        .reduce((a, i) => a + (withVat ? i.totalMilli : i.netMilli), 0);
    const order = SUPPLIERS.map((s) => s.id).sort(
      (a, b) => totalOf(b) - totalOf(a),
    );
    const series: Series[] = order
      .filter((id) => visible.includes(id))
      .map((id) => ({
        id,
        label: SUPPLIERS.find((s) => s.id === id)!.name,
        color: SUPPLIER_COLOR[id],
      }));
    const data: Bucket[] = bs.map((b) => ({
      ...b,
      values: Object.fromEntries(
        series.map((s) => {
          const xs = inv.filter(
            (i) => i.supplier === s.id && b.months.includes(i.key),
          );
          return [
            s.id,
            xs.length
              ? xs.reduce(
                  (a, i) => a + (withVat ? i.totalMilli : i.netMilli),
                  0,
                )
              : null,
          ];
        }),
      ),
    }));
    return { series, data, order };
  })();

  // Values are kept in milli-euros (whole numbers) so sums agree with the table to the cent.
  const fmt = (v: number) => `${eur.format(v / 1000)} €`;
  const empty = data.every((b) =>
    Object.values(b.values).every((v) => v === null),
  );
  const whole = shownKind === "pie" || shownKind === "share";

  return (
    <div className="panel supplier-chart-panel">
      <div className="chart-controls">
        {filters}
        <span className="chart-controls-gap" />
        <label className="chart-control">
          <span>Rodyti</span>
          <select
            value={metric}
            onChange={(e) => setMetric(e.target.value as Metric)}
          >
            {METRICS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <label className="chart-control">
          <span>Grafikas</span>
          <select
            value={shownKind}
            onChange={(e) => setKind(e.target.value as Kind)}
          >
            {kinds.map((k) => (
              <option key={k.id} value={k.id}>
                {k.label}
              </option>
            ))}
          </select>
        </label>
        {!whole && (
          <label className="chart-control">
            <span>Grupuoti</span>
            <select
              value={group}
              onChange={(e) => setGroup(e.target.value as Group)}
            >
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
          {order
            .filter((id) => chosen.suppliers.includes(id))
            .map((id) => SUPPLIERS.find((s) => s.id === id)!)
            .map((s) => {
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
                    else if (visible.length > 1) n.add(s.id);
                    return n;
                  })
                }
              >
                <span
                  className={shownKind === "line" ? "key-line" : "key-rect"}
                  style={{ background: SUPPLIER_COLOR[s.id] }}
                />
                {s.name}
              </button>
            );
          })}
        </div>
      )}

      {empty ? (
        <div className="chart-empty muted">
          Pasirinktam laikotarpiui sąskaitų nėra.
        </div>
      ) : shownKind === "pie" ? (
        <Pie series={series} data={data} fmt={fmt} />
      ) : shownKind === "share" ? (
        <ShareBar series={series} data={data} fmt={fmt} />
      ) : (
        <Plot
          series={series}
          data={data}
          kind={!multi && shownKind === "stacked" ? "grouped" : shownKind}
          fmt={fmt}
        />
      )}
    </div>
  );
}

type Part = Series & { v: number };
/** The period's total per supplier, largest first. */
const partsOf = (series: Series[], data: Bucket[]): Part[] =>
  series
    .map((s) => ({
      ...s,
      v: data.reduce((a, b) => a + (b.values[s.id] ?? 0), 0),
    }))
    .sort((a, b) => b.v - a.v);

function PartsList({
  parts,
  fmt,
}: {
  parts: Part[];
  fmt: (v: number) => string;
}) {
  const all = parts.reduce((a, s) => a + s.v, 0);
  return (
    <ul className="share-list">
      {parts.map((s) => (
        <li key={s.id}>
          <span className="key-rect" style={{ background: s.color }} />
          <span className="share-name">{s.label}</span>
          <strong>{fmt(s.v)}</strong>
          <span className="share-pct">
            {all > 0 ? pct((s.v / all) * 100) : "—"}
          </span>
        </li>
      ))}
      <li className="share-total">
        <span />
        <span className="share-name">Iš viso</span>
        <strong>{fmt(all)}</strong>
        <span className="share-pct">100 %</span>
      </li>
    </ul>
  );
}

/** The period's total as a pie: one slice per supplier, a surface gap between slices. */
function Pie({
  series,
  data,
  fmt,
}: {
  series: Series[];
  data: Bucket[];
  fmt: (v: number) => string;
}) {
  const parts = partsOf(series, data);
  const all = parts.reduce((a, s) => a + s.v, 0);
  const [hover, setHover] = useState<string | null>(null);
  const R = 120;
  const C = R + 8;
  const shown = parts.filter((p) => p.v > 0);
  // Each slice starts where the ones before it end (clockwise from 12 o'clock).
  const starts = shown.map(
    (_, i) =>
      -Math.PI / 2 +
      (shown.slice(0, i).reduce((a, p) => a + p.v, 0) / all) * Math.PI * 2,
  );
  const slices = shown.map((p, i) => {
    const sweep = (p.v / all) * Math.PI * 2;
    const a0 = starts[i];
    const angle = a0 + sweep;
    const mid = a0 + sweep / 2;
    const r = hover === p.id ? R + 6 : R;
    const d =
      sweep >= Math.PI * 2 - 1e-6
        ? `M${C},${C - r}A${r},${r} 0 1 1 ${C - 0.01},${C - r}Z`
        : `M${C},${C}L${C + r * Math.cos(a0)},${C + r * Math.sin(a0)}A${r},${r} 0 ${sweep > Math.PI ? 1 : 0} 1 ${C + r * Math.cos(angle)},${C + r * Math.sin(angle)}Z`;
    const share = (p.v / all) * 100;
    return {
      ...p,
      d,
      share,
      lx: C + R * 0.62 * Math.cos(mid),
      ly: C + R * 0.62 * Math.sin(mid),
      sweep,
    };
  });
  return (
    <div className="pie">
      <svg
        width={C * 2}
        height={C * 2}
        role="img"
        aria-label="Tiekėjų dalys"
        onMouseLeave={() => setHover(null)}
      >
        {slices.map((s) => (
          <path
            key={s.id}
            d={s.d}
            fill={s.color}
            stroke="#fff"
            strokeWidth={2}
            strokeLinejoin="round"
            onMouseEnter={() => setHover(s.id)}
          >
            <title>{`${s.label}: ${fmt(s.v)} (${pct(s.share)})`}</title>
          </path>
        ))}
        {/* Only slices wide enough carry their share. */}
        {slices
          .filter((s) => s.sweep > 0.45)
          .map((s) => (
            <text
              key={`t-${s.id}`}
              x={s.lx}
              y={s.ly}
              dy="0.35em"
              textAnchor="middle"
              className="pie-label"
            >
              {pct(s.share)}
            </text>
          ))}
      </svg>
      <PartsList parts={parts} fmt={fmt} />
    </div>
  );
}

/** One whole split into the suppliers' parts, with the figures below. */
function ShareBar({
  series,
  data,
  fmt,
}: {
  series: Series[];
  data: Bucket[];
  fmt: (v: number) => string;
}) {
  const parts = partsOf(series, data);
  const all = parts.reduce((a, s) => a + s.v, 0);
  return (
    <div className="share">
      <div className="share-bar" role="img" aria-label="Tiekėjų dalys">
        {parts
          .filter((s) => s.v > 0)
          .map((s) => (
            <div
              key={s.id}
              className="share-seg"
              style={{ flexGrow: s.v, background: s.color }}
              title={`${s.label}: ${fmt(s.v)} (${pct((s.v / all) * 100)})`}
            />
          ))}
      </div>
      <PartsList parts={parts} fmt={fmt} />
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
}: {
  series: Series[];
  data: Bucket[];
  kind: Exclude<Kind, "share" | "pie">;
  fmt: (v: number) => string;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) =>
      setWidth(Math.max(320, e.contentRect.width)),
    );
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Areas overlap from the baseline (each its own height), the largest drawn
  // first so the smaller ones stay in front; only bars stack.
  const stacked = kind === "stacked";
  const max = Math.max(
    0,
    ...data.map((b) =>
      stacked
        ? series.reduce((a, s) => a + (b.values[s.id] ?? 0), 0)
        : Math.max(0, ...series.map((s) => b.values[s.id] ?? 0)),
    ),
  );
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1];
  const iw = width - M.left - M.right;
  const ih = H - M.top - M.bottom;
  const band = iw / data.length;
  const y = (v: number) => M.top + ih - (v / top) * ih;
  const cx = (i: number) => M.left + band * i + band / 2;
  const tickLabel = (v: number) =>
    top >= 10_000_000 ? compact.format(v / 1000) : num.format(v / 1000);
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
        const x =
          kind === "grouped"
            ? cx(i) - (n * bw + (n - 1) * 2) / 2 + series.indexOf(s) * (bw + 2)
            : cx(i) - bw / 2;
        const y0 = y(base);
        const y1 = y(base + v);
        // Stacks: a 2px surface gap above each lower segment; the top one gets the rounded end.
        const gap = kind === "stacked" && j < visible.length - 1 ? 2 : 0;
        const roundTop = kind === "grouped" || j === visible.length - 1;
        marks.push(
          <path
            key={`${b.key}-${s.id}`}
            d={barPath(
              x,
              y1 + gap,
              bw,
              Math.max(0, y0 - y1 - gap),
              roundTop ? 4 : 0,
            )}
            fill={s.color}
          />,
        );
        if (kind === "stacked") base += v;
      });
    });
  } else {
    series.forEach((s) => {
      const tops = data.map((b) => b.values[s.id]);
      const pts = tops.map((t, i) =>
        t === null ? null : ([cx(i), y(t)] as const),
      );
      const segments: Array<Array<readonly [number, number]>> = [];
      pts.forEach((p) => {
        if (!p) segments.push([]);
        else
          (
            segments[segments.length - 1] ?? segments[segments.push([]) - 1]
          ).push(p);
      });
      if (kind === "area") {
        segments.forEach((seg, si) => {
          if (seg.length < 2) return;
          const idx = seg.map((p) =>
            Math.round((p[0] - M.left - band / 2) / band),
          );
          const bottom = idx
            .map((i) => [cx(i), y(0)] as const)
            .reverse();
          marks.push(
            <path
              key={`${s.id}-a${si}`}
              d={`M${[...seg, ...bottom].map((p) => p.join(",")).join("L")}Z`}
              fill={s.color}
              opacity={0.14}
            />,
          );
        });
      }
      segments.forEach((seg, si) => {
        if (seg.length > 1)
          marks.push(
            <path
              key={`${s.id}-l${si}`}
              d={`M${seg.map((p) => p.join(",")).join("L")}`}
              fill="none"
              stroke={s.color}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
            />,
          );
      });
      pts.forEach((p, i) => {
        const lonely = p && !pts[i - 1] && !pts[i + 1];
        if (p && (lonely || hover === i || data.length <= 18))
          marks.push(
            <circle
              key={`${s.id}-d${i}`}
              cx={p[0]}
              cy={p[1]}
              r={hover === i ? 5 : 4}
              fill={s.color}
              stroke="#fff"
              strokeWidth={2}
            />,
          );
      });
    });
  }

  const hb = hover !== null ? data[hover] : null;
  const total = hb ? series.reduce((a, s) => a + (hb.values[s.id] ?? 0), 0) : 0;
  // The tooltip sits beside the hovered column, never over it.
  const tipX = hover !== null ? cx(hover) : 0;
  const tipStyle: React.CSSProperties =
    tipX + band / 2 + 240 < width
      ? { left: tipX + Math.max(band / 2, 8) + 8, top: M.top }
      : { right: width - tipX + Math.max(band / 2, 8) + 8, top: M.top };

  return (
    <div className="plot" ref={wrap} onMouseLeave={() => setHover(null)}>
      <svg width={width} height={H} role="img" aria-label="Grafikas">
        {ticks.map((t) => (
          <g key={t}>
            <line
              x1={M.left}
              x2={width - M.right}
              y1={y(t)}
              y2={y(t)}
              stroke="#e9edf3"
              strokeWidth={1}
            />
            <text
              x={M.left - 8}
              y={y(t)}
              dy="0.32em"
              textAnchor="end"
              className="axis-text"
            >
              {tickLabel(t)}
            </text>
          </g>
        ))}
        {hover !== null && (kind === "stacked" || kind === "grouped") && (
          <rect
            x={M.left + band * hover}
            y={M.top}
            width={band}
            height={ih}
            fill="#f1f4f9"
          />
        )}
        {marks}
        {hover !== null && (kind === "line" || kind === "area") && (
          <line
            x1={cx(hover)}
            x2={cx(hover)}
            y1={M.top}
            y2={M.top + ih}
            stroke="#9aa6b8"
            strokeWidth={1}
          />
        )}
        <line
          x1={M.left}
          x2={width - M.right}
          y1={M.top + ih}
          y2={M.top + ih}
          stroke="#c9d1dd"
          strokeWidth={1}
        />
        {data.map((b, i) =>
          i % every === 0 || b.sub ? (
            <g key={b.key}>
              <text
                x={cx(i)}
                y={M.top + ih + 16}
                textAnchor="middle"
                className="axis-text"
              >
                {i % every === 0 ? b.label : ""}
              </text>
              {b.sub && (
                <text
                  x={cx(i)}
                  y={M.top + ih + 31}
                  textAnchor="middle"
                  className="axis-text axis-year"
                >
                  {b.sub}
                </text>
              )}
            </g>
          ) : null,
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
              <strong>
                {hb.values[s.id] === null ? "—" : fmt(hb.values[s.id]!)}
              </strong>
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

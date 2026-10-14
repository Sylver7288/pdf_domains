import { useEffect, useMemo, useRef, useState } from 'react';
import { Table2, BarChart3 } from 'lucide-react';
import { compact } from '../lib/format.js';

const MARGIN = { top: 12, right: 8, bottom: 26, left: 36 };
const MAX_BAR = 24;
const GAP = 2;
const RADIUS = 4;

// Four equal intervals with a "nice" step (1, 2, 5, 10 times a power of ten), so ticks of whole
// numbers stay whole numbers.
function niceMax(max) {
  if (max <= 4) return 4;
  const raw = max / 4;
  const exp = Math.pow(10, Math.floor(Math.log10(raw)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * exp >= raw) return m * exp * 4;
  return 10 * exp * 4;
}

// Rectangle with rounded top corners only: the data end is rounded, the baseline stays square.
function roundedTop(x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h));
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

function useWidth(ref) {
  const [width, setWidth] = useState(640);
  useEffect(() => {
    if (!ref.current) return undefined;
    const obs = new ResizeObserver(([entry]) => setWidth(Math.max(240, Math.floor(entry.contentRect.width))));
    obs.observe(ref.current);
    return () => obs.disconnect();
  }, [ref]);
  return width;
}

/**
 * Stacked (or single series) column chart.
 * data:   [{ label: 'Oct 3', values: { pdf: 2, ai: 1 } }]
 * series: [{ key: 'pdf', name: 'PDF operations', color: 'var(--series-1)' }]
 */
export function BarChart({ data, series, height = 220, formatValue = (v) => String(v), unit = '', title }) {
  const wrap = useRef(null);
  const width = useWidth(wrap);
  const [tip, setTip] = useState(null);
  const [asTable, setAsTable] = useState(false);

  const inner = { w: width - MARGIN.left - MARGIN.right, h: height - MARGIN.top - MARGIN.bottom };
  const totals = data.map((d) => series.reduce((sum, s) => sum + (d.values[s.key] || 0), 0));
  const max = niceMax(Math.max(0, ...totals));
  const band = inner.w / Math.max(1, data.length);
  const barW = Math.min(MAX_BAR, Math.max(4, band * 0.55));
  const y = (v) => MARGIN.top + inner.h - (v / max) * inner.h;
  const ticks = [0, 1, 2, 3, 4].map((i) => (max / 4) * i);
  const labelEvery = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(inner.w / 72))));
  const empty = totals.every((t) => t === 0);

  const columns = useMemo(
    () =>
      data.map((d, i) => {
        const cx = MARGIN.left + band * i + band / 2;
        let cum = 0;
        const segs = [];
        const present = series.filter((s) => (d.values[s.key] || 0) > 0);
        present.forEach((s, k) => {
          const v = d.values[s.key];
          const top = y(cum + v);
          const bottom = y(cum);
          const gap = k > 0 ? GAP : 0;
          const h = bottom - top - gap;
          if (h > 0) segs.push({ s, x: cx - barW / 2, y: top, h, top: k === present.length - 1 });
          cum += v;
        });
        return { cx, segs };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, series, width, height],
  );

  const show = (i, cx) => setTip({ i, left: cx, top: y(totals[i]) - 8 });
  const text = (d) => d.label + ': ' + series.map((s) => `${s.name} ${formatValue(d.values[s.key] || 0)}`).join(', ');

  return (
    <div>
      <div className="row row-between row-wrap" style={{ marginBottom: 8 }}>
        {series.length > 1 ? (
          <div className="legend" aria-label="Legend">
            {series.map((s) => (
              <span className="key" key={s.key}>
                <span className="swatch" style={{ background: s.color }} /> {s.name}
              </span>
            ))}
          </div>
        ) : (
          <span />
        )}
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAsTable((v) => !v)}>
          {asTable ? <BarChart3 size={15} /> : <Table2 size={15} />} {asTable ? 'View chart' : 'View as table'}
        </button>
      </div>

      {asTable ? (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Day</th>
                {series.map((s) => (
                  <th key={s.key} className="num">{s.name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.map((d) => (
                <tr key={d.label}>
                  <td>{d.label}</td>
                  {series.map((s) => (
                    <td key={s.key} className="num">{formatValue(d.values[s.key] || 0)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="chart" ref={wrap} onPointerLeave={() => setTip(null)}>
          <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="group" aria-label={title}>
            {ticks.map((t) => (
              <g key={t}>
                <line className="grid-line" x1={MARGIN.left} x2={width - MARGIN.right} y1={y(t)} y2={y(t)} />
                <text className="axis-text" x={MARGIN.left - 8} y={y(t) + 4} textAnchor="end">
                  {compact(Math.round(t * 100) / 100)}
                </text>
              </g>
            ))}
            {data.map((d, i) =>
              (data.length - 1 - i) % labelEvery === 0 ? (
                <text key={d.label} className="axis-text" x={columns[i].cx} y={height - 6} textAnchor="middle">
                  {d.label}
                </text>
              ) : null,
            )}
            {columns.map((c, i) => (
              <g
                key={data[i].label}
                className="col"
                tabIndex={0}
                role="img"
                aria-label={text(data[i])}
                onPointerMove={() => show(i, c.cx)}
                onFocus={() => show(i, c.cx)}
                onBlur={() => setTip(null)}
              >
                <rect className="hover-band" x={c.cx - band / 2 + 1} y={MARGIN.top} width={Math.max(0, band - 2)} height={inner.h} rx="6" />
                {c.segs.map((seg) => (
                  <path
                    key={seg.s.key}
                    className="bar"
                    d={seg.top ? roundedTop(seg.x, seg.y, barW, seg.h, RADIUS) : `M${seg.x},${seg.y}h${barW}v${seg.h}h${-barW}Z`}
                    fill={seg.s.color}
                  />
                ))}
                <rect className="bar-hit" x={c.cx - band / 2} y={MARGIN.top} width={band} height={inner.h + MARGIN.bottom} />
              </g>
            ))}
          </svg>
          {empty && (
            <div className="faint small" style={{ position: 'absolute', left: 0, right: 0, top: '38%', textAlign: 'center', pointerEvents: 'none' }}>
              No activity in this period yet
            </div>
          )}
          {tip && (
            <div className="chart-tip" style={{ left: Math.min(Math.max(tip.left, 80), width - 80), top: Math.max(tip.top, 70) }}>
              <div className="tip-title">{data[tip.i].label}</div>
              {series.map((s) => (
                <div className="tip-row" key={s.key}>
                  <span className="tip-key" style={{ background: s.color }} />
                  <span className="tip-name">{s.name}</span>
                  <span className="tip-val">{formatValue(data[tip.i].values[s.key] || 0)}{unit}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

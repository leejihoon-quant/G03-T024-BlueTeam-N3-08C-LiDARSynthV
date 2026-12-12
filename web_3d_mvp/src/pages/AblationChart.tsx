import React, { useEffect, useState } from 'react';
import { REAL_BENCHMARK_ROWS } from '../data/realMetrics';
import { useInView } from './landingMotion';
import type { LandingCopy, Lang } from './landingCopy';
import { fmt } from './landingCopy';

type MetricKey = 'sgRainMap' | 'sgMotoAp' | 'sgPedAp' | 'near0_15Car' | 'far30_48Moto';

/** Column order of the matrix; `header` indexes t.bench.headers. */
const METRICS: { key: MetricKey; header: number }[] = [
  { key: 'sgRainMap', header: 1 },
  { key: 'sgMotoAp', header: 2 },
  { key: 'sgPedAp', header: 3 },
  { key: 'near0_15Car', header: 4 },
  { key: 'far30_48Moto', header: 5 },
];

const AXIS = [0, 25, 50, 75, 100];

/**
 * The record in two reads.
 *  1. A dumbbell per metric: the clear-only baseline (E0) and the full engine (E5_v2) on one shared 0 to 100 AP axis,
 *     so the length of each bar is the AP the synthetic rain bought back.
 *  2. The whole ablation as a matrix: the full engine's row tinted, the best value of each column marked.
 */
export const AblationChart: React.FC<{ t: LandingCopy; lang: Lang }> = ({ t, lang }) => {
  const [ref, inView] = useInView<HTMLDivElement>(0.3);
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (el && el.getBoundingClientRect().top > window.innerHeight * 0.85) setArmed(true);
  }, [ref]);

  const rows = REAL_BENCHMARK_ROWS;
  const e0 = rows.find((r) => r.id === 'E0')!;
  const e5 = rows.find((r) => r.id === 'E5_v2')!;
  const best = Object.fromEntries(METRICS.map((m) => [m.key, Math.max(...rows.map((r) => r[m.key]))])) as Record<MetricKey, number>;

  return (
    <div ref={ref} className={`chart ${armed ? 'is-armed' : ''} ${inView ? 'is-in' : ''}`}>
      <figure className="dumb">
        <figcaption className="dumb__legend">
          <span className="dumb__key dumb__key--from">{t.bench.from}</span>
          <span className="dumb__key dumb__key--to">{t.bench.to}</span>
        </figcaption>
        <ol className="dumb__rows">
          {METRICS.map((m, i) => {
            const a = e0[m.key];
            const b = e5[m.key];
            return (
              <li
                key={m.key}
                className="dumb__row"
                style={{ '--a': (a / 100).toFixed(4), '--b': (b / 100).toFixed(4), '--i': i } as React.CSSProperties}
              >
                <span className="dumb__name">{t.bench.headers[m.header]}</span>
                <span className="dumb__track" aria-hidden="true">
                  <span className="dumb__bar" />
                  <span className="dumb__dot dumb__dot--from" />
                  <span className="dumb__dot dumb__dot--to" />
                </span>
                <span className="dumb__vals num">
                  <span className="dumb__from">{fmt(lang, a, 2)}</span>
                  <span className="dumb__to">{fmt(lang, b, 2)}</span>
                  <span className="dumb__gain">+{fmt(lang, b - a, 2)}</span>
                </span>
              </li>
            );
          })}
        </ol>
        <div className="dumb__axis" aria-hidden="true">
          <span />
          <span className="dumb__ticks">
            {AXIS.map((v) => (
              <span key={v} style={{ '--x': v / 100 } as React.CSSProperties}>
                {v}
              </span>
            ))}
          </span>
          <span className="small">{t.bench.axis}</span>
        </div>
      </figure>

      <div className="table-wrap matrix" tabIndex={0} aria-label={t.bench.tableAria}>
        <table>
          <thead>
            <tr>
              {t.bench.headers.map((h) => (
                <th key={h} scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className={row.highlight ? 'is-live' : undefined}>
                <th scope="row">
                  {t.bench.rows[row.id] ?? row.name}
                  <small>{row.id}</small>
                </th>
                {METRICS.map((m) => {
                  const top = row[m.key] === best[m.key] && row[m.key] > 0;
                  return (
                    <td key={m.key} className={top ? 'is-best' : undefined}>
                      {fmt(lang, row[m.key], 2)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small">{t.bench.bestNote}</p>
    </div>
  );
};

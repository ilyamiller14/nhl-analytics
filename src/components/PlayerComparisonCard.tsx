/**
 * PlayerComparisonCard — side-by-side comparison of 2-5 selected
 * skaters drawn from the Deep Analytics leaderboard. Uses the same
 * row data the table is already showing; this is a presentation
 * concern only, no recompute.
 *
 * Visual idea: each player is a column, each metric is a row, with
 * a colored chip in the row of whoever leads on that metric. Layout
 * is responsive — players stack on narrow viewports.
 */

import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { toPng } from 'html-to-image';
import { getTeamPrimaryColor } from '../constants/teams';
import './PlayerComparisonCard.css';

export interface ComparisonPlayer {
  playerId: number;
  name: string;
  team: string;
  positionCode: string;
  gp: number;
  WAR: number;
  WAR_per_82: number;
  warPerGP: number;
  GAR: number;
  evOffense: number;
  evDefense: number;
  finishing: number;       // gax
  playmaking: number;
  turnovers: number;
  faceoffs: number;
  penaltyDiff: number;
  iG: number;
  ixG: number;
  primaryAssists: number;
  onIceXGF: number;
  onIceXGA: number;
  capHit: number | null;
  warPerMillion: number | null;
  surplus: number | null;
}

interface Props {
  players: ComparisonPlayer[];
  onClear: () => void;
  onRemove: (playerId: number) => void;
}

interface Metric {
  key: keyof ComparisonPlayer;
  label: string;
  /** higher is better → green for the leader; lower for goals-against
   *  style metrics; null → no leader highlighting */
  better: 'higher' | 'lower' | null;
  format: (v: unknown) => string;
}

const fmtN = (digits: number) => (v: unknown) => {
  if (v == null || typeof v !== 'number' || Number.isNaN(v)) return '—';
  return v.toFixed(digits);
};
const fmtSigned = (digits: number) => (v: unknown) => {
  if (v == null || typeof v !== 'number' || Number.isNaN(v)) return '—';
  return (v >= 0 ? '+' : '') + v.toFixed(digits);
};
const fmtInt = (v: unknown) => {
  if (v == null || typeof v !== 'number' || Number.isNaN(v)) return '—';
  return String(Math.round(v));
};
const fmtSignedInt = (v: unknown) => {
  if (v == null || typeof v !== 'number' || Number.isNaN(v)) return '—';
  const n = Math.round(v);
  return (n >= 0 ? '+' : '') + n;
};
const fmtCap = (v: unknown) => {
  if (v == null || typeof v !== 'number' || Number.isNaN(v)) return '—';
  return `$${(v / 1_000_000).toFixed(2)}M`;
};
const fmtSurplus = (v: unknown) => {
  if (v == null || typeof v !== 'number' || Number.isNaN(v)) return '—';
  return (v >= 0 ? '+' : '') + `$${(v / 1_000_000).toFixed(1)}M`;
};

const METRICS: Metric[] = [
  { key: 'WAR',           label: 'WAR',            better: 'higher', format: fmtN(2) },
  { key: 'WAR_per_82',    label: 'WAR / 82',       better: 'higher', format: fmtN(2) },
  { key: 'warPerGP',      label: 'WAR / GP',       better: 'higher', format: fmtN(3) },
  { key: 'GAR',           label: 'GAR (goals)',    better: 'higher', format: fmtN(1) },
  { key: 'evOffense',     label: 'EV Offense',     better: 'higher', format: fmtSigned(1) },
  { key: 'evDefense',     label: 'EV Defense',     better: 'higher', format: fmtSigned(1) },
  { key: 'finishing',     label: 'Finishing (G−xG)', better: 'higher', format: fmtSigned(2) },
  { key: 'playmaking',    label: 'Primary assists', better: 'higher', format: fmtInt },
  { key: 'turnovers',     label: 'Turnovers',      better: 'higher', format: fmtSigned(2) },
  { key: 'faceoffs',      label: 'Faceoffs',       better: 'higher', format: fmtSigned(2) },
  { key: 'penaltyDiff',   label: 'Penalty +/−',    better: 'higher', format: fmtSignedInt },
  { key: 'gp',            label: 'GP',             better: null,     format: fmtInt },
  { key: 'iG',            label: 'Goals',          better: 'higher', format: fmtInt },
  { key: 'ixG',           label: 'ixG',            better: 'higher', format: fmtN(1) },
  { key: 'onIceXGF',      label: 'On-ice xGF',     better: 'higher', format: fmtN(1) },
  { key: 'onIceXGA',      label: 'On-ice xGA',     better: 'lower',  format: fmtN(1) },
  { key: 'capHit',        label: 'Cap hit',        better: 'lower',  format: fmtCap },
  { key: 'warPerMillion', label: 'WAR / $M',       better: 'higher', format: fmtN(2) },
  { key: 'surplus',       label: 'Surplus',        better: 'higher', format: fmtSurplus },
];

function findLeader(players: ComparisonPlayer[], m: Metric): number | null {
  if (!m.better) return null;
  let best: number | null = null;
  let bestId: number | null = null;
  for (const p of players) {
    const raw = p[m.key];
    if (typeof raw !== 'number' || Number.isNaN(raw)) continue;
    if (best == null || (m.better === 'higher' ? raw > best : raw < best)) {
      best = raw; bestId = p.playerId;
    }
  }
  return bestId;
}

export default function PlayerComparisonCard({ players, onClear, onRemove }: Props) {
  const cardRef = useRef<HTMLDivElement>(null);
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);

  async function handleCopyImage() {
    if (!cardRef.current) return;
    setSaveErr(null);
    setSaving(true);
    try {
      const dataUrl = await toPng(cardRef.current, {
        cacheBust: true,
        pixelRatio: 2,
        backgroundColor: '#0b1220',
        style: { transform: 'none' },
        // The card is transient (toggles on selection) so we can capture
        // it directly without cloning into a hidden offscreen frame, the
        // way PlayerProfile does for the share card.
      });
      // Try Clipboard API first (one-tap paste into chats); fall back to
      // a plain download anchor when the browser doesn't support it
      // (e.g., iOS Safari Clipboard.write isn't reliable for images yet).
      const blob = await (await fetch(dataUrl)).blob();
      try {
        if ('clipboard' in navigator && 'write' in navigator.clipboard) {
          await (navigator.clipboard as Clipboard).write([
            new ClipboardItem({ 'image/png': blob }),
          ]);
          setSaving(false);
          setSaveErr('Copied!');
          setTimeout(() => setSaveErr(null), 1500);
          return;
        }
      } catch { /* fall through to download */ }
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `player-comparison-${players.map(p => p.name.replace(/\s+/g, '_')).join('-vs-')}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      setSaveErr((err as Error).message || 'Could not save image');
    } finally {
      setSaving(false);
    }
  }

  if (players.length === 0) return null;
  return (
    <div className="cmp-card" ref={cardRef}>
      <div className="cmp-card-header">
        <div>
          <span className="cmp-card-title">Player Comparison</span>
          <span className="cmp-card-sub">{players.length} selected · highlighted cell = leader</span>
        </div>
        <div className="cmp-actions">
          <button
            type="button"
            className="cmp-save"
            onClick={handleCopyImage}
            disabled={saving}
            title="Copy image to clipboard (or download)"
          >{saving ? 'Saving…' : (saveErr === 'Copied!' ? '✓ Copied' : 'Copy image')}</button>
          <button type="button" className="cmp-clear" onClick={onClear}>Clear</button>
        </div>
      </div>
      {saveErr && saveErr !== 'Copied!' && (
        <div className="cmp-error">{saveErr}</div>
      )}

      <div className="cmp-table-wrap">
        <table className="cmp-table">
          <thead>
            <tr>
              <th className="cmp-metric-col" />
              {players.map(p => {
                const accent = getTeamPrimaryColor(p.team);
                return (
                  <th key={p.playerId} className="cmp-player-col" style={{ borderTopColor: accent }}>
                    <div className="cmp-player-head">
                      <Link to={`/player/${p.playerId}`} className="cmp-player-name">{p.name}</Link>
                      <button
                        type="button"
                        className="cmp-remove"
                        title="Remove from comparison"
                        aria-label={`Remove ${p.name}`}
                        onClick={() => onRemove(p.playerId)}
                      >×</button>
                    </div>
                    <div className="cmp-player-meta">
                      <span>{p.positionCode}</span>
                      <span>·</span>
                      <span>{p.team}</span>
                      <span>·</span>
                      <span>{p.gp} GP</span>
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {METRICS.map(m => {
              const leaderId = findLeader(players, m);
              return (
                <tr key={String(m.key)}>
                  <td className="cmp-metric-name">{m.label}</td>
                  {players.map(p => {
                    const isLeader = leaderId === p.playerId;
                    return (
                      <td
                        key={p.playerId}
                        className={`cmp-cell ${isLeader ? 'cmp-leader' : ''}`}
                      >
                        {m.format(p[m.key])}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="cmp-footnote">
        Highlights identify the leader in each row. Cap hit and on-ice xGA
        are scored "lower is better"; everything else "higher is better".
        Surplus uses the page's same ratio (WAR × league $/win − cap hit) — see methodology
        block for caveats.
      </div>
    </div>
  );
}

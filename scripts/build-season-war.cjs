#!/usr/bin/env node
/**
 * Build full NHL season xG lookup + WAR skater/goalie tables + league context
 * locally from the real NHL API, writing 4 JSON artifacts ready to upload
 * with only 4 Cloudflare KV puts (safe for the Workers Free tier 1,000/day limit).
 *
 * Usage:
 *   node scripts/build-season-war.cjs [SEASON] [--out=/tmp/nhl-out-20262027] [--cache=/tmp/nhl-cache-20262027]
 */

const fs = require('fs');
const path = require('path');

const NHL_TEAMS = [
  'ANA', 'BOS', 'BUF', 'CAR', 'CBJ', 'CGY', 'CHI',
  'COL', 'DAL', 'DET', 'EDM', 'FLA', 'LAK', 'MIN', 'MTL',
  'NJD', 'NSH', 'NYI', 'NYR', 'OTT', 'PHI', 'PIT', 'SEA',
  'SJS', 'STL', 'TBL', 'TOR', 'UTA', 'VAN', 'VGK', 'WPG', 'WSH',
];

const season = process.argv[2] && /^\d{8}$/.test(process.argv[2]) ? process.argv[2] : '20262027';
const argVal = (prefix, def) => {
  const hit = process.argv.find(a => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : def;
};
const OUT_DIR = argVal('--out=', `/tmp/nhl-out-${season}`);
const CACHE_DIR = argVal('--cache=', `/tmp/nhl-cache-${season}`);
const PBP_DIR = path.join(CACHE_DIR, 'pbp');
const SHIFT_DIR = path.join(CACHE_DIR, 'shifts');

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(PBP_DIR, { recursive: true });
fs.mkdirSync(SHIFT_DIR, { recursive: true });

const MIN_SHOTS_PER_BUCKET = 30;
const FOLLOWUP_WINDOW_SEC = 30;
const HDRS = { 'User-Agent': 'NHL-Analytics-LocalBuilder/1.0', Accept: 'application/json' };

function distanceBin(d) {
  if (d < 5) return 'd00_05';
  if (d < 10) return 'd05_10';
  if (d < 15) return 'd10_15';
  if (d < 20) return 'd15_20';
  if (d < 25) return 'd20_25';
  if (d < 30) return 'd25_30';
  if (d < 40) return 'd30_40';
  if (d < 50) return 'd40_50';
  if (d < 70) return 'd50_70';
  return 'd70plus';
}
function angleBin(a) {
  if (a < 10) return 'a00_10';
  if (a < 20) return 'a10_20';
  if (a < 30) return 'a20_30';
  if (a < 45) return 'a30_45';
  if (a < 60) return 'a45_60';
  return 'a60plus';
}
function normalizeShotType(raw) {
  const s = (raw || '').toLowerCase();
  if (s.includes('slap')) return 'slap';
  if (s.includes('snap')) return 'snap';
  if (s.includes('backhand')) return 'backhand';
  if (s.includes('tip') || s.includes('deflect')) return 'tip';
  if (s.includes('wrap')) return 'wrap';
  if (s.includes('wrist')) return 'wrist';
  return 'unknown';
}
function normalizeStrength(sc, eventOwnerTeamId, homeTeamId) {
  if (!sc || sc.length !== 4) return 'ev';
  const awaySk = parseInt(sc[1], 10);
  const homeSk = parseInt(sc[2], 10);
  if (isNaN(awaySk) || isNaN(homeSk)) return 'ev';
  const isHome = eventOwnerTeamId === homeTeamId;
  const sSk = isHome ? homeSk : awaySk;
  const oSk = isHome ? awaySk : homeSk;
  if (sSk === oSk) return sSk === 5 ? '5v5' : sSk === 4 ? '4v4' : sSk === 3 ? '3v3' : 'ev';
  return sSk > oSk ? 'pp' : 'sh';
}
function isEmptyNetForShooter(sc, eventOwnerTeamId, homeTeamId) {
  if (!sc || sc.length !== 4) return false;
  const isHome = eventOwnerTeamId === homeTeamId;
  return (isHome ? sc[0] : sc[3]) === '0';
}
function parseClock(tip, p) {
  if (!tip) return p * 1200;
  const [mm, ss] = String(tip).split(':').map(n => parseInt(n, 10));
  if (isNaN(mm) || isNaN(ss)) return p * 1200;
  return (p - 1) * 1200 + mm * 60 + ss;
}
function quantile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx), hi = Math.ceil(idx);
  return lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

async function fetchJsonRetry(url, retries = 3) {
  for (let i = 0; i <= retries; i++) {
    try {
      const r = await fetch(url, { headers: HDRS });
      if (r.status === 429 || r.status >= 500) {
        if (i < retries) { await new Promise(res => setTimeout(res, 600 * (i + 1))); continue; }
      }
      if (!r.ok) return null;
      return await r.json();
    } catch {
      if (i < retries) await new Promise(res => setTimeout(res, 600 * (i + 1)));
    }
  }
  return null;
}

async function fetchNhlStatsAllPages(endpoint, sortProp = 'playerId') {
  const PAGE = 100;
  const sort = encodeURIComponent(JSON.stringify([{ property: sortProp, direction: 'ASC' }]));
  const cay = encodeURIComponent(`gameTypeId=2 and seasonId<=${season} and seasonId>=${season}`);
  const out = [];
  for (let start = 0; start < 5000; start += PAGE) {
    const url = `https://api.nhle.com/stats/rest/en/${endpoint}?isAggregate=false&isGame=false&sort=${sort}&start=${start}&limit=${PAGE}&cayenneExp=${cay}`;
    const j = await fetchJsonRetry(url);
    const rows = Array.isArray(j?.data) ? j.data : [];
    out.push(...rows);
    if (rows.length < PAGE) break;
    if (typeof j?.total === 'number' && out.length >= j.total) break;
  }
  return out;
}

function parseToiReport(html, teamId, rosterByKey) {
  const shifts = [];
  const flat = html.replace(/[\r\n\t]+/g, ' ');
  const playerHeadingRe = /playerHeading[^>]*>\s*(\d{1,2})\s+([^<]+?)\s*<\/td>/gi;
  const headings = [];
  let m;
  while ((m = playerHeadingRe.exec(flat)) !== null) {
    headings.push({ sweater: parseInt(m[1], 10), start: m.index, end: 0 });
  }
  for (let i = 0; i < headings.length; i++) {
    headings[i].end = i + 1 < headings.length ? headings[i + 1].start : flat.length;
  }
  const shiftRowRe = /<tr class="\s*(?:even|odd)Color">\s*((?:<td[^>]*>[^<]*<\/td>\s*){5,6})<\/tr>/gi;
  const cellRe = /<td[^>]*>([^<]*)<\/td>/g;
  for (const h of headings) {
    const pid = rosterByKey.get(`${teamId}:${h.sweater}`);
    if (!pid) continue;
    const block = flat.slice(h.start, h.end);
    let rm;
    while ((rm = shiftRowRe.exec(block)) !== null) {
      const cells = [];
      let cm;
      cellRe.lastIndex = 0;
      while ((cm = cellRe.exec(rm[1])) !== null) cells.push(cm[1].replace(/&nbsp;/g, '').trim());
      if (cells.length < 5) continue;
      const period = parseInt(cells[1], 10);
      if (!Number.isFinite(period) || period < 1 || period > 4) continue;
      const startTime = (cells[2].split('/')[0] || '').trim();
      const endTime = (cells[3].split('/')[0] || '').trim();
      if (!/^\d+:\d{2}$/.test(startTime) || !/^\d+:\d{2}$/.test(endTime)) continue;
      shifts.push({ playerId: pid, teamId, period, startTime, endTime });
    }
  }
  return shifts;
}

async function fetchShiftsFromHtml(gameId, game) {
  const suffix = String(gameId).slice(-6);
  const rosterByKey = new Map();
  for (const r of (game.rosterSpots || [])) {
    if (r.playerId && r.teamId != null && r.sweaterNumber != null) {
      rosterByKey.set(`${r.teamId}:${r.sweaterNumber}`, r.playerId);
    }
  }
  const all = [];
  for (const { prefix, teamId } of [{ prefix: 'TH', teamId: game.homeTeamId }, { prefix: 'TV', teamId: game.awayTeamId }]) {
    try {
      const r = await fetch(`https://www.nhl.com/scores/htmlreports/${season}/${prefix}${suffix}.HTM`, {
        headers: { 'User-Agent': 'NHL-Analytics-LocalBuilder/1.0', Accept: 'text/html' },
      });
      if (!r.ok) continue;
      const html = await r.text();
      all.push(...parseToiReport(html, teamId, rosterByKey));
    } catch {}
  }
  return all;
}

async function mapLimit(items, limit, fn) {
  let idx = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const cur = idx++;
      await fn(items[cur], cur);
    }
  });
  await Promise.all(workers);
}

function extractShotsFromGame(g) {
  const plays = g.plays || [];
  const homeTeamId = g.homeTeamId;
  const out = [];
  let prevPlay = null, prevPlayTime = -Infinity;
  const lastShotByTeam = {};
  for (const play of plays) {
    if (play.periodDescriptor?.periodType === 'SO' || (play.periodDescriptor?.number ?? 0) >= 5) continue;
    const type = play.typeDescKey;
    const period = play.periodDescriptor?.number || 1;
    const playTime = parseClock(play.timeInPeriod, period);
    const d = play.details || {};
    const teamId = d.eventOwnerTeamId;
    if (type === 'goal' || type === 'shot-on-goal' || type === 'missed-shot') {
      const x = d.xCoord, y = d.yCoord;
      if (typeof x === 'number' && typeof y === 'number') {
        const netX = x >= 0 ? 89 : -89;
        const dx = x - netX;
        const dist = Math.sqrt(dx * dx + y * y);
        if (dist <= 100) {
          const dgl = Math.abs(netX - x);
          const angle = dgl > 0 ? Math.atan(Math.abs(y) / dgl) * (180 / Math.PI) : 90;
          const last = lastShotByTeam[teamId];
          const isRebound = typeof last === 'number' && (playTime - last) >= 0 && (playTime - last) <= 3;
          let isRush = false;
          if (prevPlay && (playTime - prevPlayTime) <= 4 && (playTime - prevPlayTime) >= 0) {
            const prevZone = prevPlay.details?.zoneCode;
            const prevTeam = prevPlay.details?.eventOwnerTeamId;
            if (prevTeam === teamId) isRush = prevZone === 'N' || prevZone === 'D';
            else if (typeof prevTeam === 'number') isRush = true;
          }
          out.push({
            distance: dist,
            angle,
            shotType: normalizeShotType(d.shotType),
            strength: normalizeStrength(play.situationCode, teamId, homeTeamId),
            isEmptyNet: isEmptyNetForShooter(play.situationCode, teamId, homeTeamId),
            isRebound,
            isRush,
            isGoal: type === 'goal',
          });
        }
      }
    }
    if ((type === 'goal' || type === 'shot-on-goal' || type === 'missed-shot' || type === 'blocked-shot') && typeof teamId === 'number') {
      lastShotByTeam[teamId] = playTime;
    }
    prevPlay = play;
    prevPlayTime = playTime;
  }
  return out;
}

function slimGame(raw) {
  return {
    gameId: raw.id,
    gameDate: raw.gameDate,
    homeTeamId: raw.homeTeam?.id,
    awayTeamId: raw.awayTeam?.id,
    homeTeamAbbrev: raw.homeTeam?.abbrev,
    awayTeamAbbrev: raw.awayTeam?.abbrev,
    rosterSpots: raw.rosterSpots || [],
    plays: raw.plays || [],
  };
}

function blankSkater(pid) {
  return {
    playerId: pid, positionCode: '', teamAbbrevs: '', gamesPlayed: 0,
    toiTotalSeconds: 0, toiEvSeconds: 0, toiPpSeconds: 0, toiShSeconds: 0,
    iG: 0, iShotsFenwick: 0, ixG: 0,
    iG_5v5: 0, ixG_5v5: 0, shots_5v5: 0,
    iG_pp: 0, ixG_pp: 0, shots_pp: 0,
    iG_sh: 0, ixG_sh: 0, shots_sh: 0,
    primaryAssists: 0, secondaryAssists: 0,
    assistedShotIxG: 0, assistedShotG_total: 0,
    assistedShotG_5v5: 0, assistedShotIxG_5v5: 0,
    assistedShotG_5v5_A2: 0, assistedShotIxG_5v5_A2: 0,
    penaltiesDrawn: 0, penaltiesTaken: 0,
    penaltyMinutesDrawn: 0, penaltyMinutesTaken: 0,
    onIceShotsFor: 0, onIceGoalsFor: 0, onIceXGF: 0,
    onIceShotsAgainst: 0, onIceGoalsAgainst: 0, onIceXGA: 0,
    onIceTOIAllSec: 0,
    faceoffWins: 0, faceoffLosses: 0,
    ozFaceoffWins: 0, ozFaceoffLosses: 0,
    dzFaceoffWins: 0, dzFaceoffLosses: 0,
    nzFaceoffWins: 0, nzFaceoffLosses: 0,
    takeaways: 0, giveaways: 0, hits: 0, blocks: 0,
  };
}

(async () => {
  const t0 = Date.now();
  console.log(`[build-season-war] season=${season} cache=${CACHE_DIR} out=${OUT_DIR}`);

  // 1. Discover completed regular-season games
  const gameIdSet = new Set();
  await Promise.all(NHL_TEAMS.map(async team => {
    const j = await fetchJsonRetry(`https://api-web.nhle.com/v1/club-schedule-season/${team}/${season}`);
    for (const g of (j?.games || [])) {
      if (g.gameType === 2 && (g.gameState === 'OFF' || g.gameState === 'FINAL')) {
        gameIdSet.add(g.id);
      }
    }
  }));
  const gameIds = Array.from(gameIdSet).sort((a, b) => a - b);
  console.log(`[1/5] Discovered ${gameIds.length} completed regular-season games`);

  // 2. Fetch PBP + shifts into local cache
  let pbpFetched = 0, shiftFetched = 0, shiftNonEmpty = 0;
  await mapLimit(gameIds, 10, async (id) => {
    const pbpPath = path.join(PBP_DIR, `${id}.json`);
    if (!fs.existsSync(pbpPath)) {
      const raw = await fetchJsonRetry(`https://api-web.nhle.com/v1/gamecenter/${id}/play-by-play`);
      if (raw?.plays) {
        fs.writeFileSync(pbpPath, JSON.stringify(slimGame(raw)));
        pbpFetched++;
      }
    }
    const shPath = path.join(SHIFT_DIR, `${id}.json`);
    let needsHtml = false;
    if (!fs.existsSync(shPath)) {
      const rawSh = await fetchJsonRetry(`https://api.nhle.com/stats/rest/en/shiftcharts?cayenneExp=gameId=${id}`);
      const rows = (rawSh?.data || []).map(s => ({
        playerId: s.playerId, teamId: s.teamId, period: s.period,
        startTime: s.startTime, endTime: s.endTime, typeCode: s.typeCode,
      }));
      fs.writeFileSync(shPath, JSON.stringify(rows));
      shiftFetched++;
      if (rows.length > 0) shiftNonEmpty++;
      else needsHtml = true;
    } else {
      const existing = JSON.parse(fs.readFileSync(shPath, 'utf8'));
      if (!Array.isArray(existing) || existing.length === 0) needsHtml = true;
    }
    if (needsHtml && fs.existsSync(pbpPath)) {
      const g = JSON.parse(fs.readFileSync(pbpPath, 'utf8'));
      const htmlRows = await fetchShiftsFromHtml(id, g);
      if (htmlRows.length > 0) {
        fs.writeFileSync(shPath, JSON.stringify(htmlRows));
        shiftNonEmpty++;
      }
    }
  });
  console.log(`[2/5] Cache ready (fetched ${pbpFetched} new PBP, ${shiftFetched} new shifts; nonEmpty=${shiftNonEmpty})`);

  // 3. Build empirical xG lookup (schemaVersion 2)
  const rawBuckets = {};
  let totalShots = 0, totalGoals = 0, gamesAnalyzed = 0;
  const addBucket = (k, isGoal) => {
    const b = rawBuckets[k] || (rawBuckets[k] = { shots: 0, goals: 0 });
    b.shots += 1;
    if (isGoal) b.goals += 1;
  };
  const games = [];
  for (const id of gameIds) {
    const p = path.join(PBP_DIR, `${id}.json`);
    if (!fs.existsSync(p)) continue;
    const g = JSON.parse(fs.readFileSync(p, 'utf8'));
    games.push(g);
    gamesAnalyzed++;
    for (const s of extractShotsFromGame(g)) {
      totalShots++;
      if (s.isGoal) totalGoals++;
      const en = s.isEmptyNet ? 'en1' : 'en0';
      const db = distanceBin(s.distance);
      const ab = angleBin(s.angle);
      const r = s.isRebound ? 'r1' : 'r0';
      const ru = s.isRush ? 'ru1' : 'ru0';
      addBucket(`${en}|${db}|${ab}|${s.shotType}|${s.strength}|${r}|${ru}`, s.isGoal);
      addBucket(`${en}|${db}|${ab}|${s.shotType}|${s.strength}|${r}`, s.isGoal);
      addBucket(`${en}|${db}|${ab}|${s.shotType}|${s.strength}`, s.isGoal);
      addBucket(`${en}|${db}|${ab}|${s.shotType}`, s.isGoal);
      addBucket(`${en}|${db}|${ab}`, s.isGoal);
      addBucket(`${en}|${db}`, s.isGoal);
      addBucket(`${en}`, s.isGoal);
    }
  }
  const baselineRate = totalShots > 0 ? totalGoals / totalShots : 0.073;
  const xgBuckets = {};
  for (const [k, b] of Object.entries(rawBuckets)) {
    if (b.shots >= MIN_SHOTS_PER_BUCKET) {
      xgBuckets[k] = { shots: b.shots, goals: b.goals, rate: b.goals / b.shots };
    }
  }
  const xgLookup = {
    schemaVersion: 2,
    season,
    computedAt: new Date().toISOString(),
    gamesAnalyzed,
    totalShots,
    totalGoals,
    baselineRate,
    minShotsPerBucket: MIN_SHOTS_PER_BUCKET,
    buckets: xgBuckets,
  };
  const lookupXG = (en, db, ab, st, str, r, ru) => {
    const keys = [
      `${en}|${db}|${ab}|${st}|${str}|${r}|${ru}`,
      `${en}|${db}|${ab}|${st}|${str}|${r}`,
      `${en}|${db}|${ab}|${st}|${str}`,
      `${en}|${db}|${ab}|${st}`,
      `${en}|${db}|${ab}`,
      `${en}|${db}`,
      `${en}`,
    ];
    for (const k of keys) {
      const b = xgBuckets[k];
      if (b && b.shots >= MIN_SHOTS_PER_BUCKET) return b.rate;
    }
    return baselineRate;
  };
  console.log(`[3/5] xG lookup built: ${gamesAnalyzed} games, ${totalShots} shots, ${totalGoals} goals, baseline=${baselineRate.toFixed(4)}, buckets=${Object.keys(xgBuckets).length}`);

  // 4. Build skater + goalie WAR tables
  const skaters = {};
  const goalies = {};
  const gamesSeenPerPlayer = {};
  const perGameShots = {};
  const teamTotals = {};
  const counters = {
    takeaways: 0, takeawayFollowupGoalsFor: 0,
    giveaways: 0, giveawayFollowupGoalsAgainst: 0,
    ozFaceoffWins: 0, ozFaceoffFollowupGoalsFor: 0,
    dzFaceoffWins: 0, dzFaceoffFollowupGoalsAgainst: 0,
    hits: 0, hitFollowupGoalsFor: 0,
    blocks: 0, blockFollowupGoalsAgainstSuppressed: 0,
    // Calibrated net-value & 5v5 incremental-lift counters
    ppGoalsActual: 0, shGoalsActual: 0, nonOffsettingPenMinTaken: 0,
    goals5v5: 0, sec5v5: 0,
    takeaways5v5: 0, takeaway5v5FollowupGF: 0,
    giveaways5v5: 0, giveaway5v5FollowupGA: 0,
    ozFaceoffWins5v5: 0, ozFaceoff5v5FollowupGF: 0,
    ozFaceoffLosses5v5: 0, ozFaceoff5v5LossFollowupGF: 0,
    dzFaceoffWins5v5: 0, dzFaceoff5v5FollowupGA: 0,
    dzFaceoffLosses5v5: 0, dzFaceoff5v5LossFollowupGA: 0,
  };
  const getSk = pid => (skaters[pid] || (skaters[pid] = blankSkater(pid)));
  const getGo = pid => (goalies[pid] || (goalies[pid] = {
    playerId: pid, teamAbbrevs: '', gamesPlayed: 0, toiTotalSeconds: 0,
    shotsFaced: 0, goalsAllowed: 0, xGFaced: 0,
  }));
  const bumpTeam = (abbrev, field, amt) => {
    if (!abbrev) return;
    const t = teamTotals[abbrev] || (teamTotals[abbrev] = { xGF: 0, xGA: 0, onIceTOI: 0 });
    t[field] += amt;
  };

  let gamesWithShifts = 0;
  for (const g of games) {
    const shPath = path.join(SHIFT_DIR, `${g.gameId}.json`);
    const shifts = fs.existsSync(shPath) ? JSON.parse(fs.readFileSync(shPath, 'utf8')) : [];
    const shiftsByPeriod = {};
    if (shifts.length > 0) {
      gamesWithShifts++;
      for (const s of shifts) {
        const p = s.period || 1;
        const [sMm, sSs] = (s.startTime || '00:00').split(':').map(n => parseInt(n, 10) || 0);
        const [eMm, eSs] = (s.endTime || '00:00').split(':').map(n => parseInt(n, 10) || 0);
        const start = (p - 1) * 1200 + sMm * 60 + sSs;
        const end = (p - 1) * 1200 + eMm * 60 + eSs;
        if (end > start && s.playerId) {
          (shiftsByPeriod[p] || (shiftsByPeriod[p] = [])).push({ playerId: s.playerId, teamId: s.teamId, start, end });
        }
      }
    }
    const homeTeamId = g.homeTeamId;
    const gamePlayers = new Set();
    const recent = [];
    const gamePenalties = [];
    let prevPlay = null, prevPlayTime = -Infinity;
    let prevPer = 0, prevClk = 0, prevSit = '';
    const lastShotByTeam = {};

    for (const play of (g.plays || [])) {
      if (play.periodDescriptor?.periodType === 'SO' || (play.periodDescriptor?.number ?? 0) >= 5) continue;
      const type = play.typeDescKey;
      const period = play.periodDescriptor?.number || 1;
      const playTime = parseClock(play.timeInPeriod, period);
      const sit = play.situationCode || '';
      const is5v5 = sit === '1551';
      const bothGoaliesIn = sit.length === 4 && sit[0] === '1' && sit[3] === '1';
      if (sit.length === 4 && period === prevPer && playTime >= prevClk && prevSit === '1551') {
        counters.sec5v5 += (playTime - prevClk);
      }
      prevPer = period; prevClk = playTime; prevSit = sit;
      const d = play.details || {};
      const teamId = d.eventOwnerTeamId;
      while (recent.length > 0 && playTime - recent[0].time > FOLLOWUP_WINDOW_SEC) recent.shift();

      if (type === 'goal' || type === 'shot-on-goal' || type === 'missed-shot') {
        const shooterId = d.scoringPlayerId || d.shootingPlayerId;
        if (shooterId) {
          gamePlayers.add(shooterId);
          if (type === 'goal') {
            if (d.assist1PlayerId) gamePlayers.add(d.assist1PlayerId);
            if (d.assist2PlayerId) gamePlayers.add(d.assist2PlayerId);
          }
        }
        const x = d.xCoord, y = d.yCoord;
        if (typeof x === 'number' && typeof y === 'number' && shooterId) {
          const netX = x >= 0 ? 89 : -89;
          const dist = Math.sqrt((x - netX) ** 2 + y * y);
          if (dist <= 100) {
            const dgl = Math.abs(netX - x);
            const angle = dgl > 0 ? Math.atan(Math.abs(y) / dgl) * (180 / Math.PI) : 90;
            const shotType = normalizeShotType(d.shotType);
            const strength = normalizeStrength(play.situationCode, teamId, homeTeamId);
            const isEmptyNet = isEmptyNetForShooter(play.situationCode, teamId, homeTeamId);
            const last = lastShotByTeam[teamId];
            const isRebound = typeof last === 'number' && (playTime - last) >= 0 && (playTime - last) <= 3;
            let isRush = false;
            if (prevPlay && (playTime - prevPlayTime) <= 4 && (playTime - prevPlayTime) >= 0) {
              const prevZone = prevPlay.details?.zoneCode;
              const prevTeam = prevPlay.details?.eventOwnerTeamId;
              if (prevTeam === teamId) isRush = prevZone === 'N' || prevZone === 'D';
              else if (typeof prevTeam === 'number') isRush = true;
            }
            const xg = lookupXG(
              isEmptyNet ? 'en1' : 'en0', distanceBin(dist), angleBin(angle),
              shotType, strength, isRebound ? 'r1' : 'r0', isRush ? 'ru1' : 'ru0'
            );
            const row = getSk(shooterId);
            row.iShotsFenwick += 1;
            row.ixG += xg;
            if (type === 'goal') row.iG += 1;
            if (strength === '5v5' && bothGoaliesIn) { row.shots_5v5++; row.ixG_5v5 += xg; if (type === 'goal') row.iG_5v5++; }
            else if (strength === 'pp' && bothGoaliesIn) { row.shots_pp++; row.ixG_pp += xg; if (type === 'goal') row.iG_pp++; }
            else if (strength === 'sh' && bothGoaliesIn) { row.shots_sh++; row.ixG_sh += xg; if (type === 'goal') row.iG_sh++; }
            if (type === 'goal' && bothGoaliesIn) {
              if (is5v5) counters.goals5v5++;
              else if (strength === 'pp') counters.ppGoalsActual++;
              else if (strength === 'sh') counters.shGoalsActual++;
            }

            const pmap = perGameShots[shooterId] || (perGameShots[shooterId] = {});
            const b = pmap[g.gameId] || (pmap[g.gameId] = { iG: 0, ixG: 0, shots: 0, date: g.gameDate || '' });
            b.iG += type === 'goal' ? 1 : 0; b.ixG += xg; b.shots += 1;

            const sAbbr = teamId === homeTeamId ? g.homeTeamAbbrev : g.awayTeamAbbrev;
            const dAbbr = teamId === homeTeamId ? g.awayTeamAbbrev : g.homeTeamAbbrev;
            bumpTeam(sAbbr, 'xGF', xg);
            bumpTeam(dAbbr, 'xGA', xg);

            if (type === 'goal') {
              if (d.assist1PlayerId) {
                const ra = getSk(d.assist1PlayerId);
                ra.primaryAssists += 1;
                ra.assistedShotIxG += xg;
                ra.assistedShotG_total += 1;
                if (strength === '5v5') { ra.assistedShotG_5v5 += 1; ra.assistedShotIxG_5v5 += xg; }
              }
              if (d.assist2PlayerId) {
                const ra = getSk(d.assist2PlayerId);
                ra.secondaryAssists += 1;
                if (strength === '5v5') { ra.assistedShotG_5v5_A2 += 1; ra.assistedShotIxG_5v5_A2 += xg; }
              }
            }
            if ((type === 'goal' || type === 'shot-on-goal') && d.goalieInNetId) {
              const gr = getGo(d.goalieInNetId);
              gr.shotsFaced += 1; gr.xGFaced += xg; if (type === 'goal') gr.goalsAllowed += 1;
            }
            const list = shiftsByPeriod[period];
            if (list) {
              for (const s of list) {
                if (s.start <= playTime && playTime <= s.end) {
                  if (s.playerId === shooterId) continue;
                  const pr = getSk(s.playerId);
                  if (s.teamId === teamId) { pr.onIceShotsFor++; pr.onIceXGF += xg; if (type === 'goal') pr.onIceGoalsFor++; }
                  else { pr.onIceShotsAgainst++; pr.onIceXGA += xg; if (type === 'goal') pr.onIceGoalsAgainst++; }
                }
              }
              row.onIceShotsFor++; row.onIceXGF += xg; if (type === 'goal') row.onIceGoalsFor++;
            }
            if (type === 'goal' && typeof teamId === 'number') {
              for (const ev of recent) {
                if (ev.type === 'takeaway' && ev.teamId === teamId) {
                  counters.takeawayFollowupGoalsFor++;
                  if (ev.is5v5 && is5v5) counters.takeaway5v5FollowupGF++;
                }
                if (ev.type === 'giveaway' && ev.teamId !== teamId) {
                  counters.giveawayFollowupGoalsAgainst++;
                  if (ev.is5v5 && is5v5) counters.giveaway5v5FollowupGA++;
                }
                if (ev.type === 'faceoff-oz-win' && ev.teamId === teamId) {
                  counters.ozFaceoffFollowupGoalsFor++;
                  if (ev.is5v5 && is5v5) counters.ozFaceoff5v5FollowupGF++;
                }
                if (ev.type === 'faceoff-oz-loss' && ev.teamId === teamId && ev.is5v5 && is5v5) {
                  counters.ozFaceoff5v5LossFollowupGF++;
                }
                if (ev.type === 'faceoff-dz-win' && ev.teamId !== teamId) {
                  counters.dzFaceoffFollowupGoalsAgainst++;
                  if (ev.is5v5 && is5v5) counters.dzFaceoff5v5FollowupGA++;
                }
                if (ev.type === 'faceoff-dz-loss' && ev.teamId !== teamId && ev.is5v5 && is5v5) {
                  counters.dzFaceoff5v5LossFollowupGA++;
                }
                if (ev.type === 'hit' && ev.teamId === teamId) counters.hitFollowupGoalsFor++;
              }
            }
          }
        }
      }
      if (type === 'penalty') {
        // Count only shorthanded-creating penalties (minors, double-minors,
        // non-fighting majors). Exclude 10-min/game/instigator misconducts,
        // offsetting fighting majors, bench minors (too-many-men / failed
        // coach challenge), and penalty shots — none create a player-charged
        // power play, and charging 10m misconducts × ppXGPerMinute dumped
        // −0.23 fake WAR per misconduct (~−41 phantom wins league-wide).
        const tc = d.typeCode || '';
        const dk = (d.descKey || '').toLowerCase();
        const mins = typeof d.duration === 'number' && d.duration > 0 ? d.duration : 2;
        const isNonPPPenalty =
          tc === 'MIS' || tc === 'GAM' || tc === 'BEN' || tc === 'PS'
          || /misconduct/.test(dk)
          || (tc === 'MAJ' && /fighting/.test(dk))
          || mins >= 10;
        if (!isNonPPPenalty) {
          gamePenalties.push({
            period,
            playTime,
            teamId,
            mins,
            drawnByPlayerId: d.drawnByPlayerId || null,
            committedByPlayerId: d.committedByPlayerId || null,
          });
        }
      }
      if (type === 'faceoff') {
        const z = d.zoneCode;
        const oppId = typeof teamId === 'number' ? (teamId === homeTeamId ? g.awayTeamId : g.homeTeamId) : null;
        if (d.winningPlayerId) {
          gamePlayers.add(d.winningPlayerId); const r = getSk(d.winningPlayerId); r.faceoffWins++;
          if (z === 'O') r.ozFaceoffWins++; else if (z === 'D') r.dzFaceoffWins++; else if (z === 'N') r.nzFaceoffWins++;
        }
        if (d.losingPlayerId) {
          gamePlayers.add(d.losingPlayerId); const r = getSk(d.losingPlayerId); r.faceoffLosses++;
          if (z === 'O') r.ozFaceoffLosses++; else if (z === 'D') r.dzFaceoffLosses++; else if (z === 'N') r.nzFaceoffLosses++;
        }
        if (typeof teamId === 'number') {
          if (z === 'O') {
            counters.ozFaceoffWins++;
            recent.push({ time: playTime, type: 'faceoff-oz-win', teamId, is5v5 });
            if (is5v5) counters.ozFaceoffWins5v5++;
            if (is5v5 && typeof oppId === 'number') {
              counters.dzFaceoffLosses5v5++;
              recent.push({ time: playTime, type: 'faceoff-dz-loss', teamId: oppId, is5v5 });
            }
          } else if (z === 'D') {
            counters.dzFaceoffWins++;
            recent.push({ time: playTime, type: 'faceoff-dz-win', teamId, is5v5 });
            if (is5v5) counters.dzFaceoffWins5v5++;
            if (is5v5 && typeof oppId === 'number') {
              counters.ozFaceoffLosses5v5++;
              recent.push({ time: playTime, type: 'faceoff-oz-loss', teamId: oppId, is5v5 });
            }
          }
        }
      }
      if (type === 'takeaway' && d.playerId) { gamePlayers.add(d.playerId); getSk(d.playerId).takeaways++; counters.takeaways++; if (is5v5) counters.takeaways5v5++; if (typeof teamId === 'number') recent.push({ time: playTime, type: 'takeaway', teamId, is5v5 }); }
      if (type === 'giveaway' && d.playerId) { gamePlayers.add(d.playerId); getSk(d.playerId).giveaways++; counters.giveaways++; if (is5v5) counters.giveaways5v5++; if (typeof teamId === 'number') recent.push({ time: playTime, type: 'giveaway', teamId, is5v5 }); }
      if (type === 'hit' && d.hittingPlayerId) { gamePlayers.add(d.hittingPlayerId); getSk(d.hittingPlayerId).hits++; counters.hits++; if (typeof teamId === 'number') recent.push({ time: playTime, type: 'hit', teamId, is5v5 }); }
      if (type === 'blocked-shot' && d.blockingPlayerId) { gamePlayers.add(d.blockingPlayerId); getSk(d.blockingPlayerId).blocks++; counters.blocks++; }

      if ((type === 'goal' || type === 'shot-on-goal' || type === 'missed-shot' || type === 'blocked-shot') && typeof teamId === 'number') {
        lastShotByTeam[teamId] = playTime;
      }
      prevPlay = play; prevPlayTime = playTime;
    }
    // Cancel offsetting 2-min minors on opposing teams at the exact same
    // (period, clock) before crediting/charging players — matching minors
    // play 4v4 and never create a power play.
    const minorsByStamp = new Map();
    for (const pen of gamePenalties) {
      if (pen.mins !== 2) continue;
      const key = `${pen.period}:${pen.playTime}`;
      let list = minorsByStamp.get(key);
      if (!list) { list = []; minorsByStamp.set(key, list); }
      list.push(pen);
    }
    for (const list of minorsByStamp.values()) {
      const home = list.filter(p => p.teamId === homeTeamId);
      const away = list.filter(p => p.teamId !== homeTeamId);
      const pairs = Math.min(home.length, away.length);
      for (let i = 0; i < pairs; i++) {
        home[i].cancelled = true;
        away[i].cancelled = true;
      }
    }
    for (const pen of gamePenalties) {
      if (pen.cancelled) continue;
      if (pen.drawnByPlayerId) {
        gamePlayers.add(pen.drawnByPlayerId);
        const r = getSk(pen.drawnByPlayerId);
        r.penaltiesDrawn++; r.penaltyMinutesDrawn += pen.mins;
      }
      if (pen.committedByPlayerId) {
        gamePlayers.add(pen.committedByPlayerId);
        const r = getSk(pen.committedByPlayerId);
        r.penaltiesTaken++; r.penaltyMinutesTaken += pen.mins;
        counters.nonOffsettingPenMinTaken += pen.mins;
      }
    }
    for (const s of shifts) {
      const [sMm, sSs] = (s.startTime || '00:00').split(':').map(n => parseInt(n, 10) || 0);
      const [eMm, eSs] = (s.endTime || '00:00').split(':').map(n => parseInt(n, 10) || 0);
      const dur = (eMm * 60 + eSs) - (sMm * 60 + sSs);
      if (dur > 0 && s.playerId) {
        gamePlayers.add(s.playerId);
        getSk(s.playerId).onIceTOIAllSec += dur;
        bumpTeam(s.teamId === homeTeamId ? g.homeTeamAbbrev : g.awayTeamAbbrev, 'onIceTOI', dur);
      }
    }
    for (const pid of gamePlayers) {
      const arr = gamesSeenPerPlayer[pid] || (gamesSeenPerPlayer[pid] = []);
      arr.push(g.gameId);
    }
    for (const rs of (g.rosterSpots || [])) {
      if (!rs?.playerId || !skaters[rs.playerId]) continue;
      const row = skaters[rs.playerId];
      if (!row.positionCode && rs.positionCode) row.positionCode = rs.positionCode;
      if (!row.teamAbbrevs) row.teamAbbrevs = (rs.teamId === homeTeamId ? g.homeTeamAbbrev : g.awayTeamAbbrev) || '';
    }
  }

  for (const [pid, gids] of Object.entries(gamesSeenPerPlayer)) {
    if (skaters[pid]) skaters[pid].gamesPlayed = new Set(gids).size;
  }

  // Split-half finishing fields
  for (const [pid, perGame] of Object.entries(perGameShots)) {
    const row = skaters[pid];
    if (!row) continue;
    const entries = Object.values(perGame).sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    let g1 = 0, g2 = 0, x1 = 0, x2 = 0, s1 = 0, s2 = 0;
    entries.forEach((e, i) => {
      if (i % 2 === 0) { g1 += e.iG; x1 += e.ixG; s1 += e.shots; }
      else { g2 += e.iG; x2 += e.ixG; s2 += e.shots; }
    });
    row.iGFirstHalf = g1; row.iGSecondHalf = g2;
    row.ixGFirstHalf = x1; row.ixGSecondHalf = x2;
    row.shotsFirstHalf = s1; row.shotsSecondHalf = s2;
  }

  // Official NHL TOI + positions
  const [skToi, goToi, standings] = await Promise.all([
    fetchNhlStatsAllPages('skater/timeonice'),
    fetchNhlStatsAllPages('goalie/summary'),
    fetchJsonRetry('https://api-web.nhle.com/v1/standings/now'),
  ]);
  for (const t of skToi) {
    const row = skaters[t.playerId];
    if (!row) continue;
    row.toiTotalSeconds = t.timeOnIce || 0;
    row.toiEvSeconds = t.evTimeOnIce || 0;
    row.toiPpSeconds = t.ppTimeOnIce || 0;
    row.toiShSeconds = t.shTimeOnIce || 0;
    row.positionCode = t.positionCode || row.positionCode;
    row.teamAbbrevs = t.teamAbbrevs || row.teamAbbrevs;
    if (t.gamesPlayed) row.gamesPlayed = t.gamesPlayed;
  }
  for (const t of goToi) {
    const row = goalies[t.playerId];
    if (!row) continue;
    row.toiTotalSeconds = t.timeOnIce || 0;
    row.gamesPlayed = t.gamesPlayed || row.gamesPlayed;
    row.teamAbbrevs = t.teamAbbrevs || row.teamAbbrevs;
  }

  // 5. Build league_context
  let wins = 0, losses = 0, otLosses = 0, gpSum = 0, gf = 0, ga = 0;
  for (const t of (standings?.standings || [])) {
    wins += t.wins || 0; losses += t.losses || 0; otLosses += t.otLosses || 0;
    gpSum += t.gamesPlayed || 0; gf += t.goalFor || 0; ga += t.goalAgainst || 0;
  }
  const totalDec = wins + losses + otLosses;
  const marginalGoalsPerWin = totalDec > 0 ? (gf + ga) / totalDec : 6.25;

  const allSk = Object.values(skaters);
  const totIxG = allSk.reduce((a, r) => a + r.ixG, 0);
  const totTOI = allSk.reduce((a, r) => a + r.toiTotalSeconds, 0);
  const totPPToi = allSk.reduce((a, r) => a + r.toiPpSeconds, 0);
  const totPPIxG = allSk.reduce((a, r) => a + (r.ixG_pp || 0), 0);
  const leagueXGPer60 = totTOI > 0 ? totIxG / (totTOI / 3600) : 0;
  // True empirical net goals per non-offsetting charged penalty minute:
  // (actual PP goals − actual SH goals) ÷ non-offsetting penalty minutes taken.
  // Automatically accounts for early PP endings (goals cancel the minor),
  // overlapping 5v3s, SHG risk, and excludes pulled-goalie 6v5/5v6.
  const ppXGPerMinute = counters.nonOffsettingPenMinTaken > 0
    ? (counters.ppGoalsActual - counters.shGoalsActual) / counters.nonOffsettingPenMinTaken
    : ((totPPToi / 5 / 60) > 0 ? totPPIxG / (totPPToi / 5 / 60) : 0);
  const penaltyValue = ppXGPerMinute * 2;

  const emptyArr = () => ({ ixG60: [], garPerGame: [], onIceXGF60: [], onIceXGA60: [], takeawayPer60: [], giveawayPer60: [], blockPer60: [] });
  const fArr = emptyArr(), dArr = emptyArr();
  for (const row of allSk) {
    if (row.gamesPlayed < 5) continue;
    const isF = row.positionCode === 'C' || row.positionCode === 'L' || row.positionCode === 'R';
    const isD = row.positionCode === 'D';
    const arr = isF ? fArr : isD ? dArr : null;
    if (!arr) continue;
    const th = row.toiTotalSeconds / 3600;
    const oh = row.onIceTOIAllSec / 3600;
    arr.ixG60.push(th > 0 ? row.ixG / th : 0);
    arr.garPerGame.push(((row.iG - row.ixG) + (row.penaltiesDrawn - row.penaltiesTaken) * penaltyValue) / row.gamesPlayed);
    if (oh > 0) { arr.onIceXGF60.push(row.onIceXGF / oh); arr.onIceXGA60.push(row.onIceXGA / oh); }
    if (th > 0) { arr.takeawayPer60.push(row.takeaways / th); arr.giveawayPer60.push(row.giveaways / th); arr.blockPer60.push(row.blocks / th); }
  }
  const seasonGames = parseInt(season.slice(0, 4), 10) >= 2026 ? 84 : 82;
  const posStats = (a) => {
    const s = x => x.slice().sort((p, q) => p - q);
    const ix = s(a.ixG60), gar = s(a.garPerGame);
    const oxf = s(a.onIceXGF60), oxa = s(a.onIceXGA60);
    const ta = s(a.takeawayPer60), ga2 = s(a.giveawayPer60), bl = s(a.blockPer60);
    const p82 = gar.map(v => v * seasonGames);
    return {
      count: gar.length,
      medianIxGPer60: quantile(ix, 0.5),
      q10IxGPer60: quantile(ix, 0.1),
      q90IxGPer60: quantile(ix, 0.9),
      replacementGARPerGame: quantile(gar, 0.1),
      medianGARPerGame: quantile(gar, 0.5),
      q90GARPerGame: quantile(gar, 0.9),
      q99GARPerGame: quantile(gar, 0.99),
      garPer82Quantiles: [5, 10, 25, 50, 75, 90, 95, 99].map(p => ({ p, value: quantile(p82, p / 100) })),
      medianOnIceXGF60: oxf.length ? quantile(oxf, 0.5) : undefined,
      medianOnIceXGA60: oxa.length ? quantile(oxa, 0.5) : undefined,
      medianTakeawayPer60: ta.length ? quantile(ta, 0.5) : undefined,
      medianGiveawayPer60: ga2.length ? quantile(ga2, 0.5) : undefined,
      medianBlockPer60: bl.length ? quantile(bl, 0.5) : undefined,
    };
  };
  const gsaxPerGame = Object.values(goalies).filter(g => g.gamesPlayed >= 15).map(g => (g.xGFaced - g.goalsAllowed) / g.gamesPlayed).sort((a, b) => a - b);
  const w82 = gsaxPerGame.map(v => (v * seasonGames) / Math.max(0.001, marginalGoalsPerWin));
  const goaliesCtx = {
    count: gsaxPerGame.length,
    medianGSAxPerGame: quantile(gsaxPerGame, 0.5),
    replacementGSAxPerGame: quantile(gsaxPerGame, 0.25),
    q90GSAxPerGame: quantile(gsaxPerGame, 0.9),
    q99GSAxPerGame: quantile(gsaxPerGame, 0.99),
    warPer82Quantiles: [5, 10, 25, 50, 75, 90, 95, 99].map(p => ({ p, value: quantile(w82, p / 100) })),
  };
  // True 5v5 baseline & counterfactual lifts (zero hardcoded constants):
  //   • Faceoffs: symmetric 5v5 Win − Loss 30s goal-rate swing (no PP/EN inflation)
  //   • Turnovers: 5v5 30s follow-up rate MINUS random 30s 5v5 baseline
  const baseline5v5GoalsPer30s = counters.sec5v5 > 0
    ? (counters.goals5v5 / 2) / (counters.sec5v5 / 30)
    : 0;
  const ozWin5v5 = counters.ozFaceoffWins5v5 > 0 ? counters.ozFaceoff5v5FollowupGF / counters.ozFaceoffWins5v5 : 0;
  const ozLoss5v5 = counters.ozFaceoffLosses5v5 > 0 ? counters.ozFaceoff5v5LossFollowupGF / counters.ozFaceoffLosses5v5 : 0;
  const dzLoss5v5 = counters.dzFaceoffLosses5v5 > 0 ? counters.dzFaceoff5v5LossFollowupGA / counters.dzFaceoffLosses5v5 : 0;
  const dzWin5v5 = counters.dzFaceoffWins5v5 > 0 ? counters.dzFaceoff5v5FollowupGA / counters.dzFaceoffWins5v5 : 0;
  const ozRate = counters.ozFaceoffWins5v5 > 0 && counters.ozFaceoffLosses5v5 > 0
    ? Math.max(0, ozWin5v5 - ozLoss5v5)
    : (counters.ozFaceoffWins > 0 ? counters.ozFaceoffFollowupGoalsFor / counters.ozFaceoffWins : undefined);
  const dzRate = counters.dzFaceoffWins5v5 > 0 && counters.dzFaceoffLosses5v5 > 0
    ? Math.max(0, dzLoss5v5 - dzWin5v5)
    : (counters.dzFaceoffWins > 0 ? counters.dzFaceoffFollowupGoalsAgainst / counters.dzFaceoffWins : undefined);
  const taRateRaw = counters.takeaways5v5 > 0 ? counters.takeaway5v5FollowupGF / counters.takeaways5v5 : undefined;
  const gaRateRaw = counters.giveaways5v5 > 0 ? counters.giveaway5v5FollowupGA / counters.giveaways5v5 : undefined;
  const takeawayGoalValue = taRateRaw != null
    ? Math.max(0, taRateRaw - baseline5v5GoalsPer30s)
    : (counters.takeaways > 0 ? counters.takeawayFollowupGoalsFor / counters.takeaways : undefined);
  const giveawayGoalValue = gaRateRaw != null
    ? Math.max(0, gaRateRaw - baseline5v5GoalsPer30s)
    : (counters.giveaways > 0 ? counters.giveawayFollowupGoalsAgainst / counters.giveaways : undefined);
  const context = {
    season,
    computedAt: new Date().toISOString(),
    marginalGoalsPerWin,
    leagueTotals: { wins, losses, otLosses, goalsFor: gf, goalsAgainst: ga, gamesCompleted: gpSum },
    skaters: { F: posStats(fArr), D: posStats(dArr) },
    goalies: goaliesCtx,
    leagueXGPer60,
    ppXGPerMinute,
    baseline5v5GoalsPer30s,
    ozGoalRatePerWin: ozRate,
    dzGoalRateAgainstPerWin: dzRate,
    faceoffValuePerWin: ozRate != null || dzRate != null ? ((ozRate || 0) + (dzRate || 0)) / 2 : undefined,
    takeawayGoalValue,
    giveawayGoalValue,
    hitGoalValue: counters.hits > 0 ? counters.hitFollowupGoalsFor / counters.hits : undefined,
    teamTotals,
  };

  const now = new Date().toISOString();
  fs.writeFileSync(path.join(OUT_DIR, `xg_lookup_${season}.json`), JSON.stringify(xgLookup));
  fs.writeFileSync(path.join(OUT_DIR, `war_skaters_${season}.json`), JSON.stringify({ schemaVersion: 2, season, computedAt: now, players: skaters }));
  fs.writeFileSync(path.join(OUT_DIR, `war_goalies_${season}.json`), JSON.stringify({ schemaVersion: 2, season, computedAt: now, players: goalies }));
  fs.writeFileSync(path.join(OUT_DIR, `league_context_${season}.json`), JSON.stringify(context));

  console.log(`[4/5] Games with shifts: ${gamesWithShifts}/${games.length}`);
  console.log(`[5/5] Done in ${Math.round((Date.now() - t0) / 1000)}s!`);
  console.log(`  skaters=${Object.keys(skaters).length} (F=${context.skaters.F.count}, D=${context.skaters.D.count}), goalies=${context.goalies.count}, mgw=${marginalGoalsPerWin.toFixed(3)}, ppXG/min=${ppXGPerMinute.toFixed(4)}`);

  const meier = skaters[8478414];
  if (meier) console.log('  Timo Meier 2026-27 sample:', {
    gp: meier.gamesPlayed, iG: meier.iG, ixG: Number(meier.ixG.toFixed(2)),
    A1: meier.primaryAssists, A2: meier.secondaryAssists,
    A1_5v5: meier.assistedShotG_5v5, A2_5v5: meier.assistedShotG_5v5_A2,
    pDrawn: meier.penaltiesDrawn, pTaken: meier.penaltiesTaken,
    pmDrawn: meier.penaltyMinutesDrawn, pmTaken: meier.penaltyMinutesTaken,
    ta: meier.takeaways, ga: meier.giveaways,
    onIceXGF: Number(meier.onIceXGF.toFixed(2)), onIceXGA: Number(meier.onIceXGA.toFixed(2)),
    onIceTOI_min: Math.round(meier.onIceTOIAllSec / 60),
  });
})();

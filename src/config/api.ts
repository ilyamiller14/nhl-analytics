/**
 * API Configuration
 *
 * Handles environment-specific API URLs.
 * - Development: Uses Vite proxy (localhost)
 * - Production: Uses Cloudflare Worker
 */

const isDev = import.meta.env.DEV;

// Your Cloudflare Worker URL (update after deployment)
const WORKER_URL = import.meta.env.VITE_API_WORKER_URL || 'https://nhl-api-proxy.deepdivenhl.workers.dev';

export const API_CONFIG = {
  // NHL Web API (main API)
  NHL_WEB: isDev ? '/api/nhl' : `${WORKER_URL}/web`,

  // NHL Stats API (shift data)
  NHL_STATS: isDev ? '/api/stats' : `${WORKER_URL}/stats`,

  // NHL Search API
  NHL_SEARCH: isDev ? '/api/search' : `${WORKER_URL}/search`,

  // Pre-cached team data (from KV storage)
  // Returns all play-by-play data for a team instantly
  CACHED_TEAM_PBP: (teamAbbrev: string) =>
    isDev ? null : `${WORKER_URL}/cached/team/${teamAbbrev}/pbp`,

  // Cache status endpoint
  CACHE_STATUS: isDev ? null : `${WORKER_URL}/cached/status`,
};

// Helper to get full URL for each API type
export function getNhlWebUrl(path: string): string {
  return `${API_CONFIG.NHL_WEB}${path}`;
}

export function getNhlStatsUrl(path: string): string {
  return `${API_CONFIG.NHL_STATS}${path}`;
}

export function getNhlSearchUrl(path: string): string {
  return `${API_CONFIG.NHL_SEARCH}${path}`;
}

/**
 * Fetch all rows from an api.nhle.com/stats/rest/en/* report endpoint.
 * As of late 2026, NHL Stats REST rejects `limit=-1`, `seasonId=X`, and
 * missing `sort`. This helper uses `isAggregate=false&isGame=false`,
 * explicit sort, bounded pagination (`limit=100`), and range filters
 * (`seasonId<=X and seasonId>=X`).
 */
export async function fetchNhlStatsAllPages<T = any>(
  endpoint: string,
  season: string,
  options: {
    sortProperty?: string;
    gameTypeId?: number | null;
    extraClauses?: string[];
  } = {},
): Promise<T[]> {
  const { sortProperty = 'playerId', gameTypeId = 2, extraClauses = [] } = options;
  const PAGE_SIZE = 100;
  const sort = encodeURIComponent(JSON.stringify([{ property: sortProperty, direction: 'ASC' }]));
  const clauses = [`seasonId<=${season}`, `seasonId>=${season}`, ...extraClauses];
  if (gameTypeId != null) clauses.unshift(`gameTypeId=${gameTypeId}`);
  const cayenneExp = encodeURIComponent(clauses.join(' and '));

  const out: T[] = [];
  for (let start = 0; start < 5000; start += PAGE_SIZE) {
    const url = getNhlStatsUrl(
      `${endpoint}?isAggregate=false&isGame=false&sort=${sort}&start=${start}&limit=${PAGE_SIZE}&cayenneExp=${cayenneExp}`
    );
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`NHL stats fetch failed for ${endpoint} (${season}, start=${start}): ${res.status}`);
    }
    const json = await res.json();
    const rows: T[] = Array.isArray(json?.data) ? json.data : [];
    out.push(...rows);
    const total = typeof json?.total === 'number' ? json.total : null;
    if (rows.length < PAGE_SIZE) break;
    if (total != null && out.length >= total) break;
  }
  return out;
}

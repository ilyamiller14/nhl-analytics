/**
 * Team Analytics Service
 *
 * Derives only metrics that come directly from NHL API team stats.
 * All estimated/regressed/rated/odds values were removed — they were hardcoded guesses.
 */

import type { TeamStats } from './teamStatsService';
import { seasonLength } from './warService';

export interface TeamAdvancedAnalytics {
  goalsForPerGame: number;
  goalsAgainstPerGame: number;
  goalDifferentialPerGame: number;
  powerPlayPct: number;
  penaltyKillPct: number;
  specialTeamsIndex: number; // PP% + PK% — a pure sum, not an estimate
  pointsPace: number;        // Projection of current points-per-game over season length
}

export function calculateTeamAnalytics(stats: TeamStats): TeamAdvancedAnalytics {
  const gp = stats.gamesPlayed || 1;
  const ppPct = stats.powerPlayPercentage || 0;
  const pkPct = stats.penaltyKillPercentage || 0;

  return {
    goalsForPerGame: stats.goalsFor / gp,
    goalsAgainstPerGame: stats.goalsAgainst / gp,
    goalDifferentialPerGame: (stats.goalsFor - stats.goalsAgainst) / gp,
    powerPlayPct: ppPct,
    penaltyKillPct: pkPct,
    specialTeamsIndex: Math.round((ppPct + pkPct) * 10) / 10,
    pointsPace: gp > 0 ? Math.round((stats.points / gp) * seasonLength()) : 0,
  };
}

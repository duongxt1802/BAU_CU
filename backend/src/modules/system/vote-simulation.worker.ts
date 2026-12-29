import { randomInt } from "node:crypto";
import { prisma } from "../../config/database.js";
import { env } from "../../config/env.js";
import { castBallot } from "../votes/cast-ballot.js";
import { percentage, remainingCount, resolveEligibleCount } from "../reports/report-math.js";
import {
  captureSimulationBaseline,
  loadAbstainedStudentIds,
  restoreElectionSimulationBaseline,
  saveAbstainedStudentIds
} from "./simulation-baseline.js";

const LOOP_MS = 1_000;
const MIN_DELAY_MS = 15_000;
const MAX_DELAY_MS = 20_000;
const TARGET_TICKS = 12;
const HISTORY_LIMIT = 40;

export type SimulationOutcome = "candidate" | "blank" | "abstain";

export type LiveCandidateHistoryPoint = {
  id: string;
  votes: number;
};

export type LiveBallotHistoryPoint = {
  at: string;
  ballotCount: number;
  participationCount: number;
  addedBallots: number;
  blankCount?: number;
  candidates: LiveCandidateHistoryPoint[];
};

type SimulationState = {
  running: boolean;
  nextTickAt: number | null;
  lastTickAt: number | null;
  lastAddedBallots: number;
  completed: boolean;
  history: LiveBallotHistoryPoint[];
};

export type LiveElectionSimulation = {
  id: string;
  title: string;
  status: string;
  eligibleCount: number;
  participationCount: number;
  ballotCount: number;
  notVotedCount: number;
  abstainedCount: number;
  remainingCount: number;
  turnoutPercentage: number;
  simulation: {
    running: boolean;
    completed: boolean;
    nextTickAt: string | null;
    lastTickAt: string | null;
    lastAddedBallots: number;
    secondsUntilNextTick: number | null;
    history: LiveBallotHistoryPoint[];
  };
};

const states = new Map<string, SimulationState>();
let timer: ReturnType<typeof setInterval> | null = null;
let looping = false;

export function isVoteSimulationEnabled() {
  return env.NODE_ENV !== "production";
}

export function nextSimulationDelayMs() {
  return MIN_DELAY_MS + randomInt(0, MAX_DELAY_MS - MIN_DELAY_MS + 1);
}

export function simulationBatchSize(remaining: number) {
  if (remaining <= 0) return 0;
  return Math.min(remaining, Math.max(1, Math.ceil(remaining / TARGET_TICKS)));
}

export function pickSimulationOutcome(): SimulationOutcome {
  const roll = randomInt(0, 100);
  if (roll < 15) return "abstain";
  if (roll < 23) return "blank";
  return "candidate";
}

function getState(electionId: string): SimulationState {
  const current = states.get(electionId);
  if (current) return current;
  const created: SimulationState = {
    running: false,
    nextTickAt: null,
    lastTickAt: null,
    lastAddedBallots: 0,
    completed: false,
    history: []
  };
  states.set(electionId, created);
  return created;
}

function scheduleNextTick(state: SimulationState) {
  state.nextTickAt = Date.now() + nextSimulationDelayMs();
}

async function loadCandidateVoteSnapshot(electionId: string) {
  const [candidates, groupedBallots] = await Promise.all([
    prisma.candidate.findMany({
      where: { electionId },
      select: { id: true },
      orderBy: { candidateCode: "asc" }
    }),
    prisma.ballot.groupBy({
      by: ["candidateId"],
      where: { electionId },
      _count: { _all: true }
    })
  ]);
  const voteMap = new Map(groupedBallots.map(item => [item.candidateId, item._count._all]));
  return {
    blankCount: voteMap.get(null) ?? 0,
    candidates: candidates.map(candidate => ({ id: candidate.id, votes: voteMap.get(candidate.id) ?? 0 }))
  };
}

function recordHistory(
  state: SimulationState,
  ballotCount: number,
  participationCount: number,
  addedBallots: number,
  snapshot: { blankCount?: number; candidates?: LiveCandidateHistoryPoint[] } = {}
) {
  const candidates = snapshot.candidates || [];
  const last = state.history[state.history.length - 1];
  const sameCandidates = Boolean(last) && JSON.stringify(last.candidates || []) === JSON.stringify(candidates);
  if (last && last.ballotCount === ballotCount && last.participationCount === participationCount && addedBallots === 0 && sameCandidates) {
    return;
  }
  state.history.push({
    at: new Date().toISOString(),
    ballotCount,
    participationCount,
    addedBallots,
    blankCount: snapshot.blankCount ?? 0,
    candidates
  });
  if (state.history.length > HISTORY_LIMIT) {
    state.history.splice(0, state.history.length - HISTORY_LIMIT);
  }
}

export function getElectionSimulationView(electionId: string) {
  const state = getState(electionId);
  const nextTickAt = state.nextTickAt ?? null;
  const now = Date.now();
  return {
    running: Boolean(state.running),
    completed: Boolean(state.completed),
    nextTickAt: nextTickAt ? new Date(nextTickAt).toISOString() : null,
    lastTickAt: state.lastTickAt ? new Date(state.lastTickAt).toISOString() : null,
    lastAddedBallots: state.lastAddedBallots ?? 0,
    secondsUntilNextTick: nextTickAt ? Math.max(0, Math.ceil((nextTickAt - now) / 1000)) : null,
    history: state.history
  };
}

async function loadOpenElectionProgress(electionId: string) {
  const election = await prisma.election.findUnique({
    where: { id: electionId },
    select: {
      id: true,
      title: true,
      status: true,
      startAt: true,
      endAt: true,
      eligibleVoterCountSnapshot: true,
      candidates: { select: { id: true } },
      _count: { select: { eligibilities: true, participations: true, ballots: true } }
    }
  });
  if (!election) return null;

  const eligibleCount = resolveEligibleCount(election.eligibleVoterCountSnapshot, election._count.eligibilities);
  const [eligibilities, participations, abstainedStudentIds] = await Promise.all([
    prisma.eligibility.findMany({ where: { electionId }, select: { studentId: true } }),
    prisma.voteParticipation.findMany({ where: { electionId }, select: { studentId: true } }),
    loadAbstainedStudentIds(electionId)
  ]);
  const voted = new Set(participations.map(item => item.studentId).filter((id): id is string => Boolean(id)));
  const abstained = new Set(abstainedStudentIds.filter(studentId => !voted.has(studentId)));
  const remaining = eligibilities.filter(item => !voted.has(item.studentId) && !abstained.has(item.studentId)).length;
  return {
    election,
    eligibleCount,
    participationCount: election._count.participations,
    ballotCount: election._count.ballots,
    abstainedCount: abstained.size,
    remaining
  };
}

async function pickRemainingVoters(electionId: string, limit: number) {
  const [eligibilities, participations, abstainedStudentIds] = await Promise.all([
    prisma.eligibility.findMany({ where: { electionId }, select: { studentId: true } }),
    prisma.voteParticipation.findMany({ where: { electionId }, select: { studentId: true } }),
    loadAbstainedStudentIds(electionId)
  ]);
  const voted = new Set(participations.map(item => item.studentId).filter((id): id is string => Boolean(id)));
  const abstained = new Set(abstainedStudentIds);
  const remaining = eligibilities
    .map(item => item.studentId)
    .filter(studentId => !voted.has(studentId) && !abstained.has(studentId));

  for (let index = remaining.length - 1; index > 0; index -= 1) {
    const swapIndex = randomInt(0, index + 1);
    [remaining[index], remaining[swapIndex]] = [remaining[swapIndex], remaining[index]];
  }

  return remaining.slice(0, limit);
}

export async function startElectionSimulation(electionId: string) {
  if (!isVoteSimulationEnabled()) {
    return { error: "DISABLED" as const };
  }

  const progress = await loadOpenElectionProgress(electionId);
  if (!progress) return { error: "NOT_FOUND" as const };
  if (progress.election.status !== "OPEN") return { error: "NOT_OPEN" as const };
  if (progress.election.candidates.length === 0) return { error: "NO_CANDIDATES" as const };

  const now = new Date();
  if (now < progress.election.startAt || now >= progress.election.endAt) {
    return { error: "NOT_OPEN" as const };
  }

  const state = getState(electionId);
  if (progress.remaining === 0) {
    state.running = false;
    state.completed = true;
    state.nextTickAt = null;
    return { error: "ALREADY_COMPLETE" as const, progress };
  }

  await captureSimulationBaseline(electionId);
  state.running = true;
  state.completed = false;
  recordHistory(state, progress.ballotCount, progress.participationCount, 0, await loadCandidateVoteSnapshot(electionId));
  scheduleNextTick(state);
  return { progress, state };
}

export function stopElectionSimulation(electionId: string) {
  const state = getState(electionId);
  state.running = false;
  state.nextTickAt = null;
  return state;
}

export async function resetElectionSimulation(electionId: string) {
  stopElectionSimulation(electionId);
  const restored = await restoreElectionSimulationBaseline(electionId);
  if ("error" in restored) return restored;

  const state = getState(electionId);
  state.completed = false;
  state.lastAddedBallots = 0;
  state.lastTickAt = null;
  state.history = [];
  const progress = await loadOpenElectionProgress(electionId);
  if (progress) {
    recordHistory(state, progress.ballotCount, progress.participationCount, 0, await loadCandidateVoteSnapshot(electionId));
  }
  return restored;
}

async function tickElection(electionId: string) {
  const state = getState(electionId);
  if (!state.running) return;

  const progress = await loadOpenElectionProgress(electionId);
  if (!progress || progress.election.status !== "OPEN") {
    state.running = false;
    state.nextTickAt = null;
    return;
  }

  const now = new Date();
  if (now < progress.election.startAt || now >= progress.election.endAt) {
    state.running = false;
    state.nextTickAt = null;
    return;
  }

  if (progress.remaining === 0 || progress.election.candidates.length === 0) {
    state.running = false;
    state.completed = progress.remaining === 0;
    state.nextTickAt = null;
    return;
  }

  const batchSize = simulationBatchSize(progress.remaining);
  const voters = await pickRemainingVoters(electionId, batchSize);
  const abstained = new Set(await loadAbstainedStudentIds(electionId));
  let added = 0;

  for (const studentId of voters) {
    const outcome = pickSimulationOutcome();
    if (outcome === "abstain") {
      abstained.add(studentId);
      continue;
    }
    const candidateId = outcome === "blank"
      ? null
      : progress.election.candidates[randomInt(0, progress.election.candidates.length)].id;
    const result = await castBallot(electionId, studentId, candidateId);
    if ("participation" in result) added += 1;
  }

  await saveAbstainedStudentIds(electionId, [...abstained]);

  const after = await loadOpenElectionProgress(electionId);
  state.lastTickAt = Date.now();
  state.lastAddedBallots = added;
  if (after) recordHistory(state, after.ballotCount, after.participationCount, added, await loadCandidateVoteSnapshot(electionId));

  if (!after || after.remaining === 0) {
    state.running = false;
    state.completed = true;
    state.nextTickAt = null;
    console.log(`[Giả lập bỏ phiếu] Cuộc bầu cử ${electionId} đã xét hết cử tri còn lại.`);
    return;
  }

  scheduleNextTick(state);
  console.log(`[Giả lập bỏ phiếu] ${electionId}: thêm ${added} phiếu, còn ${after.remaining} cử tri chưa xét.`);
}

export async function processVoteSimulations() {
  if (looping || !isVoteSimulationEnabled()) return;
  looping = true;
  try {
    const now = Date.now();
    for (const [electionId, state] of states) {
      if (!state.running || state.nextTickAt === null || state.nextTickAt > now) continue;
      try {
        await tickElection(electionId);
      } catch (error) {
        console.error(`[Giả lập bỏ phiếu] Không thể cập nhật cuộc bầu cử ${electionId}:`, error);
        scheduleNextTick(state);
      }
    }
  } catch (error) {
    console.error("[Giả lập bỏ phiếu] Lỗi khi chạy giả lập:", error);
  } finally {
    looping = false;
  }
}

export async function buildLiveSimulationSnapshot(): Promise<{
  enabled: boolean;
  intervalSeconds: { min: number; max: number };
  elections: LiveElectionSimulation[];
}> {
  const elections = await prisma.election.findMany({
    where: { status: "OPEN" },
    select: {
      id: true,
      title: true,
      status: true,
      eligibleVoterCountSnapshot: true,
      _count: { select: { eligibilities: true, participations: true, ballots: true } }
    },
    orderBy: { createdAt: "desc" }
  });

  const now = Date.now();
  return {
    enabled: isVoteSimulationEnabled(),
    intervalSeconds: { min: 15, max: 20 },
    elections: await Promise.all(elections.map(async election => {
      const eligibleCount = resolveEligibleCount(election.eligibleVoterCountSnapshot, election._count.eligibilities);
      const participationCount = election._count.participations;
      const ballotCount = election._count.ballots;
      const progress = await loadOpenElectionProgress(election.id);
      const abstainedCount = progress?.abstainedCount ?? 0;
      const remaining = progress?.remaining ?? remainingCount(eligibleCount, participationCount);
      const state = getState(election.id);
      recordHistory(state, ballotCount, participationCount, 0, await loadCandidateVoteSnapshot(election.id));
      const nextTickAt = state.nextTickAt ?? null;
      return {
        id: election.id,
        title: election.title,
        status: election.status,
        eligibleCount,
        participationCount,
        ballotCount,
        notVotedCount: remainingCount(eligibleCount, participationCount),
        abstainedCount,
        remainingCount: remaining,
        turnoutPercentage: percentage(participationCount, eligibleCount),
        simulation: {
          running: Boolean(state.running),
          completed: Boolean(state.completed) || remaining === 0,
          nextTickAt: nextTickAt ? new Date(nextTickAt).toISOString() : null,
          lastTickAt: state.lastTickAt ? new Date(state.lastTickAt).toISOString() : null,
          lastAddedBallots: state.lastAddedBallots ?? 0,
          secondsUntilNextTick: nextTickAt ? Math.max(0, Math.ceil((nextTickAt - now) / 1000)) : null,
          history: state.history
        }
      };
    }))
  };
}

export function startVoteSimulationWorker() {
  if (!isVoteSimulationEnabled()) return () => undefined;
  if (timer) return () => stopVoteSimulationWorker();
  void processVoteSimulations();
  timer = setInterval(() => void processVoteSimulations(), LOOP_MS);
  console.log("[Giả lập bỏ phiếu] Giả lập chỉ chạy khi quản trị viên chọn cuộc bầu cử đang mở.");
  return () => stopVoteSimulationWorker();
}

function stopVoteSimulationWorker() {
  if (timer) clearInterval(timer);
  timer = null;
  for (const state of states.values()) {
    state.running = false;
    state.nextTickAt = null;
  }
}

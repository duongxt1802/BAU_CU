import type { PrismaClient } from "../../generated/prisma/client.js";
import { loadAbstainedStudentIds } from "../system/simulation-baseline.js";
import { getElectionSimulationView } from "../system/vote-simulation.worker.js";
import { classKey, createClassBucket, sortClassRows, withClassTurnout } from "./class-turnout.js";
import { loadElectionTally } from "./election-tally.js";
import { loadVoteTimeline } from "./vote-timeline.js";

export async function buildLiveElectionMonitor(prisma: PrismaClient, electionId: string) {
  const tally = await loadElectionTally(prisma, electionId);
  if (!tally) return null;

  const [eligibilities, participations] = await Promise.all([
    prisma.eligibility.findMany({
      where: { electionId },
      select: {
        studentId: true,
        student: { select: { classId: true, class: { select: { id: true, code: true, name: true } } } }
      }
    }),
    prisma.voteParticipation.findMany({
      where: { electionId },
      select: { studentId: true }
    })
  ]);

  const votedIds = new Set(participations.map(item => item.studentId).filter((id): id is string => Boolean(id)));
  const abstainedIds = new Set((await loadAbstainedStudentIds(electionId)).filter(studentId => !votedIds.has(studentId)));
  const classMap = new Map<string, ReturnType<typeof createClassBucket>>();
  let remainingVoterCount = 0;

  for (const item of eligibilities) {
    const key = classKey(item.student.class);
    const current = classMap.get(key) ?? createClassBucket(item.student.class);
    current.eligibleCount += 1;
    if (votedIds.has(item.studentId)) current.participationCount += 1;
    else if (!abstainedIds.has(item.studentId)) remainingVoterCount += 1;
    classMap.set(key, current);
  }

  return {
    election: tally.election,
    summary: {
      eligibleCount: tally.summary.eligibleCount,
      participationCount: tally.summary.participationCount,
      notVotedCount: tally.summary.notVotedCount,
      abstainedCount: abstainedIds.size,
      remainingCount: remainingVoterCount,
      ballotCount: tally.summary.ballotCount,
      blankCount: tally.summary.blankCount,
      validVoteCount: tally.summary.validVoteCount,
      turnoutPercentage: tally.summary.turnoutPercentage
    },
    candidates: tally.candidates,
    classTurnout: sortClassRows([...classMap.values()].map(withClassTurnout)),
    voteTimeline: await loadVoteTimeline(prisma, electionId, tally.candidates.map(candidate => candidate.id)),
    simulation: getElectionSimulationView(electionId)
  };
}

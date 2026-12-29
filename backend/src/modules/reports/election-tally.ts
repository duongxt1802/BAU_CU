import type { Prisma, PrismaClient } from "../../generated/prisma/client.js";
import { percentage, remainingCount, resolveEligibleCount } from "./report-math.js";

type DbClient = Pick<PrismaClient, "election" | "eligibility" | "voteParticipation" | "ballot">
  | Pick<Prisma.TransactionClient, "election" | "eligibility" | "voteParticipation" | "ballot">;

export async function loadElectionTally(db: DbClient, electionId: string) {
  const election = await db.election.findUnique({
    where: { id: electionId },
    select: {
      id: true,
      title: true,
      status: true,
      electionType: true,
      startAt: true,
      endAt: true,
      eligibleVoterCountSnapshot: true,
      candidates: {
        select: { id: true, candidateCode: true, fullName: true },
        orderBy: { candidateCode: "asc" }
      },
      _count: { select: { eligibilities: true, participations: true, ballots: true } }
    }
  });

  if (!election) return null;

  const [countedEligible, participationCount, ballotCount, groupedBallots] = await Promise.all([
    election.eligibleVoterCountSnapshot === null
      ? db.eligibility.count({ where: { electionId } })
      : Promise.resolve(election._count.eligibilities),
    db.voteParticipation.count({ where: { electionId } }),
    db.ballot.count({ where: { electionId } }),
    db.ballot.groupBy({
      by: ["candidateId"],
      where: { electionId },
      _count: { _all: true }
    })
  ]);
  const eligibleCount = resolveEligibleCount(election.eligibleVoterCountSnapshot, countedEligible);

  const voteMap = new Map(groupedBallots.map(item => [item.candidateId, item._count._all]));
  const blankCount = voteMap.get(null) ?? 0;
  const validVoteCount = Math.max(ballotCount - blankCount, 0);
  const aggregatedVoteCount = groupedBallots.reduce((sum, item) => sum + item._count._all, 0);

  return {
    election: {
      id: election.id,
      title: election.title,
      status: election.status,
      electionType: election.electionType,
      startAt: election.startAt.toISOString(),
      endAt: election.endAt.toISOString()
    },
    summary: {
      eligibleCount,
      participationCount,
      notVotedCount: remainingCount(eligibleCount, participationCount),
      ballotCount,
      blankCount,
      validVoteCount,
      totalVotes: ballotCount,
      turnoutPercentage: percentage(participationCount, eligibleCount)
    },
    candidates: election.candidates.map(candidate => {
      const votes = voteMap.get(candidate.id) ?? 0;
      return {
        id: candidate.id,
        candidateCode: candidate.candidateCode,
        fullName: candidate.fullName,
        votes,
        percentage: percentage(votes, validVoteCount)
      };
    }),
    countsMatch: participationCount === ballotCount,
    aggregateMatch: aggregatedVoteCount === ballotCount
  };
}

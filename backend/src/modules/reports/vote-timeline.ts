import type { PrismaClient } from "../../generated/prisma/client.js";

export type VoteTimelinePoint = {
  at: string;
  intervalBallots: number;
  cumulativeBallots: number;
  intervalValidVotes: number;
  cumulativeValidVotes: number;
  intervalBlankVotes: number;
  cumulativeBlankVotes: number;
  candidates: Array<{
    id: string;
    intervalVotes: number;
    cumulativeVotes: number;
  }>;
};

export type VoteTimeline = {
  bucketMinutes: number;
  source: "BALLOT_CREATED_AT";
  points: VoteTimelinePoint[];
};

function bucketMinutesForSpan(spanMs: number) {
  const hours = spanMs / 3_600_000;
  if (hours > 48) return 60;
  if (hours > 6) return 15;
  return 5;
}

function floorToBucket(timeMs: number, bucketMinutes: number) {
  const size = bucketMinutes * 60_000;
  return Math.floor(timeMs / size) * size;
}

export async function loadVoteTimeline(
  prisma: PrismaClient,
  electionId: string,
  candidateIds: string[]
): Promise<VoteTimeline> {
  const ballots = await prisma.ballot.findMany({
    where: { electionId },
    select: { candidateId: true, createdAt: true },
    orderBy: { createdAt: "asc" }
  });

  if (ballots.length === 0) {
    return { bucketMinutes: 5, source: "BALLOT_CREATED_AT", points: [] };
  }

  const firstMs = ballots[0].createdAt.getTime();
  const lastMs = ballots[ballots.length - 1].createdAt.getTime();
  const bucketMinutes = bucketMinutesForSpan(Math.max(lastMs - firstMs, 0));
  const startBucket = floorToBucket(firstMs, bucketMinutes);
  const endBucket = floorToBucket(lastMs, bucketMinutes);
  const bucketSize = bucketMinutes * 60_000;

  const buckets = new Map<number, { ballots: number; blanks: number; votes: Map<string, number> }>();
  for (let cursor = startBucket; cursor <= endBucket; cursor += bucketSize) {
    buckets.set(cursor, { ballots: 0, blanks: 0, votes: new Map(candidateIds.map(id => [id, 0])) });
  }

  for (const ballot of ballots) {
    const key = floorToBucket(ballot.createdAt.getTime(), bucketMinutes);
    const bucket = buckets.get(key);
    if (!bucket) continue;
    bucket.ballots += 1;
    if (!ballot.candidateId) {
      bucket.blanks += 1;
      continue;
    }
    bucket.votes.set(ballot.candidateId, (bucket.votes.get(ballot.candidateId) ?? 0) + 1);
  }

  let cumulativeBallots = 0;
  let cumulativeValidVotes = 0;
  let cumulativeBlankVotes = 0;
  const cumulativeByCandidate = new Map(candidateIds.map(id => [id, 0]));

  const points: VoteTimelinePoint[] = [...buckets.entries()].map(([timeMs, bucket]) => {
    cumulativeBallots += bucket.ballots;
    cumulativeBlankVotes += bucket.blanks;
    const intervalValidVotes = bucket.ballots - bucket.blanks;
    cumulativeValidVotes += intervalValidVotes;
    for (const candidateId of candidateIds) {
      cumulativeByCandidate.set(candidateId, (cumulativeByCandidate.get(candidateId) ?? 0) + (bucket.votes.get(candidateId) ?? 0));
    }
    return {
      at: new Date(timeMs).toISOString(),
      intervalBallots: bucket.ballots,
      cumulativeBallots,
      intervalValidVotes,
      cumulativeValidVotes,
      intervalBlankVotes: bucket.blanks,
      cumulativeBlankVotes,
      candidates: candidateIds.map(id => ({
        id,
        intervalVotes: bucket.votes.get(id) ?? 0,
        cumulativeVotes: cumulativeByCandidate.get(id) ?? 0
      }))
    };
  });

  return { bucketMinutes, source: "BALLOT_CREATED_AT", points };
}

import { prisma } from "../../config/database.js";

export type CastBallotError =
  | "NOT_FOUND"
  | "ELECTION_CLOSED"
  | "NOT_ELIGIBLE"
  | "INVALID_CANDIDATE"
  | "ALREADY_VOTED";

export type CastBallotResult =
  | { participation: { id: string; createdAt: Date } }
  | { error: CastBallotError };

function isUniqueConstraintError(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "P2002";
}

// Danh tinh chi nam trong VoteParticipation; Ballot khong luu studentId.
// candidateId = null la phieu trang: van tinh la da tham gia, khong cong cho ung vien nao.
export async function castBallot(electionId: string, studentId: string, candidateId: string | null): Promise<CastBallotResult> {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Election" WHERE "id" = ${electionId}::uuid FOR UPDATE`;
      const election = await tx.election.findUnique({
        where: { id: electionId },
        select: { id: true, status: true, startAt: true, endAt: true }
      });

      if (!election) return { error: "NOT_FOUND" as const };

      const now = new Date();
      if (election.status !== "OPEN" || now < election.startAt || now >= election.endAt) {
        return { error: "ELECTION_CLOSED" as const };
      }

      const eligibility = await tx.eligibility.findUnique({
        where: { electionId_studentId: { electionId, studentId } },
        select: { id: true }
      });
      if (!eligibility) return { error: "NOT_ELIGIBLE" as const };

      if (candidateId) {
        const candidate = await tx.candidate.findFirst({
          where: { id: candidateId, electionId },
          select: { id: true }
        });
        if (!candidate) return { error: "INVALID_CANDIDATE" as const };
      }

      const participation = await tx.voteParticipation.create({
        data: { electionId, studentId },
        select: { id: true, createdAt: true }
      });

      await tx.ballot.create({
        data: { electionId, candidateId },
        select: { id: true }
      });

      return { participation };
    });
  } catch (error) {
    if (isUniqueConstraintError(error)) return { error: "ALREADY_VOTED" as const };
    throw error;
  }
}

-- Allow blank ballots: a participation still exists, but no candidate is chosen.
ALTER TABLE "Ballot" ALTER COLUMN "candidateId" DROP NOT NULL;

CREATE TABLE "ElectionSimulationSession" (
    "electionId" UUID NOT NULL,
    "baselineParticipationIds" JSONB NOT NULL,
    "baselineBallotIds" JSONB NOT NULL,
    "abstainedStudentIds" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ElectionSimulationSession_pkey" PRIMARY KEY ("electionId")
);

ALTER TABLE "ElectionSimulationSession"
ADD CONSTRAINT "ElectionSimulationSession_electionId_fkey"
FOREIGN KEY ("electionId") REFERENCES "Election"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

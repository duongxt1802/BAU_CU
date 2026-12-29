import { prisma } from "../../config/database.js";

type DemoRestorePlan = {
  title: string;
  voterCodes: string[];
};

function padCode(index: number) {
  return `SV${String(index).padStart(3, "0")}`;
}

function rangeCodes(from: number, to: number) {
  return Array.from({ length: to - from + 1 }, (_, index) => padCode(from + index));
}

const DEMO_RESTORE_PLANS: DemoRestorePlan[] = [
  { title: "Bầu lớp trưởng D18CNPM1", voterCodes: rangeCodes(2, 9) },
  { title: "Bầu Bí thư Chi đoàn Khoa Công nghệ thông tin", voterCodes: rangeCodes(2, 37) },
  { title: "Bầu chủ nhiệm Câu lạc bộ Lập trình", voterCodes: rangeCodes(21, 29) },
  { title: "Bầu đại diện sinh viên toàn trường năm 2026", voterCodes: rangeCodes(1, 78) }
];

function asIdList(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export async function captureSimulationBaseline(electionId: string) {
  const existing = await prisma.electionSimulationSession.findUnique({ where: { electionId } });
  if (existing) return existing;

  const [participations, ballots] = await Promise.all([
    prisma.voteParticipation.findMany({ where: { electionId }, select: { id: true } }),
    prisma.ballot.findMany({ where: { electionId }, select: { id: true } })
  ]);

  return prisma.electionSimulationSession.create({
    data: {
      electionId,
      baselineParticipationIds: participations.map(item => item.id),
      baselineBallotIds: ballots.map(item => item.id),
      abstainedStudentIds: []
    }
  });
}

export async function loadAbstainedStudentIds(electionId: string) {
  const session = await prisma.electionSimulationSession.findUnique({
    where: { electionId },
    select: { abstainedStudentIds: true }
  });
  return asIdList(session?.abstainedStudentIds);
}

export async function saveAbstainedStudentIds(electionId: string, studentIds: string[]) {
  await captureSimulationBaseline(electionId);
  await prisma.electionSimulationSession.update({
    where: { electionId },
    data: { abstainedStudentIds: [...new Set(studentIds)] }
  });
}

async function restoreDemoElectionVotes(electionId: string, title: string) {
  const plan = DEMO_RESTORE_PLANS.find(item => item.title === title);
  if (!plan) return false;

  const [students, candidates] = await Promise.all([
    prisma.student.findMany({
      where: { studentCode: { in: plan.voterCodes } },
      select: { id: true, studentCode: true }
    }),
    prisma.candidate.findMany({
      where: { electionId },
      select: { id: true },
      orderBy: { candidateCode: "asc" }
    })
  ]);
  if (candidates.length === 0) return false;

  const studentByCode = new Map(students.map(student => [student.studentCode, student.id]));
  const voterIds = plan.voterCodes.map(code => studentByCode.get(code)).filter((id): id is string => Boolean(id));

  await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "Election" WHERE "id" = ${electionId}::uuid FOR UPDATE`;
    // Keep the oldest matching rows so receipts sealed on the ledger survive a reset.
    const orderBy = [{ createdAt: "asc" as const }, { id: "asc" as const }];
    const participations = await tx.voteParticipation.findMany({ where: { electionId }, orderBy, select: { id: true, studentId: true } });
    const ballots = await tx.ballot.findMany({ where: { electionId }, orderBy, select: { id: true, candidateId: true } });

    const missingVoters = new Set(voterIds);
    const keptParticipations: string[] = [];
    for (const item of participations) {
      if (item.studentId && missingVoters.delete(item.studentId)) keptParticipations.push(item.id);
    }

    const quota = new Map<string, number>();
    voterIds.forEach((_, index) => {
      const candidateId = candidates[index % candidates.length].id;
      quota.set(candidateId, (quota.get(candidateId) ?? 0) + 1);
    });
    const keptBallots: string[] = [];
    for (const item of ballots) {
      const remaining = item.candidateId ? quota.get(item.candidateId) ?? 0 : 0;
      if (item.candidateId && remaining > 0) {
        quota.set(item.candidateId, remaining - 1);
        keptBallots.push(item.id);
      }
    }
    const newBallots = [...quota].flatMap(([candidateId, count]) =>
      Array.from({ length: count }, () => ({ electionId, candidateId })));

    await tx.ballot.deleteMany({ where: { electionId, id: { notIn: keptBallots } } });
    await tx.voteParticipation.deleteMany({ where: { electionId, id: { notIn: keptParticipations } } });
    if (missingVoters.size > 0) {
      await tx.voteParticipation.createMany({ data: [...missingVoters].map(studentId => ({ electionId, studentId })) });
    }
    if (newBallots.length > 0) await tx.ballot.createMany({ data: newBallots });
    await tx.electionSimulationSession.deleteMany({ where: { electionId } });
  });

  return true;
}

export async function restoreElectionSimulationBaseline(electionId: string) {
  const election = await prisma.election.findUnique({
    where: { id: electionId },
    select: { id: true, title: true, status: true }
  });
  if (!election) return { error: "NOT_FOUND" as const };
  if (election.status !== "OPEN") return { error: "NOT_OPEN" as const };

  const restoredDemo = await restoreDemoElectionVotes(electionId, election.title);
  if (restoredDemo) return { restored: "DEMO" as const };

  const session = await prisma.electionSimulationSession.findUnique({ where: { electionId } });
  if (!session) return { error: "NO_BASELINE" as const };

  const baselineParticipationIds = asIdList(session.baselineParticipationIds);
  const baselineBallotIds = asIdList(session.baselineBallotIds);

  await prisma.$transaction(async tx => {
    await tx.ballot.deleteMany({
      where: {
        electionId,
        ...(baselineBallotIds.length > 0 ? { id: { notIn: baselineBallotIds } } : {})
      }
    });
    await tx.voteParticipation.deleteMany({
      where: {
        electionId,
        ...(baselineParticipationIds.length > 0 ? { id: { notIn: baselineParticipationIds } } : {})
      }
    });
    await tx.electionSimulationSession.deleteMany({ where: { electionId } });
  });

  return { restored: "SESSION" as const };
}

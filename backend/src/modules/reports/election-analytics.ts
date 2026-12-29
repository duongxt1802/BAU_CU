import type { PrismaClient } from "../../generated/prisma/client.js";
import { classKey, classLabel, createClassBucket, sortClassRows, withClassTurnout } from "./class-turnout.js";
import { percentage, remainingCount, resolveEligibleCount } from "./report-math.js";

const TURNOUT_STATUSES = new Set(["OPEN", "CLOSED"]);

export async function buildElectionAnalytics(prisma: PrismaClient) {
  const [elections, studentCount, classes, eligibilities, participations] = await Promise.all([
    prisma.election.findMany({
      select: {
        id: true,
        title: true,
        status: true,
        electionType: true,
        startAt: true,
        endAt: true,
        eligibleVoterCountSnapshot: true,
        _count: { select: { candidates: true, eligibilities: true, participations: true, ballots: true } }
      },
      orderBy: { createdAt: "desc" }
    }),
    prisma.student.count({ where: { role: "STUDENT" } }),
    prisma.class.findMany({
      select: { id: true, code: true, name: true, _count: { select: { students: true } } },
      orderBy: { code: "asc" }
    }),
    prisma.eligibility.findMany({
      select: {
        electionId: true,
        studentId: true,
        student: { select: { classId: true, class: { select: { id: true, code: true, name: true } } } }
      }
    }),
    prisma.voteParticipation.findMany({
      select: {
        electionId: true,
        studentId: true,
        student: { select: { classId: true, class: { select: { id: true, code: true, name: true } } } }
      }
    })
  ]);

  const turnoutElectionIds = new Set(
    elections.filter(election => TURNOUT_STATUSES.has(election.status)).map(election => election.id)
  );

  const votedKeys = new Set(
    participations
      .filter(item => item.studentId)
      .map(item => `${item.electionId}:${item.studentId}`)
  );

  const electionClassMap = new Map<string, Map<string, {
    classId: string | null;
    classCode: string;
    className: string;
    eligibleCount: number;
    participationCount: number;
  }>>();

  for (const item of eligibilities) {
    if (!turnoutElectionIds.has(item.electionId)) continue;
    const bucket = electionClassMap.get(item.electionId) ?? new Map();
    const key = classKey(item.student.class);
    const current = bucket.get(key) ?? createClassBucket(item.student.class);
    current.eligibleCount += 1;
    if (votedKeys.has(`${item.electionId}:${item.studentId}`)) current.participationCount += 1;
    bucket.set(key, current);
    electionClassMap.set(item.electionId, bucket);
  }

  const electionRows = elections.map(election => {
    const turnoutReady = TURNOUT_STATUSES.has(election.status);
    const eligibleCount = resolveEligibleCount(election.eligibleVoterCountSnapshot, election._count.eligibilities);
    const participationCount = election._count.participations;
    const classTurnout = sortClassRows([...(electionClassMap.get(election.id)?.values() ?? [])].map(withClassTurnout));

    return {
      id: election.id,
      title: election.title,
      status: election.status,
      electionType: election.electionType,
      startAt: election.startAt.toISOString(),
      endAt: election.endAt.toISOString(),
      candidateCount: election._count.candidates,
      eligibleCount,
      participationCount,
      ballotCount: election._count.ballots,
      notVotedCount: turnoutReady ? remainingCount(eligibleCount, participationCount) : eligibleCount,
      turnoutPercentage: turnoutReady ? percentage(participationCount, eligibleCount) : null,
      turnoutReady,
      classTurnout
    };
  });

  const turnoutElections = electionRows.filter(item => item.turnoutReady);
  const activeEligibleSlots = turnoutElections.reduce((sum, item) => sum + item.eligibleCount, 0);
  const activeParticipationSlots = turnoutElections.reduce((sum, item) => sum + item.participationCount, 0);

  const participatedStudentIds = new Set(
    participations
      .filter(item => item.studentId && turnoutElectionIds.has(item.electionId))
      .map(item => item.studentId as string)
  );

  const classOverviewMap = new Map<string, {
    classId: string | null;
    classCode: string;
    className: string;
    studentCount: number;
    eligibleSlots: number;
    participationSlots: number;
  }>();

  for (const item of classes) {
    classOverviewMap.set(item.id, {
      classId: item.id,
      classCode: item.code,
      className: item.name,
      studentCount: item._count.students,
      eligibleSlots: 0,
      participationSlots: 0
    });
  }
  classOverviewMap.set("UNASSIGNED", {
    classId: null,
    classCode: "CHUA_PHAN_LOP",
    className: "Chưa phân lớp",
    studentCount: 0,
    eligibleSlots: 0,
    participationSlots: 0
  });

  for (const row of turnoutElections) {
    for (const classRow of row.classTurnout) {
      const key = classRow.classId || "UNASSIGNED";
      const current = classOverviewMap.get(key) ?? {
        ...classLabel(classRow.classId ? { id: classRow.classId, code: classRow.classCode, name: classRow.className } : null),
        studentCount: 0,
        eligibleSlots: 0,
        participationSlots: 0
      };
      current.eligibleSlots += classRow.eligibleCount;
      current.participationSlots += classRow.participationCount;
      classOverviewMap.set(key, current);
    }
  }

  const unassignedStudents = await prisma.student.count({ where: { role: "STUDENT", classId: null } });
  const unassigned = classOverviewMap.get("UNASSIGNED");
  if (unassigned) unassigned.studentCount = unassignedStudents;

  const statusCounts = { DRAFT: 0, SCHEDULED: 0, OPEN: 0, CLOSED: 0 };
  const typeCounts = { CLASS: 0, YOUTH_UNION: 0, STUDENT_ASSOCIATION: 0, UNIVERSITY: 0, CLUB: 0, OTHER: 0 };
  for (const election of elections) {
    statusCounts[election.status] += 1;
    typeCounts[election.electionType] += 1;
  }

  return {
    overview: {
      electionCount: elections.length,
      studentCount,
      candidateCount: elections.reduce((sum, item) => sum + item._count.candidates, 0),
      classCount: classes.length,
      statusCounts,
      typeCounts,
      turnoutElectionCount: turnoutElections.length,
      activeEligibleSlots,
      activeParticipationSlots,
      activeNotVotedSlots: remainingCount(activeEligibleSlots, activeParticipationSlots),
      activeTurnoutPercentage: percentage(activeParticipationSlots, activeEligibleSlots),
      studentsParticipatedAtLeastOnce: participatedStudentIds.size,
      studentCoveragePercentage: percentage(participatedStudentIds.size, studentCount)
    },
    elections: electionRows,
    classes: sortClassRows([...classOverviewMap.values()]
      .filter(item => item.studentCount > 0 || item.eligibleSlots > 0)
      .map(item => ({
        ...item,
        notVotedSlots: remainingCount(item.eligibleSlots, item.participationSlots),
        turnoutPercentage: percentage(item.participationSlots, item.eligibleSlots)
      })))
  };
}

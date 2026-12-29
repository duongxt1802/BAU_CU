import { Router } from "express";
import { createHash } from "node:crypto";
import { z } from "zod";
import { prisma } from "../config/database.js";
import { env, isAuditChainReaderConfigured, isAuditPublisherConfigured, isAuditVerificationConfigured } from "../config/env.js";
import { authenticate, requireAdmin } from "../middleware/auth.middleware.js";
import { evaluateElectionRules, lockElectionRules } from "../modules/rules/rule-engine.js";
import { canonicalJson, createAuditCommitment, createAuditSalt, createElectionReference, decryptVerificationPayload, encryptVerificationPayload, verifyAuditCommitment } from "../modules/audit/audit-commitment.js";
import { publishElectionCommitment, readOnChainElectionCommitment, reconcileElectionAuditTransaction } from "../modules/audit/audit-publisher.js";
import { buildElectionAnalytics } from "../modules/reports/election-analytics.js";
import { buildLiveElectionMonitor } from "../modules/reports/live-election-monitor.js";
import { loadElectionTally } from "../modules/reports/election-tally.js";
import { castBallot } from "../modules/votes/cast-ballot.js";
import {
  buildLiveSimulationSnapshot,
  isVoteSimulationEnabled,
  resetElectionSimulation,
  startElectionSimulation,
  stopElectionSimulation
} from "../modules/system/vote-simulation.worker.js";

const router = Router();

function getElectionId(req: import("express").Request): string | null {
  const id = req.params.id;
  return typeof id === "string" && z.string().uuid().safeParse(id).success ? id : null;
}

function isElectionReadyToOpen(counts: { candidates: number; eligibilities: number }) {
  return counts.candidates > 0 && counts.eligibilities > 0;
}

const candidateWriteSchema = z.object({
  candidateCode: z.string().trim().min(1).max(30),
  fullName: z.string().trim().min(2).max(120),
  manifesto: z.string().trim().max(2000).optional()
});

async function refreshScheduledElectionRules(electionId: string) {
  return prisma.$transaction(async tx => {
    const election = await tx.election.findUnique({
      where: { id: electionId },
      select: {
        id: true, status: true, startAt: true, endAt: true,
        _count: { select: { candidates: true, eligibilities: true } }
      }
    });
    if (!election || election.status !== "SCHEDULED") return null;
    return evaluateElectionRules(tx, electionId, "BEFORE_ELECTION_OPEN", {
      election: {
        candidateCount: election._count.candidates,
        eligibleVoterCount: election._count.eligibilities,
        durationHours: (election.endAt.getTime() - election.startAt.getTime()) / 3_600_000
      }
    });
  }, { isolationLevel: "Serializable" });
}

const electionSchema = z.object({
  title: z.string().trim().min(3).max(200),
  description: z.string().trim().max(5000).optional(),
  electionType: z.enum(["CLASS", "YOUTH_UNION", "STUDENT_ASSOCIATION", "UNIVERSITY", "CLUB", "OTHER"]).optional(),
  startAt: z.string().datetime({ offset: true }),
  endAt: z.string().datetime({ offset: true }),
  candidates: z.array(z.object({
    candidateCode: z.string().trim().min(1).max(30),
    fullName: z.string().trim().min(2).max(120),
    manifesto: z.string().trim().max(2000).optional()
  })).max(500).optional(),
  eligibleStudentIds: z.array(z.string().uuid()).max(10000).optional()
});

router.get("/", authenticate, async (req, res) => {
  if (req.user!.role === "STUDENT") {
    const elections = await prisma.election.findMany({
      where: { eligibilities: { some: { studentId: req.user!.id } } },
      include: {
        candidates: { select: { id: true, candidateCode: true, fullName: true, manifesto: true } },
        eligibilities: { where: { studentId: req.user!.id }, select: { id: true } },
        participations: { where: { studentId: req.user!.id }, select: { id: true } }
      },
      orderBy: { createdAt: "desc" }
    });

    return res.json({
      data: elections.map(({ eligibilities, participations, ...election }) => ({
        ...election,
        voteStatus: { eligible: eligibilities.length > 0, hasVoted: participations.length > 0 }
      }))
    });
  }

  const elections = await prisma.election.findMany({
    include: {
      candidates: true,
      _count: { select: { eligibilities: true, ballots: true, participations: true } }
    },
    orderBy: { createdAt: "desc" }
  });

  return res.json({ data: elections });
});

router.get("/analytics", authenticate, requireAdmin, async (_req, res) => {
  const data = await buildElectionAnalytics(prisma);
  return res.json({ data });
});

router.get("/live-simulation", authenticate, requireAdmin, async (_req, res) => {
  const data = await buildLiveSimulationSnapshot();
  return res.json({ data });
});

router.get("/:id/live-monitor", authenticate, requireAdmin, async (req, res) => {
  const electionId = getElectionId(req);
  if (!electionId) return res.status(400).json({ message: "Mã cuộc bầu cử không hợp lệ." });

  const data = await buildLiveElectionMonitor(prisma, electionId);
  if (!data) return res.status(404).json({ message: "Không tìm thấy cuộc bầu cử." });
  return res.json({ data });
});

router.get("/my/participations", authenticate, async (req, res) => {
  if (req.user!.role !== "STUDENT") {
    return res.status(403).json({ message: "Chỉ sinh viên mới được xem lịch sử tham gia của mình." });
  }

  const participations = await prisma.voteParticipation.findMany({
    where: { studentId: req.user!.id },
    select: {
      id: true,
      createdAt: true,
      election: {
        select: {
          id: true,
          title: true,
          startAt: true,
          endAt: true,
          status: true
        }
      }
    },
    orderBy: { createdAt: "desc" }
  });

  // Chi tra thong tin xac nhan tham gia; khong truy van hoac tiet lo Ballot/Candidate.
  return res.json({
    data: participations.map(({ id, createdAt, election }) => ({
      receiptId: id,
      createdAt,
      election
    }))
  });
});

router.get("/:id", authenticate, async (req, res) => {
  const electionId = getElectionId(req);
  if (!electionId) return res.status(400).json({ message: "Mã cuộc bầu cử không hợp lệ." });

  const election = await prisma.election.findUnique({
    where: { id: electionId },
    include: { candidates: true }
  });

  if (!election) return res.status(404).json({ message: "Không tìm thấy cuộc bầu cử." });
  if (req.user!.role === "STUDENT") {
    const eligibility = await prisma.eligibility.findUnique({
      where: { electionId_studentId: { electionId, studentId: req.user!.id } },
      select: { id: true }
    });
    if (!eligibility) return res.status(403).json({ message: "Bạn không có quyền xem cuộc bầu cử này." });
  }
  res.json({ data: election });
});

router.post("/", authenticate, requireAdmin, async (req, res) => {
  const parsed = electionSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: "Dữ liệu cuộc bầu cử không hợp lệ.", errors: parsed.error.flatten() });
  }

  const startAt = new Date(parsed.data.startAt);
  const endAt = new Date(parsed.data.endAt);

  if (endAt <= startAt) {
    return res.status(400).json({ message: "Thời gian kết thúc phải sau thời gian bắt đầu." });
  }

  const { candidates = [], eligibleStudentIds = [], ...electionData } = parsed.data;
  const candidateCodes = candidates.map(item => item.candidateCode.trim().toLocaleLowerCase("en-US"));
  if (new Set(candidateCodes).size !== candidateCodes.length) {
    return res.status(409).json({ message: "Mã ứng viên bị trùng trong danh sách." });
  }
  if (new Set(eligibleStudentIds).size !== eligibleStudentIds.length) {
    return res.status(409).json({ message: "Danh sách sinh viên được phép bỏ phiếu có mã định danh bị trùng." });
  }

  const created = await prisma.$transaction(async (tx) => {
    if (eligibleStudentIds.length) {
      const validStudents = await tx.student.count({
        where: { id: { in: eligibleStudentIds }, role: "STUDENT" }
      });
      if (validStudents !== eligibleStudentIds.length) {
        throw new Error("ELIGIBLE_STUDENT_INVALID");
      }
    }
    const election = await tx.election.create({
      data: {
        title: electionData.title,
        description: electionData.description,
        electionType: electionData.electionType ?? "OTHER",
        startAt,
        endAt,
        createdById: req.user!.id
      }
    });
    if (candidates.length) {
      await tx.candidate.createMany({
        data: candidates.map(item => ({ ...item, electionId: election.id }))
      });
    }
    if (eligibleStudentIds.length) {
      await tx.eligibility.createMany({
        data: eligibleStudentIds.map(studentId => ({ electionId: election.id, studentId }))
      });
    }
    return tx.election.findUnique({
      where: { id: election.id },
      include: { candidates: true, _count: { select: { eligibilities: true } } }
    });
  }).catch((error: unknown) => {
    if (error instanceof Error && error.message === "ELIGIBLE_STUDENT_INVALID") {
      return null;
    }
    throw error;
  });

  if (!created) {
    return res.status(400).json({ message: "Danh sách có sinh viên không tồn tại hoặc không phải tài khoản sinh viên." });
  }
  res.status(201).json({ message: "Tạo cuộc bầu cử, ứng viên và danh sách cử tri thành công.", data: created });
});

router.post("/bulk", authenticate, requireAdmin, async (req, res) => {
  const bulkElectionSchema = z.object({
    title: z.string().trim().min(3).max(200),
    description: z.string().trim().max(5000).optional(),
    electionType: z.enum(["CLASS", "YOUTH_UNION", "STUDENT_ASSOCIATION", "UNIVERSITY", "CLUB", "OTHER"]).optional().default("OTHER"),
    startAt: z.string().datetime({ offset: true }),
    endAt: z.string().datetime({ offset: true })
  });
  const rows = z.array(z.unknown()).max(200).safeParse(req.body?.rows);
  if (!rows.success || rows.data.length === 0) return res.status(400).json({ message: "Tệp CSV phải có từ 1 đến 200 dòng dữ liệu." });
  const errors: Array<{ row: number; message: string }> = [];
  const created: Array<{ id: string; title: string }> = [];
  for (let index = 0; index < rows.data.length; index++) {
    const parsed = bulkElectionSchema.safeParse(rows.data[index]);
    if (!parsed.success) { errors.push({ row: index + 2, message: "Tiêu đề, thời gian bắt đầu hoặc kết thúc không hợp lệ." }); continue; }
    const startAt = new Date(parsed.data.startAt), endAt = new Date(parsed.data.endAt);
    if (!Number.isFinite(startAt.getTime()) || !Number.isFinite(endAt.getTime()) || endAt <= startAt) { errors.push({ row: index + 2, message: "Thời gian phải đúng định dạng ngày giờ quốc tế có múi giờ và kết thúc sau thời gian bắt đầu." }); continue; }
    try {
      const election = await prisma.election.create({ data: { title: parsed.data.title.trim(), description: parsed.data.description?.trim() || null, electionType: parsed.data.electionType, startAt, endAt, createdById: req.user!.id }, select: { id: true, title: true } });
      created.push(election);
    } catch { errors.push({ row: index + 2, message: "Không thể tạo cuộc bầu cử từ dòng này." }); }
  }
  return res.json({ message: "Đã xử lý tệp CSV.", summary: { total: rows.data.length, imported: created.length, failed: errors.length }, data: created, errors });
});

router.post("/:id/candidates/bulk", authenticate, requireAdmin, async (req, res) => {
  const electionId = getElectionId(req);
  if (!electionId) return res.status(400).json({ message: "Mã cuộc bầu cử không hợp lệ." });
  const rows = z.array(z.unknown()).max(300).safeParse(req.body?.rows);
  if (!rows.success || rows.data.length === 0) return res.status(400).json({ message: "Tệp CSV phải có từ 1 đến 300 dòng dữ liệu." });
  const errors: Array<{ row: number; message: string }> = [];
  const created: Array<{ candidateCode: string; fullName: string }> = [];
  const seen = new Set<string>();
  const election = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Election" WHERE "id" = ${electionId}::uuid FOR UPDATE`;
    const current = await tx.election.findUnique({ where: { id: electionId }, select: { id: true, status: true, _count: { select: { ballots: true, participations: true } } } });
    if (!current) return "NOT_FOUND" as const;
    if (current.status === "OPEN" || current.status === "CLOSED" || current._count.ballots > 0 || current._count.participations > 0) return "LOCKED" as const;
    for (let index = 0; index < rows.data.length; index++) {
      const parsed = candidateWriteSchema.safeParse(rows.data[index]);
      if (!parsed.success) { errors.push({ row: index + 2, message: "Mã ứng viên hoặc họ tên không hợp lệ." }); continue; }
      const code = parsed.data.candidateCode;
      if (seen.has(code.toLowerCase())) { errors.push({ row: index + 2, message: "Mã ứng viên bị trùng trong tệp CSV." }); continue; }
      seen.add(code.toLowerCase());
      const duplicate = await tx.candidate.findFirst({ where: { electionId, candidateCode: { equals: code, mode: "insensitive" } }, select: { id: true } });
      if (duplicate) { errors.push({ row: index + 2, message: "Mã ứng viên đã tồn tại trong cuộc bầu cử." }); continue; }
      const candidate = await tx.candidate.create({ data: { electionId, ...parsed.data }, select: { candidateCode: true, fullName: true } });
      created.push(candidate);
    }
    return "DONE" as const;
  });
  if (election === "NOT_FOUND") return res.status(404).json({ message: "Không tìm thấy cuộc bầu cử." });
  if (election === "LOCKED") return res.status(409).json({ message: "Cuộc bầu cử đã mở/đóng hoặc đã có phiếu, không thể nhập ứng viên." });
  const scheduleRuleCheck = await refreshScheduledElectionRules(electionId);
  return res.json({ message: "Đã xử lý tệp CSV.", summary: { total: rows.data.length, imported: created.length, failed: errors.length }, data: created, errors, ...(scheduleRuleCheck ? { scheduleRuleCheck } : {}) });
});

router.patch("/:id", authenticate, requireAdmin, async (req, res) => {
  const electionId = getElectionId(req);
  if (!electionId) return res.status(400).json({ message: "Mã cuộc bầu cử không hợp lệ." });
  const schema = z.object({
    title: z.string().trim().min(3).max(200).optional(),
    description: z.string().trim().max(5000).nullable().optional(),
    electionType: z.enum(["CLASS", "YOUTH_UNION", "STUDENT_ASSOCIATION", "UNIVERSITY", "CLUB", "OTHER"]).optional(),
      startAt: z.string().datetime({ offset: true }).optional(),
    endAt: z.string().datetime({ offset: true }).optional()
  }).refine(data => Object.keys(data).length > 0, { message: "Cần cung cấp thông tin cần cập nhật." });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "Thông tin cuộc bầu cử không hợp lệ.", errors: parsed.error.flatten() });
  const result = await prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT "id" FROM "Election" WHERE "id" = ${electionId}::uuid FOR UPDATE`;
    const current = await tx.election.findUnique({ where: { id: electionId }, select: { id: true, status: true, startAt: true, endAt: true, _count: { select: { ballots: true, participations: true } } } });
    if (!current) return { error: "NOT_FOUND" as const };
    if (current.status === "OPEN" || current.status === "CLOSED" || current._count.ballots > 0 || current._count.participations > 0) return { error: "LOCKED" as const };
    const startAt = parsed.data.startAt ? new Date(parsed.data.startAt) : current.startAt;
    const endAt = parsed.data.endAt ? new Date(parsed.data.endAt) : current.endAt;
    if (!Number.isFinite(startAt.getTime()) || !Number.isFinite(endAt.getTime()) || endAt <= startAt) return { error: "INVALID_TIME" as const };
    const election = await tx.election.update({ where: { id: electionId }, data: {
      ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
      ...(parsed.data.description !== undefined ? { description: parsed.data.description || null } : {}),
      ...(parsed.data.electionType !== undefined ? { electionType: parsed.data.electionType } : {}),
      ...(parsed.data.startAt !== undefined ? { startAt } : {}),
      ...(parsed.data.endAt !== undefined ? { endAt } : {})
    }});
    return { election };
  }, { isolationLevel: "ReadCommitted" });
  if ("error" in result) {
    if (result.error === "NOT_FOUND") return res.status(404).json({ message: "Không tìm thấy cuộc bầu cử." });
    if (result.error === "INVALID_TIME") return res.status(400).json({ message: "Thời gian kết thúc phải sau thời gian bắt đầu." });
    return res.status(409).json({ message: "Không thể chỉnh sửa cuộc bầu cử đã mở/đóng hoặc đã phát sinh lượt bỏ phiếu." });
  }
  const scheduleRuleCheck = await refreshScheduledElectionRules(electionId);
  return res.json({
    message: "Cập nhật thông tin cuộc bầu cử thành công.",
    data: result.election,
    ...(scheduleRuleCheck ? { scheduleRuleCheck } : {})
  });
});

router.patch("/:id/status", authenticate, requireAdmin, async (req, res) => {
  const electionId = getElectionId(req);
  if (!electionId) return res.status(400).json({ message: "Mã cuộc bầu cử không hợp lệ." });

  const schema = z.object({
    status: z.enum(["DRAFT", "SCHEDULED", "OPEN", "CLOSED"])
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: "Trạng thái không hợp lệ." });

  const election = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Election" WHERE "id" = ${electionId}::uuid FOR UPDATE`;
    const current = await tx.election.findUnique({
      where: { id: electionId },
      select: {
        id: true,
        status: true,
        eligibleVoterCountSnapshot: true,
        startAt: true,
        endAt: true,
        _count: {
          select: {
            candidates: true,
            eligibilities: true,
            ballots: true,
            participations: true
          }
        }
      }
    });
    if (!current) return { error: "NOT_FOUND" as const };
    if (current.status === "CLOSED" && parsed.data.status !== "CLOSED") {
      return { error: "CLOSED_LOCKED" as const };
    }
    if (current.status === "OPEN" && parsed.data.status !== "OPEN" && parsed.data.status !== "CLOSED") {
      return { error: "OPEN_LOCKED" as const };
    }
    if (parsed.data.status === "CLOSED" && current.status !== "OPEN" && current.status !== "CLOSED") {
      return { error: "NOT_OPEN" as const };
    }
    if ((current._count.ballots > 0 || current._count.participations > 0) &&
        parsed.data.status !== current.status && parsed.data.status !== "CLOSED") {
      return { error: "HAS_VOTES" as const };
    }

    if (parsed.data.status === "OPEN" && current.status !== "OPEN") {
      const now = new Date();
      if (now < current.startAt || now >= current.endAt) {
        return { error: "OUTSIDE_SCHEDULE" as const };
      }
      if (!isElectionReadyToOpen({
        candidates: current._count.candidates,
        eligibilities: current._count.eligibilities
      })) {
        return { error: "NOT_READY" as const };
      }
      const ruleSetBeforeLock = await tx.electionRuleSet.findUnique({
        where: { electionId },
        select: { id: true, version: true, isLocked: true }
      });
      const wasAlreadyLocked = Boolean(ruleSetBeforeLock?.isLocked);

      await lockElectionRules(tx, electionId);
      const ruleCheck = await evaluateElectionRules(tx, electionId, "BEFORE_ELECTION_OPEN", {
        election: {
          candidateCount: current._count.candidates,
          eligibleVoterCount: current._count.eligibilities,
          durationHours: (current.endAt.getTime() - current.startAt.getTime()) / 3_600_000
        }
      });

      if (!ruleCheck.passed) {
        if (!wasAlreadyLocked) {
          const ruleSetToUnlock = ruleSetBeforeLock || await tx.electionRuleSet.findUnique({
            where: { electionId },
            select: { id: true, version: true }
          });
          if (ruleSetToUnlock) {
            await tx.ruleVersion.deleteMany({
              where: {
                ruleSetId: ruleSetToUnlock.id,
                version: ruleSetToUnlock.version
              }
            });
            await tx.electionRuleSet.update({
              where: { id: ruleSetToUnlock.id },
              data: { isLocked: false, lockedAt: null }
            });
          }
        }
        return { error: "RULES_FAILED" as const, ruleResults: ruleCheck.evaluations };
      }
    }

    // Khi admin lưu trạng thái Đã lên lịch, kiểm tra Rules ngay trong cùng giao dịch.
    // Không khóa bộ luật ở bước này; worker chỉ khóa snapshot khi thực sự mở bầu cử.
    let scheduleRuleCheck: Awaited<ReturnType<typeof evaluateElectionRules>> | null = null;
    if (parsed.data.status === "SCHEDULED") {
      scheduleRuleCheck = await evaluateElectionRules(tx, electionId, "BEFORE_ELECTION_OPEN", {
        election: {
          candidateCount: current._count.candidates,
          eligibleVoterCount: current._count.eligibilities,
          durationHours: (current.endAt.getTime() - current.startAt.getTime()) / 3_600_000
        }
      });
    }

    const updated = await tx.election.update({
      where: { id: electionId },
      data: {
        status: parsed.data.status,
        ...(parsed.data.status !== current.status
          ? { statusChangeSource: "ADMIN", statusChangedAt: new Date() }
          : {}),
        ...(parsed.data.status === "OPEN" && current.status !== "OPEN"
          ? { eligibleVoterCountSnapshot: current._count.eligibilities }
          : {})
      }
    });
    return { election: updated, scheduleRuleCheck };
  }, { isolationLevel: "Serializable" });

  if ("error" in election) {
    if (election.error === "NOT_FOUND") return res.status(404).json({ message: "Không tìm thấy cuộc bầu cử." });
    if (election.error === "CLOSED_LOCKED") return res.status(409).json({ message: "Cuộc bầu cử đã đóng, không thể mở lại." });
    if (election.error === "OPEN_LOCKED") return res.status(409).json({ message: "Cuộc bầu cử đã mở; chỉ được phép đóng, không thể quay lại trạng thái trước khi mở." });
    if (election.error === "NOT_OPEN") return res.status(409).json({ message: "Chỉ có thể đóng cuộc bầu cử sau khi đã mở." });
    if (election.error === "OUTSIDE_SCHEDULE") return res.status(409).json({ message: "Chỉ có thể mở cuộc bầu cử trong khoảng thời gian đã thiết lập." });
    if (election.error === "NOT_READY") return res.status(409).json({ message: "Cần ít nhất một ứng viên và một cử tri đủ điều kiện trước khi mở cuộc bầu cử." });
    if (election.error === "RULES_FAILED") {
      return res.status(409).json({
        message: "Không thể mở cuộc bầu cử vì có quy tắc động chưa được đáp ứng.",
        ruleResults: election.ruleResults
      });
    }
    return res.status(409).json({ message: "Cuộc bầu cử đã có phiếu, không thể thay đổi trạng thái theo cách này." });
  }

  const scheduleRuleCheck = election.scheduleRuleCheck;
  return res.json({
    message: "Cập nhật trạng thái thành công.",
    data: { election: election.election },
    ...(scheduleRuleCheck ? { scheduleRuleCheck } : {})
  });
});

router.delete("/:id", authenticate, requireAdmin, async (req, res) => {
  const electionId = getElectionId(req);
  if (!electionId) return res.status(400).json({ message: "Mã cuộc bầu cử không hợp lệ." });

  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Election" WHERE "id" = ${electionId}::uuid FOR UPDATE`;
    const election = await tx.election.findUnique({
      where: { id: electionId },
      select: { id: true, status: true, _count: { select: { ballots: true, participations: true } } }
    });
    if (!election) return "NOT_FOUND" as const;
    if (election.status === "OPEN" || election.status === "CLOSED" || election._count.ballots > 0 || election._count.participations > 0) return "LOCKED" as const;
    await tx.election.delete({ where: { id: electionId } });
    return "DELETED" as const;
  });
  if (result === "NOT_FOUND") return res.status(404).json({ message: "Không tìm thấy cuộc bầu cử." });
  if (result === "LOCKED") return res.status(409).json({
    message: "Không thể xóa cuộc bầu cử đã mở/đóng hoặc đã phát sinh lượt bỏ phiếu. Hãy giữ lại để bảo toàn lịch sử."
  });
  return res.json({ message: "Đã xóa cuộc bầu cử." });
});

router.post("/:id/candidates", authenticate, requireAdmin, async (req, res) => {
  const electionId = getElectionId(req);
  if (!electionId) return res.status(400).json({ message: "Mã cuộc bầu cử không hợp lệ." });

  const parsed = candidateWriteSchema.safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ message: "Thông tin ứng viên không hợp lệ." });
  }

  const candidate = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Election" WHERE "id" = ${electionId}::uuid FOR UPDATE`;
    const election = await tx.election.findUnique({
      where: { id: electionId },
      select: { id: true, status: true, _count: { select: { ballots: true, participations: true } } }
    });
    if (!election) return { error: "NOT_FOUND" as const };
    if (election.status === "OPEN" || election.status === "CLOSED" || election._count.ballots > 0 || election._count.participations > 0) {
      return { error: "LOCKED" as const };
    }
    const duplicate = await tx.candidate.findFirst({
      where: { electionId, candidateCode: { equals: parsed.data.candidateCode, mode: "insensitive" } },
      select: { id: true }
    });
    if (duplicate) return { error: "DUPLICATE_CODE" as const };
    const created = await tx.candidate.create({ data: { electionId, ...parsed.data } });
    return { candidate: created };
  });
  if ("error" in candidate) {
    if (candidate.error === "NOT_FOUND") return res.status(404).json({ message: "Không tìm thấy cuộc bầu cử." });
    if (candidate.error === "DUPLICATE_CODE") return res.status(409).json({ message: "Mã ứng viên đã được sử dụng trong cuộc bầu cử này." });
    return res.status(409).json({ message: "Không thể thêm ứng viên khi cuộc bầu cử đã mở/đóng hoặc đã phát sinh lượt bỏ phiếu." });
  }

  const scheduleRuleCheck = await refreshScheduledElectionRules(electionId);
  res.status(201).json({ message: "Thêm ứng viên thành công.", data: candidate, ...(scheduleRuleCheck ? { scheduleRuleCheck } : {}) });
});

router.patch("/:id/candidates/:candidateId", authenticate, requireAdmin, async (req, res) => {
  const electionId = getElectionId(req);
  const candidateId = req.params.candidateId;

  if (!electionId || typeof candidateId !== "string" || !z.string().uuid().safeParse(candidateId).success) {
    return res.status(400).json({ message: "Mã cuộc bầu cử hoặc ứng viên không hợp lệ." });
  }

  const schema = z.object({
    candidateCode: z.string().trim().min(1).max(30).optional(),
    fullName: z.string().trim().min(2).max(120).optional(),
    manifesto: z.string().trim().max(2000).nullable().optional()
  }).refine(data => Object.keys(data).length > 0, {
    message: "Cần cung cấp ít nhất một thông tin để cập nhật."
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      message: "Thông tin cập nhật ứng viên không hợp lệ.",
      errors: parsed.error.flatten()
    });
  }

  const candidate = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Election" WHERE "id" = ${electionId}::uuid FOR UPDATE`;
    const election = await tx.election.findUnique({
      where: { id: electionId },
      select: { id: true, status: true, _count: { select: { ballots: true, participations: true } } }
    });
    if (!election) return { error: "NOT_FOUND" as const };
    const existing = await tx.candidate.findFirst({ where: { id: candidateId, electionId }, select: { id: true } });
    if (!existing) return { error: "CANDIDATE_NOT_FOUND" as const };
    if (election.status === "OPEN" || election.status === "CLOSED" || election._count.ballots > 0 || election._count.participations > 0) {
      return { error: "LOCKED" as const };
    }
    if (parsed.data.candidateCode) {
      const duplicate = await tx.candidate.findFirst({
        where: { electionId, id: { not: candidateId }, candidateCode: { equals: parsed.data.candidateCode, mode: "insensitive" } },
        select: { id: true }
      });
      if (duplicate) return { error: "DUPLICATE_CODE" as const };
    }
    return { candidate: await tx.candidate.update({ where: { id: candidateId }, data: parsed.data }) };
  });
  if ("error" in candidate) {
    if (candidate.error === "NOT_FOUND") return res.status(404).json({ message: "Không tìm thấy cuộc bầu cử." });
    if (candidate.error === "CANDIDATE_NOT_FOUND") return res.status(404).json({ message: "Không tìm thấy ứng viên trong cuộc bầu cử này." });
    if (candidate.error === "DUPLICATE_CODE") return res.status(409).json({ message: "Mã ứng viên đã được sử dụng trong cuộc bầu cử này." });
    return res.status(409).json({ message: "Không thể sửa ứng viên khi cuộc bầu cử đã mở/đóng hoặc đã phát sinh lượt bỏ phiếu." });
  }
  const scheduleRuleCheck = await refreshScheduledElectionRules(electionId);
  return res.json({ message: "Cập nhật ứng viên thành công.", data: candidate.candidate, ...(scheduleRuleCheck ? { scheduleRuleCheck } : {}) });
});

router.delete("/:id/candidates/:candidateId", authenticate, requireAdmin, async (req, res) => {
  const electionId = getElectionId(req);
  const candidateId = req.params.candidateId;

  if (!electionId || typeof candidateId !== "string" || !z.string().uuid().safeParse(candidateId).success) {
    return res.status(400).json({ message: "Mã cuộc bầu cử hoặc ứng viên không hợp lệ." });
  }

  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Election" WHERE "id" = ${electionId}::uuid FOR UPDATE`;
    const election = await tx.election.findUnique({
      where: { id: electionId },
      select: { id: true, status: true, _count: { select: { ballots: true, participations: true } } }
    });
    if (!election) return "NOT_FOUND" as const;
    const existing = await tx.candidate.findFirst({ where: { id: candidateId, electionId }, select: { id: true } });
    if (!existing) return "CANDIDATE_NOT_FOUND" as const;
    if (election.status === "OPEN" || election.status === "CLOSED" || election._count.ballots > 0 || election._count.participations > 0) return "LOCKED" as const;
    await tx.candidate.delete({ where: { id: candidateId } });
    return "DELETED" as const;
  });
  if (result === "NOT_FOUND") return res.status(404).json({ message: "Không tìm thấy cuộc bầu cử." });
  if (result === "CANDIDATE_NOT_FOUND") return res.status(404).json({ message: "Không tìm thấy ứng viên trong cuộc bầu cử này." });
  if (result === "LOCKED") return res.status(409).json({ message: "Không thể xóa ứng viên khi cuộc bầu cử đã mở/đóng hoặc đã phát sinh lượt bỏ phiếu." });
  const scheduleRuleCheck = await refreshScheduledElectionRules(electionId);
  return res.json({ message: "Đã xóa ứng viên.", ...(scheduleRuleCheck ? { scheduleRuleCheck } : {}) });
});

router.get("/:id/eligibility/me", authenticate, async (req, res) => {
  const electionId = getElectionId(req);
  if (!electionId) return res.status(400).json({ message: "Mã cuộc bầu cử không hợp lệ." });

  const eligibility = await prisma.eligibility.findUnique({
    where: {
      electionId_studentId: {
        electionId: electionId,
        studentId: req.user!.id
      }
    },
    select: { id: true }
  });

  const participation = await prisma.voteParticipation.findUnique({
    where: {
      electionId_studentId: {
        electionId,
        studentId: req.user!.id
      }
    },
    select: { id: true }
  });

  res.json({
    eligible: Boolean(eligibility),
    hasVoted: Boolean(participation)
  });
});

// Sinh vien bo phieu. Danh tinh chi duoc ghi trong VoteParticipation,
// con Ballot khong chua studentId.
router.post("/:id/vote", authenticate, async (req, res) => {
  const electionId = getElectionId(req);
  if (!electionId) {
    return res.status(400).json({ message: "Mã cuộc bầu cử không hợp lệ." });
  }

  if (req.user!.role !== "STUDENT") {
    return res.status(403).json({ message: "Chỉ sinh viên mới được bỏ phiếu." });
  }

  const schema = z.object({
    candidateId: z.string().uuid().nullable().optional(),
    blank: z.boolean().optional()
  });
  const parsed = schema.safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ message: "Vui lòng chọn ứng viên hợp lệ hoặc bỏ phiếu trắng." });
  }

  const blankVote = parsed.data.blank === true || parsed.data.candidateId === null;
  if (!blankVote && !parsed.data.candidateId) {
    return res.status(400).json({ message: "Vui lòng chọn ứng viên hợp lệ hoặc bỏ phiếu trắng." });
  }

  const result = await castBallot(electionId, req.user!.id, blankVote ? null : parsed.data.candidateId!);

  if ("error" in result) {
    if (result.error === "NOT_FOUND") {
      return res.status(404).json({ message: "Không tìm thấy cuộc bầu cử." });
    }
    if (result.error === "ELECTION_CLOSED") {
      return res.status(409).json({ message: "Cuộc bầu cử chưa mở hoặc đã đóng." });
    }
    if (result.error === "NOT_ELIGIBLE") {
      return res.status(403).json({ message: "Bạn không có trong danh sách đủ điều kiện bỏ phiếu." });
    }
    if (result.error === "ALREADY_VOTED") {
      return res.status(409).json({ message: "Bạn đã bỏ phiếu trong cuộc bầu cử này." });
    }
    return res.status(400).json({ message: "Ứng viên không thuộc cuộc bầu cử này." });
  }

  return res.status(201).json({
    message: "Bỏ phiếu thành công.",
    data: { receiptId: result.participation.id, createdAt: result.participation.createdAt }
  });
});

router.post("/:id/simulation/start", authenticate, requireAdmin, async (req, res) => {
  const electionId = getElectionId(req);
  if (!electionId) return res.status(400).json({ message: "Mã cuộc bầu cử không hợp lệ." });
  if (!isVoteSimulationEnabled()) {
    return res.status(403).json({ message: "Giả lập bỏ phiếu chỉ dùng trong môi trường phát triển." });
  }

  const result = await startElectionSimulation(electionId);
  if ("error" in result) {
    if (result.error === "NOT_FOUND") return res.status(404).json({ message: "Không tìm thấy cuộc bầu cử." });
    if (result.error === "NOT_OPEN") return res.status(409).json({ message: "Chỉ giả lập được cuộc bầu cử đang mở." });
    if (result.error === "NO_CANDIDATES") return res.status(409).json({ message: "Cuộc bầu cử chưa có ứng viên để giả lập." });
    if (result.error === "ALREADY_COMPLETE") {
      return res.status(409).json({ message: "Giả lập đã xét hết cử tri còn lại. Hãy trả về dữ liệu gốc nếu muốn theo dõi lại từ đầu." });
    }
    return res.status(403).json({ message: "Giả lập bỏ phiếu chỉ dùng trong môi trường phát triển." });
  }

  return res.json({
    message: "Đã bắt đầu giả lập bỏ phiếu trực tiếp.",
    data: await buildLiveSimulationSnapshot()
  });
});

router.post("/:id/simulation/stop", authenticate, requireAdmin, async (req, res) => {
  const electionId = getElectionId(req);
  if (!electionId) return res.status(400).json({ message: "Mã cuộc bầu cử không hợp lệ." });
  if (!isVoteSimulationEnabled()) {
    return res.status(403).json({ message: "Giả lập bỏ phiếu chỉ dùng trong môi trường phát triển." });
  }

  const election = await prisma.election.findUnique({ where: { id: electionId }, select: { id: true } });
  if (!election) return res.status(404).json({ message: "Không tìm thấy cuộc bầu cử." });

  stopElectionSimulation(electionId);
  return res.json({
    message: "Đã dừng giả lập bỏ phiếu.",
    data: await buildLiveSimulationSnapshot()
  });
});

router.post("/:id/simulation/reset", authenticate, requireAdmin, async (req, res) => {
  const electionId = getElectionId(req);
  if (!electionId) return res.status(400).json({ message: "Mã cuộc bầu cử không hợp lệ." });
  if (!isVoteSimulationEnabled()) {
    return res.status(403).json({ message: "Giả lập bỏ phiếu chỉ dùng trong môi trường phát triển." });
  }

  const result = await resetElectionSimulation(electionId);
  if ("error" in result) {
    if (result.error === "NOT_FOUND") return res.status(404).json({ message: "Không tìm thấy cuộc bầu cử." });
    if (result.error === "NOT_OPEN") return res.status(409).json({ message: "Chỉ trả về dữ liệu gốc cho cuộc bầu cử đang mở." });
    if (result.error === "NO_BASELINE") return res.status(409).json({ message: "Chưa có dữ liệu gốc để khôi phục cho cuộc bầu cử này." });
    return res.status(409).json({ message: "Không trả về được dữ liệu gốc." });
  }

  return res.json({
    message: "Đã xóa phần giả lập và trả về dữ liệu gốc.",
    data: await buildLiveSimulationSnapshot()
  });
});


/**
 * Ket qua chi duoc tra ve cho quan tri vien va khi cuoc bau cu da CLOSED.
 * Chi tra so lieu tong hop, khong tiet lo danh tinh nguoi bo phieu.
 */

router.post("/:id/audit-anchor", authenticate, requireAdmin, async (req, res) => {
  const electionId = getElectionId(req);
  if (!electionId) return res.status(400).json({ message: "Mã cuộc bầu cử không hợp lệ." });
  if (!isAuditPublisherConfigured()) {
    return res.status(503).json({ message: "Chưa cấu hình đầy đủ bộ ký và kết nối chuỗi khối kiểm toán. Chưa tạo giao dịch." });
  }

  const existing = await prisma.electionAuditAnchor.findFirst({ where: { electionId, chainId: BigInt(env.AUDIT_CHAIN_ID!), contractAddress: { equals: env.AUDIT_CONTRACT_ADDRESS!, mode: "insensitive" }, contractCodeHash: { equals: env.AUDIT_CONTRACT_CODE_HASH!, mode: "insensitive" } }, orderBy: { createdAt: "desc" } });
  if (existing?.status === "CONFIRMED") {
    return res.json({
      message: "Mã xác thực của cuộc bầu cử đã được ghi nhận trên chuỗi khối.",
      data: {
        status: existing.status,
        electionRef: existing.electionRef,
        commitment: existing.commitment,
        chainId: existing.chainId.toString(),
        contractAddress: existing.contractAddress,
        contractCodeHash: existing.contractCodeHash,
        transactionHash: existing.transactionHash,
        blockNumber: existing.blockNumber?.toString() ?? null,
        blockHash: existing.blockHash,
        confirmedAt: existing.confirmedAt
      }
    });
  }
  if (existing?.status === "PENDING" && existing.transactionHash) {
    return res.status(202).json({
      message: "Giao dịch đã được gửi và đang chờ xác nhận. Không gửi giao dịch trùng.",
      data: { status: existing.status, transactionHash: existing.transactionHash, electionRef: existing.electionRef }
    });
  }

  const electionRef = existing?.electionRef ?? createElectionReference();
  const resultData = await prisma.$transaction(async tx => {
    const tally = await loadElectionTally(tx, electionId);
    if (!tally) return { error: "NOT_FOUND" as const };
    if (tally.election.status !== "CLOSED") return { error: "NOT_CLOSED" as const };
    if (!tally.countsMatch) return { error: "COUNT_MISMATCH" as const };
    if (!tally.aggregateMatch) return { error: "AGGREGATE_MISMATCH" as const };

    const { eligibleCount, participationCount, ballotCount } = tally.summary;
    const ruleCheck = await evaluateElectionRules(tx, electionId, "BEFORE_RESULT_PUBLICATION", {
      election: {
        participationCount,
        eligibleVoterCount: eligibleCount,
        ballotCount,
        turnoutPercentage: eligibleCount > 0 ? (participationCount / eligibleCount) * 100 : 0
      }
    });
    if (!ruleCheck.passed) return { error: "RULES_FAILED" as const, ruleResults: ruleCheck.evaluations };

    const snapshot = {
      schema: "e-voting-result-snapshot",
      version: 1,
      electionRef,
      summary: {
        eligibleCount,
        participationCount,
        totalVotes: ballotCount,
        turnoutPercentage: tally.summary.turnoutPercentage,
        blankCount: tally.summary.blankCount,
        validVoteCount: tally.summary.validVoteCount
      },
      candidates: tally.candidates.map(candidate => ({
        candidateRef: createHash("sha256").update(candidate.candidateCode, "utf8").digest("hex"),
        votes: candidate.votes
      }))
    };
    return { snapshot };
  }, { isolationLevel: "Serializable" });

  if ("error" in resultData) {
    if (resultData.error === "NOT_FOUND") return res.status(404).json({ message: "Không tìm thấy cuộc bầu cử." });
    if (resultData.error === "NOT_CLOSED") return res.status(403).json({ message: "Chỉ được neo kết quả sau khi cuộc bầu cử đã đóng." });
    if (resultData.error === "COUNT_MISMATCH") return res.status(409).json({ message: "Số lượt tham gia và số lá phiếu không khớp. Đã khóa thao tác neo kết quả." });
    if (resultData.error === "AGGREGATE_MISMATCH") return res.status(409).json({ message: "Tổng phiếu theo ứng viên không khớp tổng số lá phiếu. Đã khóa thao tác neo kết quả." });
    if (resultData.error === "RULES_FAILED") return res.status(403).json({ message: "Kết quả chưa đáp ứng bộ quy tắc.", ruleResults: resultData.ruleResults });
  }

  let anchor = existing;
  if (!anchor) {
    const salt = createAuditSalt();
    const commitment = createAuditCommitment(resultData.snapshot, salt);
    const encryptedVerificationData = encryptVerificationPayload({ snapshot: resultData.snapshot, salt }, env.AUDIT_ENCRYPTION_KEY!);
    try {
      anchor = await prisma.electionAuditAnchor.create({
        data: {
          electionId,
          electionRef,
          commitment,
          snapshotVersion: 1,
          chainId: BigInt(env.AUDIT_CHAIN_ID!),
          contractAddress: env.AUDIT_CONTRACT_ADDRESS!,
          contractCodeHash: env.AUDIT_CONTRACT_CODE_HASH!,
          encryptedVerificationData,
          status: "PENDING"
        }
      });
    } catch (error) {
      if (!(typeof error === "object" && error !== null && "code" in error && error.code === "P2002")) throw error;
      anchor = await prisma.electionAuditAnchor.findFirst({ where: { electionId, chainId: BigInt(env.AUDIT_CHAIN_ID!), contractAddress: { equals: env.AUDIT_CONTRACT_ADDRESS!, mode: "insensitive" }, contractCodeHash: { equals: env.AUDIT_CONTRACT_CODE_HASH!, mode: "insensitive" } }, orderBy: { createdAt: "desc" } });
      if (!anchor) throw error;
    }
  }

  if (!anchor) return res.status(500).json({ message: "Không thể khởi tạo bản ghi kiểm toán." });
  if (anchor.status !== "CONFIRMED") {
    if (
      anchor.snapshotVersion !== 1 ||
      anchor.chainId !== BigInt(env.AUDIT_CHAIN_ID!) ||
      anchor.contractAddress.toLowerCase() !== env.AUDIT_CONTRACT_ADDRESS!.toLowerCase() ||
      anchor.contractCodeHash.toLowerCase() !== env.AUDIT_CONTRACT_CODE_HASH!.toLowerCase()
    ) {
      return res.status(409).json({ message: "Cấu hình mạng hoặc hợp đồng thông minh khác với bản ghi kiểm toán đã tạo. Không tự động chuyển bản ghi sang hợp đồng khác." });
    }
    const previousPayload = decryptVerificationPayload(anchor.encryptedVerificationData, env.AUDIT_ENCRYPTION_KEY!);
    if (canonicalJson(previousPayload.snapshot) !== canonicalJson(resultData.snapshot)) {
      return res.status(409).json({ message: "Kết quả hiện tại khác bản chụp đã tạo mã xác thực trước đó. Không tự động tái sử dụng mã xác thực cũ." });
    }
  }
  if (anchor.status === "PENDING" && anchor.transactionHash) {
    return res.status(202).json({ message: "Giao dịch đã được gửi và đang chờ xác nhận.", data: { status: anchor.status, transactionHash: anchor.transactionHash } });
  }

  try {
    const published = await publishElectionCommitment({
      rpcUrl: env.AUDIT_RPC_URL!,
      chainId: env.AUDIT_CHAIN_ID!,
      contractAddress: env.AUDIT_CONTRACT_ADDRESS!,
      contractCodeHash: env.AUDIT_CONTRACT_CODE_HASH!,
      privateKey: env.AUDIT_PUBLISHER_PRIVATE_KEY!,
      confirmations: env.AUDIT_CONFIRMATIONS
    }, anchor.electionRef, anchor.commitment, async transactionHash => {
      await prisma.electionAuditAnchor.update({
        where: { id: anchor!.id },
        data: { status: "PENDING", transactionHash, errorMessage: null }
      });
    });

    const confirmed = await prisma.electionAuditAnchor.update({
      where: { id: anchor.id },
      data: {
        status: "CONFIRMED",
        transactionHash: published.transactionHash ?? anchor.transactionHash,
        blockNumber: published.blockNumber === null ? anchor.blockNumber : BigInt(published.blockNumber),
        blockHash: published.blockHash ?? anchor.blockHash,
        errorMessage: null,
        confirmedAt: new Date()
      }
    });
    return res.json({
      message: published.alreadyAnchored
        ? "Mã xác thực đã tồn tại trên chuỗi khối; trạng thái kiểm toán đã được đồng bộ."
        : "Đã neo mã xác thực kết quả lên chuỗi khối và nhận đủ xác nhận.",
      data: {
        status: confirmed.status,
        electionRef: confirmed.electionRef,
        commitment: confirmed.commitment,
        chainId: confirmed.chainId.toString(),
        contractAddress: confirmed.contractAddress,
        contractCodeHash: confirmed.contractCodeHash,
        transactionHash: confirmed.transactionHash,
        blockNumber: confirmed.blockNumber?.toString() ?? null,
        blockHash: confirmed.blockHash,
        confirmedAt: confirmed.confirmedAt
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Không thể gửi giao dịch kiểm toán.";
    const hasSubmittedTransaction = Boolean(anchor.transactionHash);
    const terminalFailure = [
      "AUDIT_TRANSACTION_FAILED",
      "AUDIT_COMMITMENT_CONFLICT",
      "AUDIT_CHAIN_MISMATCH",
      "AUDIT_CONTRACT_NOT_DEPLOYED",
      "AUDIT_PUBLISHER_NOT_OWNER"
    ].some(code => message.includes(code));
    const keepPending = hasSubmittedTransaction && !terminalFailure;
    const updated = await prisma.electionAuditAnchor.update({
      where: { id: anchor.id },
      data: {
        status: keepPending ? "PENDING" : "FAILED",
        errorMessage: message.slice(0, 1000)
      }
    });
    return res.status(keepPending ? 202 : 502).json({
      message: keepPending
        ? "Giao dịch đã được gửi nhưng chưa xác nhận được. Bản ghi giữ trạng thái đang chờ để đối soát; không gửi giao dịch trùng."
        : "Không thể neo mã xác thực lên chuỗi khối.",
      data: { status: updated.status, transactionHash: updated.transactionHash, electionRef: updated.electionRef }
    });
  }
});

router.get("/:id/audit-anchors", authenticate, requireAdmin, async (req, res) => {
  const electionId = getElectionId(req);
  if (!electionId) return res.status(400).json({ message: "Mã cuộc bầu cử không hợp lệ." });
  const anchors = await prisma.electionAuditAnchor.findMany({
    where: { electionId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: {
      id: true, status: true, electionRef: true, commitment: true,
      chainId: true, contractAddress: true, contractCodeHash: true,
      transactionHash: true, blockNumber: true, blockHash: true,
      confirmedAt: true, createdAt: true, errorMessage: true
    }
  });
  return res.json({
    data: anchors.map(anchor => ({
      ...anchor,
      chainId: anchor.chainId.toString(),
      blockNumber: anchor.blockNumber?.toString() ?? null,
      lastAttemptFailed: anchor.status === "FAILED"
    })),
    activeConfiguration: {
      chainId: env.AUDIT_CHAIN_ID?.toString() ?? null,
      contractAddress: env.AUDIT_CONTRACT_ADDRESS ?? null,
      contractCodeHash: env.AUDIT_CONTRACT_CODE_HASH ?? null
    }
  });
});

router.get("/:id/audit-anchor", authenticate, requireAdmin, async (req, res) => {
  const electionId = getElectionId(req);
  if (!electionId) return res.status(400).json({ message: "Mã cuộc bầu cử không hợp lệ." });
  if (!isAuditChainReaderConfigured()) {
    return res.status(503).json({ message: "Chưa cấu hình đầy đủ kết nối chuỗi khối kiểm toán." });
  }
  const anchor = await prisma.electionAuditAnchor.findFirst({ where: { electionId, chainId: BigInt(env.AUDIT_CHAIN_ID!), contractAddress: { equals: env.AUDIT_CONTRACT_ADDRESS!, mode: "insensitive" }, contractCodeHash: { equals: env.AUDIT_CONTRACT_CODE_HASH!, mode: "insensitive" } }, orderBy: { createdAt: "desc" } });
  if (!anchor) return res.status(404).json({ message: "Cuộc bầu cử chưa có bản ghi kiểm toán chuỗi khối." });
  return res.json({
    data: {
      status: anchor.status,
      electionRef: anchor.electionRef,
      commitment: anchor.commitment,
      chainId: anchor.chainId.toString(),
      contractAddress: anchor.contractAddress,
      contractCodeHash: anchor.contractCodeHash,
      transactionHash: anchor.transactionHash,
      blockNumber: anchor.blockNumber?.toString() ?? null,
      blockHash: anchor.blockHash,
      lastAttemptFailed: anchor.status === "FAILED",
      confirmedAt: anchor.confirmedAt
    }
  });
});


router.get("/:id/audit-anchor/verify", authenticate, requireAdmin, async (req, res) => {
  const electionId = getElectionId(req);
  if (!electionId) return res.status(400).json({ message: "Mã cuộc bầu cử không hợp lệ." });
  if (!isAuditVerificationConfigured()) {
    return res.status(503).json({ message: "Chưa cấu hình đầy đủ quyền đọc chuỗi khối và khóa giải mã dữ liệu kiểm toán." });
  }

  const anchor = await prisma.electionAuditAnchor.findFirst({ where: { electionId, chainId: BigInt(env.AUDIT_CHAIN_ID!), contractAddress: { equals: env.AUDIT_CONTRACT_ADDRESS!, mode: "insensitive" }, contractCodeHash: { equals: env.AUDIT_CONTRACT_CODE_HASH!, mode: "insensitive" } }, orderBy: { createdAt: "desc" } });
  if (!anchor) return res.status(404).json({ message: "Cuộc bầu cử chưa có bản ghi kiểm toán chuỗi khối." });
  if (
    anchor.chainId !== BigInt(env.AUDIT_CHAIN_ID!) ||
    anchor.contractAddress.toLowerCase() !== env.AUDIT_CONTRACT_ADDRESS!.toLowerCase() ||
    anchor.contractCodeHash.toLowerCase() !== env.AUDIT_CONTRACT_CODE_HASH!.toLowerCase()
  ) {
    return res.status(409).json({ message: "Cấu hình mạng hoặc hợp đồng thông minh khác với bản ghi kiểm toán; từ chối xác minh trên mạng khác." });
  }

  let payload: ReturnType<typeof decryptVerificationPayload>;
  try {
    payload = decryptVerificationPayload(anchor.encryptedVerificationData, env.AUDIT_ENCRYPTION_KEY!);
  } catch {
    return res.status(409).json({
      data: { offChainValid: false, onChainMatches: false, verified: false, status: anchor.status },
      message: "Không thể giải mã dữ liệu kiểm toán hoặc dữ liệu xác minh đã bị thay đổi."
    });
  }
  const snapshotReferenceMatches = payload.snapshot.electionRef === anchor.electionRef;
  const snapshotVersionMatches = payload.snapshot.version === anchor.snapshotVersion;
  const offChainValid = snapshotReferenceMatches && snapshotVersionMatches && verifyAuditCommitment(payload, anchor.commitment);
  const onChain = await readOnChainElectionCommitment({
    rpcUrl: env.AUDIT_RPC_URL!,
    chainId: env.AUDIT_CHAIN_ID!,
    contractAddress: anchor.contractAddress,
    contractCodeHash: anchor.contractCodeHash,
    confirmations: env.AUDIT_CONFIRMATIONS
  }, anchor.electionRef);
  const onChainMatches = onChain.exists && onChain.onChainCommitment.toLowerCase() === anchor.commitment.toLowerCase();

  return res.json({
    data: {
      offChainValid,
      onChainMatches,
      verified: anchor.status === "CONFIRMED" && offChainValid && onChainMatches,
      status: anchor.status,
      electionRef: anchor.electionRef,
      commitment: anchor.commitment,
      onChainCommitment: onChain.onChainCommitment,
      transactionHash: anchor.transactionHash,
      blockNumber: anchor.blockNumber?.toString() ?? null,
      blockHash: anchor.blockHash
    }
  });
});

router.post("/:id/audit-anchor/reconcile", authenticate, requireAdmin, async (req, res) => {
  const electionId = getElectionId(req);
  if (!electionId) return res.status(400).json({ message: "Mã cuộc bầu cử không hợp lệ." });
  if (!isAuditVerificationConfigured()) {
    return res.status(503).json({ message: "Chưa cấu hình đầy đủ quyền đọc chuỗi khối để đối soát giao dịch." });
  }

  const anchor = await prisma.electionAuditAnchor.findFirst({ where: { electionId, chainId: BigInt(env.AUDIT_CHAIN_ID!), contractAddress: { equals: env.AUDIT_CONTRACT_ADDRESS!, mode: "insensitive" }, contractCodeHash: { equals: env.AUDIT_CONTRACT_CODE_HASH!, mode: "insensitive" } }, orderBy: { createdAt: "desc" } });
  if (!anchor) return res.status(404).json({ message: "Không tìm thấy bản ghi kiểm toán." });
  if (!anchor.transactionHash) {
    return res.status(409).json({ message: "Bản ghi chưa có mã giao dịch để đối soát. Hãy xử lý lần gửi trước trước khi thử lại." });
  }
  if (
    anchor.chainId !== BigInt(env.AUDIT_CHAIN_ID!) ||
    anchor.contractAddress.toLowerCase() !== env.AUDIT_CONTRACT_ADDRESS!.toLowerCase() ||
    anchor.contractCodeHash.toLowerCase() !== env.AUDIT_CONTRACT_CODE_HASH!.toLowerCase()
  ) {
    return res.status(409).json({ message: "Cấu hình mạng hoặc hợp đồng thông minh khác với bản ghi đã tạo; từ chối đối soát trên mạng khác." });
  }

  const result = await reconcileElectionAuditTransaction({
    rpcUrl: env.AUDIT_RPC_URL!,
    chainId: env.AUDIT_CHAIN_ID!,
    contractAddress: anchor.contractAddress,
    contractCodeHash: anchor.contractCodeHash,
    confirmations: env.AUDIT_CONFIRMATIONS
  }, anchor.electionRef, anchor.commitment, anchor.transactionHash);

  const updated = await prisma.electionAuditAnchor.update({
    where: { id: anchor.id },
    data: {
      status: result.status,
      blockNumber: result.blockNumber === null ? null : BigInt(result.blockNumber),
      blockHash: result.blockHash,
      errorMessage: result.reason ?? null,
      confirmedAt: result.status === "CONFIRMED" ? (anchor.confirmedAt ?? new Date()) : null
    }
  });
  return res.status(result.status === "PENDING" ? 202 : result.status === "FAILED" ? 409 : 200).json({
    message: result.status === "CONFIRMED"
      ? "Giao dịch đã đủ số lần xác nhận và mã xác thực khớp chuỗi khối."
      : result.status === "PENDING"
        ? "Giao dịch vẫn đang chờ được ghi nhận hoặc đủ số lần xác nhận."
        : "Đối soát phát hiện giao dịch thất bại hoặc mã xác thực không khớp.",
    data: {
      status: updated.status,
      transactionHash: updated.transactionHash,
      blockNumber: updated.blockNumber?.toString() ?? null,
      blockHash: updated.blockHash,
      confirmations: result.confirmations,
      onChainCommitment: result.onChainCommitment
    }
  });
});

router.get("/:id/results", authenticate, requireAdmin, async (req, res) => {
  const electionId = getElectionId(req);
  if (!electionId) {
    return res.status(400).json({ message: "Mã cuộc bầu cử không hợp lệ." });
  }

  const tally = await loadElectionTally(prisma, electionId);
  if (!tally) {
    return res.status(404).json({ message: "Không tìm thấy cuộc bầu cử." });
  }

  if (tally.election.status !== "CLOSED") {
    return res.status(403).json({
      message: "Kết quả chỉ được công bố khi cuộc bầu cử đã đóng."
    });
  }

  if (!tally.countsMatch) {
    return res.status(409).json({
      message: "Dữ liệu tham gia và số phiếu bầu không khớp. Kết quả tạm thời bị khóa để kiểm tra tính toàn vẹn."
    });
  }

  const ruleCheck = await evaluateElectionRules(prisma, electionId, "BEFORE_RESULT_PUBLICATION", {
    election: {
      participationCount: tally.summary.participationCount,
      eligibleVoterCount: tally.summary.eligibleCount,
      ballotCount: tally.summary.ballotCount,
      turnoutPercentage: tally.summary.eligibleCount > 0
        ? (tally.summary.participationCount / tally.summary.eligibleCount) * 100
        : 0
    }
  });
  if (!ruleCheck.passed) {
    return res.status(403).json({ message: ruleCheck.message, ruleResults: ruleCheck.evaluations });
  }

  return res.json({
    data: {
      election: {
        id: tally.election.id,
        title: tally.election.title,
        status: tally.election.status,
        startAt: tally.election.startAt,
        endAt: tally.election.endAt
      },
      summary: {
        eligibleCount: tally.summary.eligibleCount,
        participationCount: tally.summary.participationCount,
        totalVotes: tally.summary.totalVotes,
        blankCount: tally.summary.blankCount,
        validVoteCount: tally.summary.validVoteCount,
        turnoutPercentage: tally.summary.turnoutPercentage
      },
      candidates: tally.candidates
    }
  });
});

router.get("/:id/eligibility", authenticate, requireAdmin, async (req, res) => {
  const electionId = getElectionId(req);
  if (!electionId || !z.string().uuid().safeParse(electionId).success) {
    return res.status(400).json({ message: "Mã cuộc bầu cử không hợp lệ." });
  }

  const election = await prisma.election.findUnique({ where: { id: electionId }, select: { id: true } });
  if (!election) return res.status(404).json({ message: "Không tìm thấy cuộc bầu cử." });

  const eligibilities = await prisma.eligibility.findMany({
    where: { electionId },
    include: { student: { select: { id: true, studentCode: true, fullName: true, email: true } } },
    orderBy: { student: { studentCode: "asc" } }
  });
  return res.json({ data: eligibilities.map((item) => item.student) });
});

router.delete("/:id/eligibility/:studentId", authenticate, requireAdmin, async (req, res) => {
  const electionId = getElectionId(req);
  const studentId = typeof req.params.studentId === "string" ? req.params.studentId : "";
  if (!electionId || !z.string().uuid().safeParse(studentId).success) {
    return res.status(400).json({ message: "Mã cuộc bầu cử hoặc sinh viên không hợp lệ." });
  }

  const result = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Election" WHERE "id" = ${electionId}::uuid FOR UPDATE`;
    const election = await tx.election.findUnique({
      where: { id: electionId },
      select: { id: true, status: true, _count: { select: { ballots: true, participations: true } } }
    });
    if (!election) return { error: "NOT_FOUND" as const };
    if (election.status === "OPEN" || election.status === "CLOSED" || election._count.ballots > 0 || election._count.participations > 0) {
      return { error: "LOCKED" as const };
    }
    const eligibility = await tx.eligibility.findUnique({
      where: { electionId_studentId: { electionId, studentId } }
    });
    if (!eligibility) return { error: "NOT_FOUND_ELIGIBILITY" as const };
    await tx.eligibility.delete({ where: { electionId_studentId: { electionId, studentId } } });
    return { success: true };
  });

  if ("error" in result) {
    if (result.error === "NOT_FOUND") return res.status(404).json({ message: "Không tìm thấy cuộc bầu cử." });
    if (result.error === "NOT_FOUND_ELIGIBILITY") return res.status(404).json({ message: "Sinh viên không nằm trong danh sách đủ điều kiện của cuộc bầu cử." });
    return res.status(409).json({ message: "Không thể thay đổi danh sách đủ điều kiện khi cuộc bầu cử đã mở/đóng hoặc đã phát sinh lượt bỏ phiếu." });
  }
  const scheduleRuleCheck = await refreshScheduledElectionRules(electionId);
  return res.json({ message: "Đã xóa sinh viên khỏi danh sách đủ điều kiện của cuộc bầu cử.", ...(scheduleRuleCheck ? { scheduleRuleCheck } : {}) });
});

router.post("/:id/eligibility", authenticate, requireAdmin, async (req, res) => {
  const electionId = getElectionId(req);
  if (!electionId) return res.status(400).json({ message: "Mã cuộc bầu cử không hợp lệ." });

  const schema = z.object({ studentCode: z.string().min(1) });
  const parsed = schema.safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ message: "Mã sinh viên không hợp lệ." });
  }

  const student = await prisma.student.findFirst({
    where: { studentCode: parsed.data.studentCode, role: "STUDENT" }
  });

  if (!student) return res.status(404).json({ message: "Không tìm thấy sinh viên hợp lệ." });

  const eligibility = await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "Election" WHERE "id" = ${electionId}::uuid FOR UPDATE`;
    const election = await tx.election.findUnique({
      where: { id: electionId },
      select: { id: true, status: true, _count: { select: { ballots: true, participations: true } } }
    });
    if (!election) return { error: "NOT_FOUND" as const };
    if (election.status === "OPEN" || election.status === "CLOSED" || election._count.ballots > 0 || election._count.participations > 0) {
      return { error: "LOCKED" as const };
    }
    const saved = await tx.eligibility.upsert({
      where: { electionId_studentId: { electionId, studentId: student.id } },
      update: {},
      create: { electionId, studentId: student.id }
    });
    return { eligibility: saved };
  });
  if ("error" in eligibility) {
    if (eligibility.error === "NOT_FOUND") return res.status(404).json({ message: "Không tìm thấy cuộc bầu cử." });
    return res.status(409).json({ message: "Không thể thay đổi danh sách đủ điều kiện khi cuộc bầu cử đã mở/đóng hoặc đã phát sinh lượt bỏ phiếu." });
  }

  const scheduleRuleCheck = await refreshScheduledElectionRules(electionId);
  res.status(201).json({
    message: "Đã thêm sinh viên vào danh sách đủ điều kiện.",
    data: eligibility.eligibility,
    ...(scheduleRuleCheck ? { scheduleRuleCheck } : {})
  });
});

export default router;

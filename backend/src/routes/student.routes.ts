import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { prisma } from "../config/database.js";
import { authenticate, requireAdmin } from "../middleware/auth.middleware.js";

const router = Router();

router.use(authenticate, requireAdmin);

const createStudentSchema = z.object({
  studentCode: z.string().trim().min(2),
  fullName: z.string().trim().min(2),
  email: z.string().trim().email().transform(value => value.toLowerCase()),
  password: z.string().min(8),
  classId: z.string().uuid().optional().nullable()
});

router.get("/", async (_req, res) => {
  const students = await prisma.student.findMany({
    select: {
      id: true,
      studentCode: true,
      fullName: true,
      email: true,
      role: true,
      classId: true,
      class: { select: { id: true, code: true, name: true } },
      createdAt: true,
      _count: { select: { participations: true } }
    },
    where: { role: "STUDENT" },
    orderBy: { createdAt: "desc" }
  });
  res.json({ data: students });
});

router.post("/", async (req, res) => {
  const parsed = createStudentSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: "Dữ liệu sinh viên không hợp lệ.", errors: parsed.error.flatten() });
  }

  const { password, classId, ...data } = parsed.data;
  if (classId) {
    const classExists = await prisma.class.findUnique({ where: { id: classId }, select: { id: true } });
    if (!classExists) return res.status(400).json({ message: "Lớp học không tồn tại." });
  }
  const duplicate = await prisma.student.findFirst({
    where: {
      OR: [
        { studentCode: { equals: data.studentCode, mode: "insensitive" } },
        { email: { equals: data.email, mode: "insensitive" } }
      ]
    },
    select: { studentCode: true, email: true }
  });
  if (duplicate) {
    const conflicts = [];
    if (duplicate.studentCode.toLowerCase() === data.studentCode.toLowerCase()) conflicts.push("studentCode");
    if (duplicate.email.toLowerCase() === data.email.toLowerCase()) conflicts.push("email");
    return res.status(409).json({
      message: "Mã sinh viên hoặc thư điện tử đã tồn tại.",
      conflicts
    });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  try {
    const student = await prisma.student.create({
      data: { ...data, passwordHash, classId: classId || null },
      select: {
        id: true,
        studentCode: true,
        fullName: true,
        email: true,
        role: true,
        class: { select: { id: true, code: true, name: true } }
      }
    });
    return res.status(201).json({ message: "Tạo sinh viên thành công.", data: student });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      return res.status(409).json({ message: "Mã sinh viên hoặc thư điện tử đã tồn tại." });
    }
    throw error;
  }
});

router.post("/bulk", async (req, res) => {
  const rows = z.array(z.unknown()).max(500).safeParse(req.body?.rows);
  if (!rows.success || rows.data.length === 0) return res.status(400).json({ message: "Tệp CSV phải có từ 1 đến 500 dòng dữ liệu." });
  const errors: Array<{ row: number; message: string }> = [];
  const created: Array<{ studentCode: string; fullName: string }> = [];
  const seenCodes = new Set<string>();
  const seenEmails = new Set<string>();
  for (let index = 0; index < rows.data.length; index++) {
    const parsed = createStudentSchema.extend({ classCode: z.string().trim().optional().default("") }).safeParse(rows.data[index]);
    if (!parsed.success) { errors.push({ row: index + 2, message: "Thiếu hoặc sai mã sinh viên, họ tên, thư điện tử hoặc mật khẩu (tối thiểu 8 ký tự)." }); continue; }
    const { classCode, ...studentData } = parsed.data;
    const item = { ...studentData, studentCode: parsed.data.studentCode.trim(), fullName: parsed.data.fullName.trim(), email: parsed.data.email.trim().toLowerCase() };
    let classId = item.classId || null;
    if (classCode) {
      const schoolClass = await prisma.class.findFirst({ where: { code: { equals: classCode, mode: "insensitive" } }, select: { id: true } });
      if (!schoolClass) { errors.push({ row: index + 2, message: `Mã lớp "${classCode}" không tồn tại.` }); continue; }
      classId = schoolClass.id;
    }
    const codeKey = item.studentCode.toLowerCase();
    if (seenCodes.has(codeKey) || seenEmails.has(item.email)) { errors.push({ row: index + 2, message: "Mã sinh viên hoặc thư điện tử bị trùng trong tệp CSV." }); continue; }
    seenCodes.add(codeKey); seenEmails.add(item.email);
    const duplicate = await prisma.student.findFirst({ where: { OR: [{ studentCode: { equals: item.studentCode, mode: "insensitive" } }, { email: { equals: item.email, mode: "insensitive" } }] }, select: { id: true } });
    if (duplicate) { errors.push({ row: index + 2, message: "Mã sinh viên hoặc thư điện tử đã tồn tại trong hệ thống." }); continue; }
    try {
      const passwordHash = await bcrypt.hash(item.password, 12);
      const student = await prisma.student.create({ data: { studentCode: item.studentCode, fullName: item.fullName, email: item.email, passwordHash, classId }, select: { studentCode: true, fullName: true } });
      created.push(student);
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "P2002") errors.push({ row: index + 2, message: "Mã sinh viên hoặc thư điện tử đã được tạo bởi một yêu cầu khác." });
      else throw error;
    }
  }
  return res.status(200).json({ message: "Đã xử lý tệp CSV.", summary: { total: rows.data.length, imported: created.length, failed: errors.length }, data: created, errors });
});

const updateStudentSchema = z.object({
  studentCode: z.string().trim().min(2),
  fullName: z.string().trim().min(2),
  email: z.string().trim().email().transform(value => value.toLowerCase()),
  classId: z.string().uuid().optional().nullable()
});

router.put("/:id", async (req, res) => {
  if (!z.string().uuid().safeParse(req.params.id).success) {
    return res.status(400).json({ message: "Mã sinh viên không hợp lệ." });
  }
  const parsed = updateStudentSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: "Thông tin cập nhật không hợp lệ.", errors: parsed.error.flatten() });
  }
  const { classId, ...data } = parsed.data;
  const existing = await prisma.student.findFirst({ where: { id: req.params.id, role: "STUDENT" }, select: { id: true } });
  if (!existing) return res.status(404).json({ message: "Không tìm thấy tài khoản sinh viên." });
  if (classId) {
    const classExists = await prisma.class.findUnique({ where: { id: classId }, select: { id: true } });
    if (!classExists) return res.status(400).json({ message: "Lớp học không tồn tại." });
  }
  const duplicate = await prisma.student.findFirst({
    where: { id: { not: req.params.id }, OR: [
      { studentCode: { equals: data.studentCode, mode: "insensitive" } },
      { email: { equals: data.email, mode: "insensitive" } }
    ] },
    select: { studentCode: true, email: true }
  });
  if (duplicate) return res.status(409).json({ message: "Mã sinh viên hoặc thư điện tử đã được sử dụng." });
  try {
    const student = await prisma.student.update({
      where: { id: req.params.id },
      data: { ...data, classId: classId || null },
      select: { id: true, studentCode: true, fullName: true, email: true, role: true, classId: true, class: { select: { id: true, code: true, name: true } } }
    });
    return res.json({ message: "Cập nhật thông tin sinh viên thành công.", data: student });
  } catch (error) {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "P2002") {
      return res.status(409).json({ message: "Mã sinh viên hoặc thư điện tử đã được sử dụng." });
    }
    throw error;
  }
});

router.delete("/:id", async (req, res) => {
  if (!z.string().uuid().safeParse(req.params.id).success) {
    return res.status(400).json({ message: "Mã sinh viên không hợp lệ." });
  }

  const result = await prisma.$transaction(async (tx) => {
    const student = await tx.student.findFirst({
      where: { id: req.params.id, role: "STUDENT" },
      select: {
        id: true,
        _count: { select: { participations: true } },
        eligibilities: { select: { electionId: true }, orderBy: { electionId: "asc" } }
      }
    });
    if (!student) return "NOT_FOUND" as const;

    // Serialize account deletion with voting and eligibility changes for every related election.
    for (const { electionId } of student.eligibilities) {
      await tx.$queryRaw`SELECT "id" FROM "Election" WHERE "id" = ${electionId}::uuid FOR UPDATE`;
    }

    // Recheck after acquiring election locks; a vote may have completed while locks were being acquired.
    const participationCount = await tx.voteParticipation.count({
      where: { studentId: student.id }
    });

    const openEligibility = await tx.eligibility.findFirst({
      where: { studentId: student.id, election: { status: "OPEN" } },
      select: { id: true }
    });
    if (openEligibility) return "OPEN_ELECTION" as const;

    // SET NULL preserves anonymous participation history when the account is deleted.
    await tx.student.delete({ where: { id: student.id } });
    return { deleted: true, participationCount };
  });
  if (result === "NOT_FOUND") return res.status(404).json({ message: "Không tìm thấy tài khoản sinh viên." });
  if (result === "OPEN_ELECTION") {
    return res.status(409).json({ message: "Không thể xóa sinh viên đang nằm trong danh sách cử tri của cuộc bầu cử đang mở." });
  }
  return res.json({
    message: result.participationCount > 0
      ? "Đã xóa tài khoản. Lịch sử tham gia bầu cử được giữ lại dưới dạng ẩn danh."
      : "Đã xóa tài khoản sinh viên.",
    participationCount: result.participationCount
  });
});

export default router;

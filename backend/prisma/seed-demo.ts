import "dotenv/config";
import bcrypt from "bcryptjs";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("Thiếu DATABASE_URL.");

const adapter = new PrismaPg({ connectionString });
const prisma = new PrismaClient({ adapter });

const DEMO_PASSWORD = "Student123";
const CLASS_DEFS = [
  { code: "D18CNPM1", name: "Công nghệ phần mềm 1" },
  { code: "D18CNPM2", name: "Công nghệ phần mềm 2" },
  { code: "D18HTTT1", name: "Hệ thống thông tin 1" },
  { code: "D18KHMT1", name: "Khoa học máy tính 1" },
  { code: "D18ATTT1", name: "An toàn thông tin 1" }
] as const;

const FAMILY_NAMES = ["Nguyễn", "Trần", "Lê", "Phạm", "Hoàng", "Huỳnh", "Phan", "Vũ", "Võ", "Đặng", "Bùi", "Đỗ", "Hồ", "Ngô", "Dương", "Lý"];
const MALE_MIDDLES = ["Văn", "Hữu", "Đức", "Minh", "Quang", "Tuấn", "Anh", "Công"];
const FEMALE_MIDDLES = ["Thị", "Ngọc", "Thu", "Mai", "Kim", "Thanh", "Hồng"];
const MALE_GIVEN = ["An", "Bình", "Cường", "Dũng", "Hùng", "Khoa", "Long", "Nam", "Phúc", "Quân", "Sơn", "Tùng", "Việt", "Hải", "Đạt", "Khôi", "Phong", "Thịnh"];
const FEMALE_GIVEN = ["Anh", "Chi", "Dung", "Hà", "Hạnh", "Hương", "Lan", "Linh", "My", "Nga", "Ngân", "Nhung", "Phương", "Quỳnh", "Thảo", "Trang", "Uyên", "Vy"];
const PINNED_NAMES = ["Nguyễn Văn A", "Trần Thị B", "Lê Văn C", "Phạm Thị D", "Hoàng Văn E"];

const DEMO_ELECTION_TITLES = [
  "Bau ban can su lop D18CNPM1",
  "Bau lop truong D18CNPM1",
  "Bầu ban cán sự lớp D18CNPM1",
  "Bầu lớp trưởng D18CNPM1",
  "Bầu lớp phó học tập D18HTTT1",
  "Bầu Bí thư Chi đoàn Khoa Công nghệ thông tin",
  "Bầu Chủ tịch Hội Sinh viên Khoa",
  "Bầu đại diện sinh viên toàn trường năm 2026",
  "Bầu chủ nhiệm Câu lạc bộ Lập trình"
];

type ElectionStatus = "DRAFT" | "SCHEDULED" | "OPEN" | "CLOSED";
type ElectionType = "CLASS" | "YOUTH_UNION" | "STUDENT_ASSOCIATION" | "UNIVERSITY" | "CLUB" | "OTHER";

function padCode(index: number) {
  return `SV${String(index).padStart(3, "0")}`;
}

function buildStudentName(index: number) {
  if (index <= PINNED_NAMES.length) return PINNED_NAMES[index - 1];
  const female = index % 2 === 0;
  const family = FAMILY_NAMES[(index - 1) % FAMILY_NAMES.length];
  const middle = female
    ? FEMALE_MIDDLES[(index - 1) % FEMALE_MIDDLES.length]
    : MALE_MIDDLES[(index - 1) % MALE_MIDDLES.length];
  const given = female
    ? FEMALE_GIVEN[(index - 1) % FEMALE_GIVEN.length]
    : MALE_GIVEN[(index - 1) % MALE_GIVEN.length];
  return `${family} ${middle} ${given}`;
}

async function upsertClass(code: string, name: string) {
  return prisma.class.upsert({
    where: { code },
    update: { name },
    create: { code, name }
  });
}

async function upsertStudent(input: {
  studentCode: string;
  fullName: string;
  email: string;
  classId: string;
  passwordHash: string;
}) {
  return prisma.student.upsert({
    where: { studentCode: input.studentCode },
    update: {
      fullName: input.fullName,
      email: input.email,
      classId: input.classId,
      passwordHash: input.passwordHash,
      role: "STUDENT"
    },
    create: {
      studentCode: input.studentCode,
      fullName: input.fullName,
      email: input.email,
      classId: input.classId,
      passwordHash: input.passwordHash,
      role: "STUDENT"
    }
  });
}

async function createElection(input: {
  title: string;
  description: string;
  electionType: ElectionType;
  status: ElectionStatus;
  createdById: string;
  startAt: Date;
  endAt: Date;
  candidates: Array<{ candidateCode: string; fullName: string; manifesto: string }>;
  eligibleStudentIds: string[];
}) {
  return prisma.election.create({
    data: {
      title: input.title,
      description: input.description,
      electionType: input.electionType,
      startAt: input.startAt,
      endAt: input.endAt,
      status: input.status,
      createdById: input.createdById,
      statusChangeSource: input.status === "OPEN" || input.status === "CLOSED" ? "ADMIN" : input.status === "SCHEDULED" ? "ADMIN" : null,
      statusChangedAt: input.status === "DRAFT" ? null : new Date(),
      eligibleVoterCountSnapshot: input.status === "OPEN" || input.status === "CLOSED" ? input.eligibleStudentIds.length : null,
      candidates: { create: input.candidates },
      eligibilities: {
        create: input.eligibleStudentIds.map(studentId => ({ studentId }))
      }
    },
    include: { candidates: { orderBy: { candidateCode: "asc" } } }
  });
}

async function recordVotes(electionId: string, candidateIds: string[], voterIds: string[]) {
  if (!voterIds.length) return;
  await prisma.voteParticipation.createMany({
    data: voterIds.map(studentId => ({ electionId, studentId }))
  });
  await prisma.ballot.createMany({
    data: voterIds.map((_, index) => ({
      electionId,
      candidateId: candidateIds[index % candidateIds.length]
    }))
  });
}

async function main() {
  const adminCode = process.env.ADMIN_STUDENT_CODE;
  if (!adminCode) throw new Error("Thiếu ADMIN_STUDENT_CODE.");
  const admin = await prisma.student.findUnique({ where: { studentCode: adminCode } });
  if (!admin) throw new Error("Chưa có tài khoản quản trị viên. Hãy chạy npm run db:seed trước.");

  const passwordHash = await bcrypt.hash(DEMO_PASSWORD, 12);
  const classes = await Promise.all(CLASS_DEFS.map(item => upsertClass(item.code, item.name)));

  const students = [];
  for (let index = 1; index <= 100; index++) {
    const classItem = classes[Math.floor((index - 1) / 20)];
    students.push(await upsertStudent({
      studentCode: padCode(index),
      fullName: buildStudentName(index),
      email: `sv${String(index).padStart(3, "0")}@example.test`,
      classId: classItem.id,
      passwordHash
    }));
  }

  const byCode = new Map(students.map(student => [student.studentCode, student]));
  const classStudents = CLASS_DEFS.map((_, classIndex) => students.slice(classIndex * 20, classIndex * 20 + 20));
  const allIds = students.map(student => student.id);
  const candidateOf = (code: string, manifesto: string) => {
    const student = byCode.get(code);
    if (!student) throw new Error(`Thiếu sinh viên ${code}.`);
    return { candidateCode: student.studentCode, fullName: student.fullName, manifesto };
  };

  await prisma.election.deleteMany({ where: { title: { in: DEMO_ELECTION_TITLES } } });

  const now = Date.now();
  const openStart = new Date(now - 30 * 60_000);
  const openEnd = new Date(now + 7 * 24 * 60 * 60_000);
  const scheduledStart = new Date(now + 2 * 24 * 60 * 60_000);
  const scheduledEnd = new Date(now + 4 * 24 * 60 * 60_000);
  const closedStart = new Date(now - 10 * 24 * 60 * 60_000);
  const closedEnd = new Date(now - 1 * 24 * 60 * 60_000);

  await createElection({
    title: "Bầu ban cán sự lớp D18CNPM1",
    description: "Cuộc bầu cử nháp để quản trị viên hoàn thiện ứng viên và danh sách cử tri.",
    electionType: "CLASS",
    status: "DRAFT",
    createdById: admin.id,
    startAt: openStart,
    endAt: openEnd,
    candidates: [
      candidateOf("SV002", "Xây dựng lớp học gắn kết và minh bạch."),
      candidateOf("SV003", "Tổ chức sinh hoạt lớp đều đặn, hỗ trợ bạn học."),
      candidateOf("SV006", "Theo dõi chuyên cần và kết nối giảng viên chủ nhiệm.")
    ],
    eligibleStudentIds: classStudents[0].map(student => student.id)
  });

  const classOpen = await createElection({
    title: "Bầu lớp trưởng D18CNPM1",
    description: "Cuộc bầu cử cấp lớp đang mở để sinh viên bỏ phiếu ngay.",
    electionType: "CLASS",
    status: "OPEN",
    createdById: admin.id,
    startAt: openStart,
    endAt: openEnd,
    candidates: [
      candidateOf("SV002", "Xây dựng lớp học gắn kết và minh bạch."),
      candidateOf("SV003", "Tổ chức sinh hoạt lớp đều đặn, hỗ trợ bạn học."),
      candidateOf("SV007", "Đại diện lớp làm việc với khoa và hỗ trợ học tập.")
    ],
    eligibleStudentIds: classStudents[0].map(student => student.id)
  });
  await recordVotes(
    classOpen.id,
    classOpen.candidates.map(candidate => candidate.id),
    classStudents[0].filter(student => student.studentCode !== "SV001").slice(0, 8).map(student => student.id)
  );

  const unionOpen = await createElection({
    title: "Bầu Bí thư Chi đoàn Khoa Công nghệ thông tin",
    description: "Cuộc bầu cử Đoàn cấp khoa, dành cho toàn bộ 100 sinh viên demo.",
    electionType: "YOUTH_UNION",
    status: "OPEN",
    createdById: admin.id,
    startAt: openStart,
    endAt: openEnd,
    candidates: [
      candidateOf("SV004", "Đẩy mạnh hoạt động tình nguyện và sinh hoạt chi đoàn."),
      candidateOf("SV021", "Xây dựng kênh góp ý minh bạch cho đoàn viên."),
      candidateOf("SV041", "Tổ chức diễn đàn kỹ năng và hướng nghiệp cho sinh viên."),
      candidateOf("SV061", "Kết nối các lớp và hỗ trợ đoàn viên năm nhất.")
    ],
    eligibleStudentIds: allIds
  });
  await recordVotes(
    unionOpen.id,
    unionOpen.candidates.map(candidate => candidate.id),
    students.filter(student => student.studentCode !== "SV001").slice(0, 36).map(student => student.id)
  );

  await createElection({
    title: "Bầu Chủ tịch Hội Sinh viên Khoa",
    description: "Cuộc bầu cử đã lên lịch, sẽ mở sau 2 ngày để kiểm tra quy trình tự động.",
    electionType: "STUDENT_ASSOCIATION",
    status: "SCHEDULED",
    createdById: admin.id,
    startAt: scheduledStart,
    endAt: scheduledEnd,
    candidates: [
      candidateOf("SV005", "Phát triển câu lạc bộ học thuật và hoạt động hội."),
      candidateOf("SV022", "Hỗ trợ sinh viên khó khăn và kết nối doanh nghiệp."),
      candidateOf("SV042", "Tổ chức ngày hội việc làm và kỹ năng mềm."),
      candidateOf("SV082", "Minh bạch tài chính và công khai kế hoạch hoạt động.")
    ],
    eligibleStudentIds: allIds
  });

  const universityClosed = await createElection({
    title: "Bầu đại diện sinh viên toàn trường năm 2026",
    description: "Cuộc bầu cử cấp trường đã kết thúc, dùng để xem báo cáo kết quả.",
    electionType: "UNIVERSITY",
    status: "CLOSED",
    createdById: admin.id,
    startAt: closedStart,
    endAt: closedEnd,
    candidates: [
      candidateOf("SV010", "Đại diện tiếng nói sinh viên trong các hội đồng nhà trường."),
      candidateOf("SV030", "Cải thiện điều kiện học tập và không gian tự học."),
      candidateOf("SV050", "Thúc đẩy chuyển đổi số trong dịch vụ sinh viên.")
    ],
    eligibleStudentIds: allIds
  });
  await recordVotes(
    universityClosed.id,
    universityClosed.candidates.map(candidate => candidate.id),
    students.slice(0, 78).map(student => student.id)
  );

  const clubOpen = await createElection({
    title: "Bầu chủ nhiệm Câu lạc bộ Lập trình",
    description: "Cuộc bầu cử câu lạc bộ đang mở, dành cho sinh viên lớp phần mềm.",
    electionType: "CLUB",
    status: "OPEN",
    createdById: admin.id,
    startAt: openStart,
    endAt: openEnd,
    candidates: [
      candidateOf("SV008", "Tổ chức workshop thuật toán hàng tuần."),
      candidateOf("SV025", "Xây dựng dự án mã nguồn mở cho thành viên mới."),
      candidateOf("SV028", "Kết nối doanh nghiệp và cuộc thi lập trình.")
    ],
    eligibleStudentIds: [...classStudents[0], ...classStudents[1]].map(student => student.id)
  });
  await recordVotes(
    clubOpen.id,
    clubOpen.candidates.map(candidate => candidate.id),
    classStudents[1].slice(0, 9).map(student => student.id)
  );

  await createElection({
    title: "Bầu lớp phó học tập D18HTTT1",
    description: "Cuộc bầu cử nháp của lớp Hệ thống thông tin, dùng để thử tạo và mở bầu cử.",
    electionType: "CLASS",
    status: "DRAFT",
    createdById: admin.id,
    startAt: openStart,
    endAt: openEnd,
    candidates: [
      candidateOf("SV043", "Hỗ trợ nhóm học tập và nhắc lịch kiểm tra."),
      candidateOf("SV047", "Tổng hợp tài liệu và chia sẻ kinh nghiệm ôn thi.")
    ],
    eligibleStudentIds: classStudents[2].map(student => student.id)
  });

  const openRule = await prisma.rule.upsert({
    where: { code: "MIN_CANDIDATES" },
    update: {
      name: "Tối thiểu 2 ứng viên",
      phase: "BEFORE_ELECTION_OPEN",
      scope: "GLOBAL",
      failureMessage: "Cần ít nhất 2 ứng viên trước khi mở cuộc bầu cử.",
      isActive: true,
      deletedAt: null
    },
    create: {
      code: "MIN_CANDIDATES",
      name: "Tối thiểu 2 ứng viên",
      phase: "BEFORE_ELECTION_OPEN",
      scope: "GLOBAL",
      failureMessage: "Cần ít nhất 2 ứng viên trước khi mở cuộc bầu cử.",
      conditions: {
        create: [{ field: "election.candidateCount", operator: "GREATER_THAN_OR_EQUAL", value: 2, conditionOrder: 0 }]
      }
    }
  });
  const openRuleConditionCount = await prisma.ruleCondition.count({ where: { ruleId: openRule.id } });
  if (openRuleConditionCount === 0) {
    await prisma.ruleCondition.create({
      data: { ruleId: openRule.id, field: "election.candidateCount", operator: "GREATER_THAN_OR_EQUAL", value: 2, conditionOrder: 0 }
    });
  }

  console.log("Đã nạp dữ liệu demo: 5 lớp, 100 sinh viên, 7 cuộc bầu cử đa dạng, 1 quy tắc mở bầu cử.");
}

main()
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

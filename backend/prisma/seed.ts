import "dotenv/config";
import bcrypt from "bcryptjs";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client.js";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error("Thiếu DATABASE_URL.");

const adapter = new PrismaPg({ connectionString });
const prisma = new PrismaClient({ adapter });

async function main() {
  const studentCode = process.env.ADMIN_STUDENT_CODE;
  const fullName = process.env.ADMIN_FULL_NAME;
  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;

  if (!studentCode || !fullName || !email || !password) {
    throw new Error("Cần cấu hình ADMIN_STUDENT_CODE, ADMIN_FULL_NAME, ADMIN_EMAIL, ADMIN_PASSWORD trong .env.");
  }

  if (password.length < 12) {
    throw new Error("Mật khẩu quản trị viên cần ít nhất 12 ký tự.");
  }

  const passwordHash = await bcrypt.hash(password, 12);

  await prisma.student.upsert({
    where: { studentCode },
    update: { fullName, email, passwordHash, role: "ADMIN" },
    create: {
      studentCode,
      fullName,
      email,
      passwordHash,
      role: "ADMIN"
    }
  });

  console.log("Đã tạo/cập nhật tài khoản quản trị viên.");
}

main()
  .catch(error => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

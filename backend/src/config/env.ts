import "dotenv/config";
import { z } from "zod";

export const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  DATABASE_URL: z.string().min(1),
  JWT_SECRET: z.string().min(32, "JWT_SECRET phải có ít nhất 32 ký tự"),
  JWT_EXPIRES_IN: z.string().default("8h"),
  AUDIT_RPC_URL: z.preprocess(value => value === "" ? undefined : value, z.string().url().optional()),
  AUDIT_CHAIN_ID: z.preprocess(value => value === "" ? undefined : value, z.coerce.number().int().positive().optional()),
  AUDIT_CONTRACT_ADDRESS: z.preprocess(value => value === "" ? undefined : value, z.string().regex(/^0x[a-fA-F0-9]{40}$/).optional()),
  AUDIT_CONTRACT_CODE_HASH: z.preprocess(value => value === "" ? undefined : value, z.string().regex(/^0x[a-fA-F0-9]{64}$/).optional()),
  AUDIT_PUBLISHER_PRIVATE_KEY: z.preprocess(value => value === "" ? undefined : value, z.string().regex(/^0x[a-fA-F0-9]{64}$/).optional()),
  AUDIT_ENCRYPTION_KEY: z.preprocess(value => value === "" ? undefined : value, z.string().regex(/^[a-fA-F0-9]{64}$/).optional()),
  LEDGER_CONTRACT_ADDRESS: z.preprocess(value => value === "" ? undefined : value, z.string().regex(/^0x[a-fA-F0-9]{40}$/).optional()),
  AUDIT_CONFIRMATIONS: z.coerce.number().int().min(1).default(2),
  AUDIT_RECONCILE_INTERVAL_MS: z.coerce.number().int().min(5000).default(60000),
  AUDIT_RECONCILE_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(20)
}).superRefine((value, context) => {
  const readerFields = [
    value.AUDIT_RPC_URL,
    value.AUDIT_CHAIN_ID,
    value.AUDIT_CONTRACT_ADDRESS,
    value.AUDIT_CONTRACT_CODE_HASH
  ];
  const configuredReaderFields = readerFields.filter(Boolean).length;
  const readerConfigured = configuredReaderFields === readerFields.length;

  if (configuredReaderFields > 0 && !readerConfigured) {
    context.addIssue({
      code: "custom",
      path: ["AUDIT_RPC_URL"],
      message: "AUDIT_RPC_URL, AUDIT_CHAIN_ID, AUDIT_CONTRACT_ADDRESS và AUDIT_CONTRACT_CODE_HASH phải được cấu hình cùng nhau."
    });
  }
  if (value.AUDIT_ENCRYPTION_KEY && !readerConfigured) {
    context.addIssue({
      code: "custom",
      path: ["AUDIT_ENCRYPTION_KEY"],
      message: "AUDIT_ENCRYPTION_KEY chỉ được cấu hình khi Audit Reader đã đủ thông tin."
    });
  }
  if (value.AUDIT_PUBLISHER_PRIVATE_KEY && (!readerConfigured || !value.AUDIT_ENCRYPTION_KEY)) {
    context.addIssue({
      code: "custom",
      path: ["AUDIT_PUBLISHER_PRIVATE_KEY"],
      message: "Publisher cần đầy đủ Audit Reader và AUDIT_ENCRYPTION_KEY."
    });
  }

  const origins = value.CORS_ORIGIN.split(",").map(origin => origin.trim()).filter(Boolean);
  if (origins.length === 0) {
    context.addIssue({ code: "custom", path: ["CORS_ORIGIN"], message: "CORS_ORIGIN phải có ít nhất một origin hợp lệ." });
  }
  for (const origin of origins) {
    try {
      const parsed = new URL(origin);
      if (!["http:", "https:"].includes(parsed.protocol) || parsed.origin !== origin || origin === "*") {
        throw new Error("Invalid origin");
      }
      if (value.NODE_ENV === "production" && parsed.protocol !== "https:") {
        context.addIssue({ code: "custom", path: ["CORS_ORIGIN"], message: "CORS_ORIGIN trong production phải sử dụng HTTPS." });
      }
    } catch {
      context.addIssue({ code: "custom", path: ["CORS_ORIGIN"], message: "Mỗi giá trị CORS_ORIGIN phải là một origin HTTP(S) hợp lệ, không có path và không dùng wildcard." });
    }
  }
});

export const env = envSchema.parse(process.env);

export function isAuditChainReaderConfigured(): boolean {
  return Boolean(
    env.AUDIT_RPC_URL &&
    env.AUDIT_CHAIN_ID &&
    env.AUDIT_CONTRACT_ADDRESS &&
    env.AUDIT_CONTRACT_CODE_HASH
  );
}

export function isAuditVerificationConfigured(): boolean {
  return isAuditChainReaderConfigured() && Boolean(env.AUDIT_ENCRYPTION_KEY);
}

export function isAuditPublisherConfigured(): boolean {
  return Boolean(
    env.AUDIT_RPC_URL &&
    env.AUDIT_CHAIN_ID &&
    env.AUDIT_CONTRACT_ADDRESS &&
    env.AUDIT_CONTRACT_CODE_HASH &&
    env.AUDIT_PUBLISHER_PRIVATE_KEY &&
    env.AUDIT_ENCRYPTION_KEY
  );
}

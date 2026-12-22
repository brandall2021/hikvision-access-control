import "dotenv/config";
import { z } from "zod";

const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  APP_SECRET: z.string().min(16),
  JWT_SECRET: z.string().min(16),
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().int().positive().default(3001),
  POLL_INTERVAL_MS: z.coerce.number().int().positive().default(60000),
  ADMIN_INITIAL_PASSWORD: z.string().min(6).optional(),
  DEVICE_KEY_VERSION: z.coerce.number().int().positive().default(1),
  EVENT_RETENTION_DAYS: z.coerce.number().int().positive().default(90),
  EVENT_DB_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  EVENT_CLASSIFICATION_MAP: z.string().optional(),
  DEVICE_EVENT_TIMEZONE_OFFSET_MINUTES: z.coerce.number().int().min(-1440).max(1440).default(0),
  TRUST_PROXY: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
});

export type Env = z.infer<typeof EnvSchema>;

export const env: Env = EnvSchema.parse(process.env);

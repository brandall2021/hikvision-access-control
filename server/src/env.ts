import "dotenv/config";
import { z } from "zod";

const EnvSchema = z.object({
  DATABASE_URL: z.string().min(1),
  APP_SECRET: z.string().min(16),
  JWT_SECRET: z.string().min(16),
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().int().positive().default(3001),
  POLL_INTERVAL_MS: z.coerce.number().int().positive().default(60000),
  ADMIN_INITIAL_PASSWORD: z.string().min(6).default("admin123"),
});

export type Env = z.infer<typeof EnvSchema>;

export const env: Env = EnvSchema.parse(process.env);

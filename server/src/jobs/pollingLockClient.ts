import { PrismaClient } from "@prisma/client";
import { env } from "../env.js";

function withConnectionLimit(url: string) {
  const [base, fragment = ""] = url.split("#", 2);
  const [head, query = ""] = base.split("?", 2);
  const params = new URLSearchParams(query);
  params.set("connection_limit", "1");
  return `${head}?${params.toString()}${fragment ? `#${fragment}` : ""}`;
}

export const pollingLockClient = new PrismaClient({
  datasourceUrl: withConnectionLimit(env.DATABASE_URL),
});

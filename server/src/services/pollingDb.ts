import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { env } from "../env.js";

// Database-side statement_timeout stops a running query; Prisma's transaction
// timeout additionally bounds the whole batch and rolls back its checkpoint.
export async function withPollingDbDeadline<T>(
  operation: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${env.EVENT_DB_TIMEOUT_MS}`);
      return operation(tx);
    },
    { maxWait: env.EVENT_DB_TIMEOUT_MS, timeout: env.EVENT_DB_TIMEOUT_MS },
  );
}

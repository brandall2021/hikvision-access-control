import { env } from "../env.js";
import { prisma } from "../db.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const BATCH_SIZE = 500;

async function cleanupModel(
  model: {
    findMany: (args: any) => Promise<Array<{ id: string }>>;
    deleteMany: (args: any) => Promise<{ count: number }>;
  },
  cutoff: Date,
) {
  let deleted = 0;
  while (true) {
    const rows = await model.findMany({
      where: { createdAt: { lt: cutoff } },
      select: { id: true },
      orderBy: { createdAt: "asc" },
      take: BATCH_SIZE,
    });
    if (rows.length === 0) break;
    const result = await model.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });
    deleted += result.count;
    if (rows.length < BATCH_SIZE) break;
  }
  return deleted;
}

export async function cleanupOldEvents(now = new Date()) {
  const cutoff = new Date(now.getTime() - env.EVENT_RETENTION_DAYS * DAY_MS);
  const [events, quarantines] = await Promise.all([
    cleanupModel(prisma.accessEvent, cutoff),
    cleanupModel(prisma.eventQuarantine, cutoff),
  ]);
  return events + quarantines;
}

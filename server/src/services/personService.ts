import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../db.js";
import { normalizeCardNo } from "../lib/card.js";
import { markPersonDeviceSyncPending } from "./accessService.js";

const relations = {
  cards: true,
  accessRules: {
    include: {
      device: { select: { id: true, name: true, location: true } },
      schedule: { include: { windows: true } },
    },
  },
} satisfies Prisma.PersonInclude;

type PersonWithRelations = Prisma.PersonGetPayload<{ include: typeof relations }>;
type PersonInput = Pick<
  Prisma.PersonCreateInput,
  "firstName" | "lastName" | "document" | "notes" | "active"
>;

function present(person: PersonWithRelations) {
  return {
    ...person,
    accessSummary: person.accessRules
      .filter((rule) => person.active && rule.enabled)
      .map((rule) => ({
        device: rule.device,
        schedule: rule.schedule,
      })),
  };
}

export async function markPersonSyncPending(
  personId: string,
  tx: Prisma.TransactionClient = prisma,
): Promise<void> {
  const [syncs, rules] = await Promise.all([
    tx.personDeviceSync.findMany({ where: { personId }, select: { deviceId: true } }),
    tx.accessRule.findMany({ where: { personId }, select: { deviceId: true } }),
  ]);
  const deviceIds = new Set([...syncs, ...rules].map(({ deviceId }) => deviceId));
  for (const deviceId of [...deviceIds].sort())
    await markPersonDeviceSyncPending(personId, deviceId, tx);
}

export type PersonQuery = { q?: string; page: number; pageSize: number };

export async function listPersons(query: PersonQuery) {
  const where = query.q
    ? {
        OR: [
          { firstName: { contains: query.q, mode: "insensitive" as const } },
          { lastName: { contains: query.q, mode: "insensitive" as const } },
          { document: { contains: query.q, mode: "insensitive" as const } },
          { employeeNo: { contains: query.q, mode: "insensitive" as const } },
        ],
      }
    : undefined;
  const [rows, total] = await Promise.all([
    prisma.person.findMany({
      where,
      include: relations,
      orderBy: { createdAt: "asc" },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
    prisma.person.count({ where }),
  ]);
  return {
    persons: rows.map(present),
    meta: { page: query.page, pageSize: query.pageSize, total },
  };
}

export async function getPerson(id: string) {
  const person = await prisma.person.findUnique({ where: { id }, include: relations });
  return person ? present(person) : null;
}

export async function createPerson(data: PersonInput) {
  // Random numeric identifier plus a database uniqueness constraint avoids shared sequence races.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const employeeNo = `EMP${BigInt(`0x${randomBytes(8).toString("hex")}`).toString()}`;
      const person = await prisma.$transaction((tx) =>
        tx.person.create({
          data: { ...data, employeeNo },
          include: relations,
        }),
      );
      return present(person);
    } catch (error) {
      if ((error as { code?: string }).code !== "P2002" || attempt === 2) throw error;
    }
  }
  throw new Error("Unable to generate employee number");
}

export async function updatePerson(id: string, data: Partial<PersonInput>) {
  const person = await prisma.$transaction(async (tx) => {
    const updated = await tx.person.update({ where: { id }, data, include: relations });
    await markPersonSyncPending(id, tx);
    return updated;
  });
  return present(person);
}

export async function deactivatePerson(id: string) {
  await updatePerson(id, { active: false });
}

export async function addCard(personId: string, cardNo: string, type?: string) {
  return prisma.$transaction(async (tx) => {
    const person = await tx.person.findUnique({ where: { id: personId } });
    if (!person) return null;
    const card = await tx.card.create({
      data: {
        personId,
        cardNo,
        cardNoNormalized: normalizeCardNo(cardNo),
        ...(type === undefined ? {} : { type }),
      },
    });
    await markPersonSyncPending(personId, tx);
    return card;
  });
}

export async function removeCard(personId: string, cardId: string) {
  // Including the owner in the update predicate prevents cross-person revocation.
  await prisma.$transaction(async (tx) => {
    await tx.card.update({ where: { id: cardId, personId }, data: { active: false } });
    await markPersonSyncPending(personId, tx);
  });
}

import { z } from "zod";
import { env } from "../../env.js";
import type { AccessEventResult } from "@prisma/client";

// These shapes are provisional internal intents, not verified firmware payloads.
export type UserIntent = {
  employeeNo: string;
  name: string;
  userType: "normal";
  Valid: { enable: boolean };
};
export type CardIntent = { employeeNo: string; cardNo: string; cardType: "normalCard" };
export type WindowIntent = { dayOfWeek: number; startTime: string; endTime: string };
export type AccessIntent = { employeeNo: string; windows: WindowIntent[] };

const AccessEventResultSchema = z.enum(["GRANTED", "DENIED", "ALARM", "UNKNOWN"]);
const ClassificationMapSchema = z.record(z.string().regex(/^\d+\.\d+$/), AccessEventResultSchema);

let classificationMap = new Map<string, AccessEventResult>();

export function loadClassificationMap() {
  const raw = env.EVENT_CLASSIFICATION_MAP;
  if (!raw) {
    classificationMap = new Map();
    return classificationMap;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    const validated = ClassificationMapSchema.parse(parsed);
    classificationMap = new Map(Object.entries(validated));
    return classificationMap;
  } catch {
    console.warn("[hikvision] Invalid EVENT_CLASSIFICATION_MAP, using empty classification map.");
    classificationMap = new Map();
    return classificationMap;
  }
}

export function classifyEvent(major: number, minor: number): AccessEventResult {
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return "UNKNOWN";
  return classificationMap.get(`${major}.${minor}`) ?? "UNKNOWN";
}

export function mapDesiredState(
  person: { employeeNo: string; firstName: string; lastName: string; active: boolean },
  cards: { cardNoNormalized: string; active: boolean }[],
  rule: { enabled: boolean; schedule: { windows: WindowIntent[] } } | null,
) {
  const enabled = person.active && !!rule?.enabled && cards.some((card) => card.active);
  const ordered = [...cards].sort((a, b) => a.cardNoNormalized.localeCompare(b.cardNoNormalized));
  return {
    user: {
      employeeNo: person.employeeNo,
      name: `${person.firstName} ${person.lastName}`,
      userType: "normal" as const,
      Valid: { enable: enabled },
    },
    cards: enabled
      ? ordered
          .filter((card) => card.active)
          .map((card) => ({
            employeeNo: person.employeeNo,
            cardNo: card.cardNoNormalized,
            cardType: "normalCard" as const,
          }))
      : [],
    revokeCards: ordered
      .filter((card) => !enabled || !card.active)
      .map((card) => card.cardNoNormalized),
    access:
      enabled && rule
        ? {
            employeeNo: person.employeeNo,
            windows: rule.schedule.windows
              .map(({ dayOfWeek, startTime, endTime }) => ({ dayOfWeek, startTime, endTime }))
              .sort(
                (a, b) =>
                  a.dayOfWeek - b.dayOfWeek ||
                  a.startTime.localeCompare(b.startTime) ||
                  a.endTime.localeCompare(b.endTime),
              ),
          }
        : null,
  };
}

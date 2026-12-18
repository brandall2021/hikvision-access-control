// These shapes are provisional internal intents, not verified firmware payloads.
export type UserIntent = { employeeNo: string; name: string; userType: "normal"; Valid: { enable: boolean } };
export type CardIntent = { employeeNo: string; cardNo: string; cardType: "normalCard" };
export type WindowIntent = { dayOfWeek: number; startTime: string; endTime: string };
export type AccessIntent = { employeeNo: string; windows: WindowIntent[] };

export function mapDesiredState(
  person: { employeeNo: string; firstName: string; lastName: string; active: boolean },
  cards: { cardNoNormalized: string; active: boolean }[],
  rule: { enabled: boolean; schedule: { windows: WindowIntent[] } } | null,
) {
  const enabled = person.active && !!rule?.enabled && cards.some((card) => card.active);
  const ordered = [...cards].sort((a, b) => a.cardNoNormalized.localeCompare(b.cardNoNormalized));
  return {
    user: { employeeNo: person.employeeNo, name: `${person.firstName} ${person.lastName}`, userType: "normal" as const, Valid: { enable: enabled } },
    cards: enabled ? ordered.filter((card) => card.active).map((card) => ({
      employeeNo: person.employeeNo, cardNo: card.cardNoNormalized, cardType: "normalCard" as const,
    })) : [],
    revokeCards: ordered.filter((card) => !enabled || !card.active).map((card) => card.cardNoNormalized),
    access: enabled && rule ? {
      employeeNo: person.employeeNo,
      windows: rule.schedule.windows.map(({ dayOfWeek, startTime, endTime }) => ({ dayOfWeek, startTime, endTime }))
        .sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.startTime.localeCompare(b.startTime) || a.endTime.localeCompare(b.endTime)),
    } : null,
  };
}

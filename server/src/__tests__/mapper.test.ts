import { afterEach, describe, expect, it, vi } from "vitest";
import { mapDesiredState } from "../integrations/hikvision/mapper.js";

const person = { employeeNo: "EMP123", firstName: "Ana", lastName: "Lopez", active: true };
const cards = [
  { cardNoNormalized: "00123", active: true },
  { cardNoNormalized: "456", active: false },
];
const rule = {
  enabled: true,
  schedule: { windows: [{ dayOfWeek: 1, startTime: "08:00", endTime: "17:00" }] },
};

describe("desired device state mapper", () => {
  it("maps the locally owned user, active card, and schedule", () => {
    const mapped = mapDesiredState(person, cards, rule);
    expect(mapped.user).toEqual({
      employeeNo: "EMP123",
      name: "Ana Lopez",
      userType: "normal",
      Valid: { enable: true },
    });
    expect(mapped.cards).toEqual([
      { employeeNo: "EMP123", cardNo: "00123", cardType: "normalCard" },
    ]);
    expect(mapped.revokeCards).toEqual(["456"]);
    expect(mapped.access).toEqual({
      employeeNo: "EMP123",
      windows: [{ dayOfWeek: 1, startTime: "08:00", endTime: "17:00" }],
    });
  });

  it.each([
    [{ ...person, active: false }, cards, rule],
    [person, [{ ...cards[0], active: false }], rule],
    [person, cards, { ...rule, enabled: false }],
    [person, cards, null],
  ])("revokes permission and every local card when access is not valid", (p, c, r) => {
    const mapped = mapDesiredState(p, c, r);
    expect(mapped.user.Valid.enable).toBe(false);
    expect(mapped.cards).toEqual([]);
    expect(mapped.access).toBeNull();
    expect(mapped.revokeCards).toEqual(c.map((card) => card.cardNoNormalized));
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("event classification loader", () => {
  it("returns UNKNOWN when no map is configured", async () => {
    vi.resetModules();
    const { loadClassificationMap, classifyEvent } =
      await import("../integrations/hikvision/mapper.js");
    expect(loadClassificationMap()).toBeInstanceOf(Map);
    expect(classifyEvent(1, 2)).toBe("UNKNOWN");
  });

  it("loads a configured classification map from env", async () => {
    vi.stubEnv("EVENT_CLASSIFICATION_MAP", '{"1.2":"GRANTED"}');
    vi.resetModules();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { loadClassificationMap, classifyEvent } =
      await import("../integrations/hikvision/mapper.js");
    expect(loadClassificationMap().get("1.2")).toBe("GRANTED");
    expect(classifyEvent(1, 2)).toBe("GRANTED");
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns and falls back to an empty map when env JSON is invalid", async () => {
    vi.stubEnv("EVENT_CLASSIFICATION_MAP", '{"1.2":"BROKEN"}');
    vi.resetModules();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { loadClassificationMap, classifyEvent } =
      await import("../integrations/hikvision/mapper.js");
    expect(loadClassificationMap().size).toBe(0);
    expect(classifyEvent(1, 2)).toBe("UNKNOWN");
    expect(warn).toHaveBeenCalledOnce();
  });
});

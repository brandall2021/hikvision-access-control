import { beforeEach, describe, expect, it, vi } from "vitest";

const { db, api } = vi.hoisted(() => {
  const db = {
    personDeviceSync: { upsert: vi.fn(), update: vi.fn(), findMany: vi.fn() },
    person: { findUnique: vi.fn(), findMany: vi.fn() },
    device: { findUnique: vi.fn() },
    accessRule: { findMany: vi.fn() },
    user: { findMany: vi.fn() },
    notification: { upsert: vi.fn(), updateMany: vi.fn(), findMany: vi.fn(), count: vi.fn() },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  };
  const api = {
    upsertUser: vi.fn(),
    upsertCard: vi.fn(),
    revokeCard: vi.fn(),
    applyAccess: vi.fn(),
    unlinkAccess: vi.fn(),
  };
  return { db, api };
});
vi.mock("../db.js", () => ({ prisma: db }));
vi.mock("../integrations/hikvision/hikvisionApi.js", () => api);
vi.mock("../services/deviceService.js", () => ({ clientForDevice: vi.fn(() => ({})) }));
import {
  syncPersonToDevice,
  syncPersonToAllAssignedDevices,
  syncDevice,
  listPendingSyncs,
} from "../services/syncService.js";

const originalPerson = {
  id: "person",
  employeeNo: "EMP123",
  firstName: "Ana",
  lastName: "Lopez",
  active: true,
  cards: [
    { cardNoNormalized: "100", active: true },
    { cardNoNormalized: "200", active: false },
  ],
  accessRules: [
    {
      enabled: true,
      schedule: { windows: [{ dayOfWeek: 1, startTime: "08:00", endTime: "17:00" }] },
    },
  ],
};

beforeEach(() => {
  vi.resetAllMocks();
  db.$transaction.mockImplementation(async (fn) => fn(db));
  db.person.findUnique.mockResolvedValue(structuredClone(originalPerson));
  db.device.findUnique.mockResolvedValue({ id: "device", enabled: true });
  db.user.findMany.mockResolvedValue([]);
  db.notification.upsert.mockResolvedValue({});
  db.notification.updateMany.mockResolvedValue({ count: 0 });
});

describe("syncPersonToDevice", () => {
  it("upserts active records, revokes inactive cards and marks synced only after access succeeds", async () => {
    const result = await syncPersonToDevice("person", "device");
    expect(result.status).toBe("SYNCED");
    expect(api.upsertUser).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ employeeNo: "EMP123" }),
    );
    expect(api.upsertCard).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ cardNo: "100", employeeNo: "EMP123" }),
    );
    expect(api.revokeCard).toHaveBeenCalledWith(expect.anything(), "EMP123", "200");
    expect(api.applyAccess).toHaveBeenCalledOnce();
    expect(db.personDeviceSync.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "SYNCED", lastError: null }),
      }),
    );
    await syncPersonToDevice("person", "device");
    expect(api.upsertUser).toHaveBeenCalledTimes(2);
  });

  it.each([
    { ...originalPerson, active: false },
    { ...originalPerson, cards: originalPerson.cards.map((card) => ({ ...card, active: false })) },
    { ...originalPerson, accessRules: [{ ...originalPerson.accessRules[0], enabled: false }] },
    { ...originalPerson, accessRules: [] },
  ])("revokes only locally owned cards and permissions when access is absent", async (person) => {
    db.person.findUnique.mockResolvedValue(person);
    expect((await syncPersonToDevice("person", "device")).status).toBe("SYNCED");
    expect(api.unlinkAccess).toHaveBeenCalledWith(expect.anything(), "EMP123");
    expect(api.revokeCard.mock.calls.map((call) => call.slice(1))).toEqual([
      ["EMP123", "100"],
      ["EMP123", "200"],
    ]);
    expect(api.upsertCard).not.toHaveBeenCalled();
    expect(api.applyAccess).not.toHaveBeenCalled();
  });

  it("marks an incomplete operation ERROR with a sanitized error and succeeds on retry", async () => {
    api.applyAccess.mockRejectedValueOnce(new Error("password=secret"));
    expect(await syncPersonToDevice("person", "device")).toEqual(
      expect.objectContaining({ status: "ERROR" }),
    );
    expect(db.personDeviceSync.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "ERROR",
          lastError: expect.not.stringContaining("secret"),
        }),
      }),
    );
    expect((await syncPersonToDevice("person", "device")).status).toBe("SYNCED");
  });

  it("keeps returning ERROR when notification delivery fails", async () => {
    api.applyAccess.mockRejectedValueOnce(new Error("boom"));
    db.notification.upsert.mockRejectedValueOnce(new Error("notification down"));
    await expect(syncPersonToDevice("person", "device")).resolves.toMatchObject({
      status: "ERROR",
    });
  });

  it("records PENDING before attempting a transaction that cannot commit", async () => {
    db.$transaction.mockRejectedValueOnce(new Error("transaction expired"));
    expect((await syncPersonToDevice("person", "device")).status).toBe("ERROR");
    expect(db.personDeviceSync.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: expect.objectContaining({ status: "PENDING" }),
      }),
    );
    expect(db.personDeviceSync.update).not.toHaveBeenCalled();
  });

  it("locks the marker before reading desired state or issuing device writes", async () => {
    await syncPersonToDevice("person", "device");
    expect(db.$queryRaw).toHaveBeenCalledOnce();
    expect(db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      db.person.findUnique.mock.invocationCallOrder[0],
    );
    expect(db.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      api.upsertUser.mock.invocationCallOrder[0],
    );
  });

  it("syncs the union of configured and historical devices and persons", async () => {
    db.accessRule.findMany
      .mockResolvedValueOnce([{ deviceId: "device-a" }, { deviceId: "device-b" }])
      .mockResolvedValueOnce([{ personId: "person-a" }]);
    db.personDeviceSync.findMany
      .mockResolvedValueOnce([{ deviceId: "device-b" }, { deviceId: "device-c" }])
      .mockResolvedValueOnce([{ personId: "person-b" }]);
    const personResults = await syncPersonToAllAssignedDevices("person");
    expect(personResults.map((result) => result.deviceId)).toEqual([
      "device-a",
      "device-b",
      "device-c",
    ]);
    const deviceResults = await syncDevice("device");
    expect(deviceResults.map((result) => result.personId)).toEqual(["person-a", "person-b"]);
  });

  it("queries pending/error markers without selecting device credentials", async () => {
    await listPendingSyncs();
    expect(db.personDeviceSync.findMany).toHaveBeenCalledWith({
      where: { status: { in: ["PENDING", "ERROR"] } },
      select: { personId: true, deviceId: true, status: true, lastSyncAt: true, lastError: true },
    });
  });
});

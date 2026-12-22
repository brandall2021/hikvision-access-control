import { beforeEach, describe, expect, it, vi } from "vitest";

const store: {
  users: any[];
  persons: any[];
  devices: any[];
  schedules: any[];
  rules: any[];
  syncs: any[];
} = {
  users: [],
  persons: [],
  devices: [],
  schedules: [],
  rules: [],
  syncs: [],
};
let seq = 0;
let defaultCreateRace = false;
let ruleCreateRace = false;
const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
const error = (code: string) => Object.assign(new Error(code), { code });
const ruleView = (rule: any) => ({
  ...rule,
  device: (({ id, name, location }) => ({ id, name, location }))(
    store.devices.find((d) => d.id === rule.deviceId),
  ),
  schedule: store.schedules.find((s) => s.id === rule.scheduleId),
});

vi.mock("../db.js", () => {
  const prisma: any = {
    user: {
      findUnique: async ({ where }: any) => store.users.find((u) => u.id === where.id) ?? null,
    },
    person: {
      findUnique: async ({ where, include }: any) => {
        const person = store.persons.find((p) => p.id === where.id);
        return !person
          ? null
          : !include
            ? person
            : {
                ...person,
                cards: [],
                accessRules: store.rules.filter((r) => r.personId === person.id).map(ruleView),
              };
      },
    },
    device: {
      findUnique: async ({ where }: any) => store.devices.find((d) => d.id === where.id) ?? null,
    },
    accessSchedule: {
      findMany: async () => [...store.schedules],
      findUnique: async ({ where }: any) =>
        store.schedules.find((s) => (where.id ? s.id === where.id : s.name === where.name)) ?? null,
      upsert: async ({ where, create }: any) => {
        let schedule = store.schedules.find((s) => s.name === where.name);
        if (!schedule) {
          schedule = {
            id: uuid(),
            name: create.name,
            description: create.description ?? null,
            windows: create.windows.create.map((w: any) => ({ id: uuid(), ...w })),
          };
          schedule.windows.forEach((w: any) => {
            w.scheduleId = schedule.id;
          });
          store.schedules.push(schedule);
          if (defaultCreateRace) {
            defaultCreateRace = false;
            throw error("P2002");
          }
        }
        return schedule;
      },
      create: async ({ data }: any) => {
        if (store.schedules.some((s) => s.name === data.name)) throw error("P2002");
        const schedule = {
          id: uuid(),
          name: data.name,
          description: data.description ?? null,
          windows: data.windows.create.map((w: any) => ({ id: uuid(), ...w })),
        };
        schedule.windows.forEach((w: any) => {
          w.scheduleId = schedule.id;
        });
        store.schedules.push(schedule);
        return schedule;
      },
      update: async ({ where, data }: any) => {
        const schedule = store.schedules.find((s) => s.id === where.id);
        if (!schedule) throw error("P2025");
        if (data.name && store.schedules.some((s) => s.id !== where.id && s.name === data.name))
          throw error("P2002");
        if (data.name !== undefined) schedule.name = data.name;
        if (data.description !== undefined) schedule.description = data.description;
        if (data.windows)
          schedule.windows = data.windows.create.map((w: any) => ({
            id: uuid(),
            scheduleId: schedule.id,
            ...w,
          }));
        return schedule;
      },
      delete: async ({ where }: any) => {
        const index = store.schedules.findIndex((s) => s.id === where.id);
        if (index < 0) throw error("P2025");
        if (store.rules.some((r) => r.scheduleId === where.id)) throw error("P2003");
        return store.schedules.splice(index, 1)[0];
      },
    },
    accessRule: {
      findMany: async ({ where, include }: any) => {
        const rules = store.rules.filter((r) =>
          Object.entries(where).every(([k, v]) => r[k] === v),
        );
        return include ? rules.map(ruleView) : rules;
      },
      upsert: async ({ where, create, update }: any) => {
        if (ruleCreateRace) {
          ruleCreateRace = false;
          throw error("P2002");
        }
        const pair = where.personId_deviceId;
        let rule = store.rules.find(
          (r) => r.personId === pair.personId && r.deviceId === pair.deviceId,
        );
        if (rule) Object.assign(rule, update);
        else {
          rule = { id: uuid(), ...create };
          store.rules.push(rule);
        }
        return ruleView(rule);
      },
      findFirst: async ({ where }: any) =>
        store.rules.find((r) => Object.entries(where).every(([k, v]) => r[k] === v)) ?? null,
      update: async ({ where, data }: any) => {
        const rule = store.rules.find(
          (r) => r.id === where.id && (!where.personId || r.personId === where.personId),
        );
        if (!rule) throw error("P2025");
        Object.assign(rule, data);
        return ruleView(rule);
      },
    },
    personDeviceSync: {
      upsert: async ({ where, create, update }: any) => {
        const pair = where.personId_deviceId;
        let sync = store.syncs.find(
          (s) => s.personId === pair.personId && s.deviceId === pair.deviceId,
        );
        if (sync) Object.assign(sync, update);
        else {
          sync = { id: uuid(), lastSyncAt: null, lastError: null, payloadHash: null, ...create };
          store.syncs.push(sync);
        }
        return sync;
      },
    },
    $transaction: async (callback: any) => callback(prisma),
  };
  return { prisma };
});

async function setup(role: "ADMIN" | "OPERATOR" | "VIEWER" = "OPERATOR") {
  const user = {
    id: uuid(),
    name: role,
    username: role,
    role,
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  store.users.push(user);
  const person = {
    id: uuid(),
    employeeNo: "EMP1",
    firstName: "Ana",
    lastName: "Lopez",
    document: null,
    notes: null,
    active: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const device = {
    id: uuid(),
    name: "Entrada",
    location: "Lobby",
    username: "secret-user",
    passwordEncrypted: "secret-password",
  };
  store.persons.push(person);
  store.devices.push(device);
  const { buildApp } = await import("../app.js");
  const app = await buildApp();
  const token = app.jwt.sign({
    id: user.id,
    sub: user.id,
    username: user.username,
    role,
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  return { app, headers: { cookie: `session=${token}` }, person, device };
}
const weekdays = [1, 2, 3, 4, 5].map((dayOfWeek) => ({
  dayOfWeek,
  startTime: "08:00",
  endTime: "18:00",
}));

describe("schedules and access rules", () => {
  beforeEach(() => {
    store.users = [];
    store.persons = [];
    store.devices = [];
    store.schedules = [];
    store.rules = [];
    store.syncs = [];
    seq = 0;
    defaultCreateRace = false;
    ruleCreateRace = false;
  });

  it("creates and replaces schedule windows, and rejects invalid intervals", async () => {
    const { app, headers } = await setup();
    const created = await app.inject({
      method: "POST",
      url: "/api/schedules",
      headers,
      payload: { name: "Laboral", windows: weekdays },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().schedule.windows).toHaveLength(5);
    const id = created.json().schedule.id;
    const updated = await app.inject({
      method: "PUT",
      url: `/api/schedules/${id}`,
      headers,
      payload: { windows: [{ dayOfWeek: 0, startTime: "09:00", endTime: "12:00" }] },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().schedule.windows).toMatchObject([
      { dayOfWeek: 0, startTime: "09:00", endTime: "12:00" },
    ]);
    for (const window of [
      { dayOfWeek: 7, startTime: "08:00", endTime: "18:00" },
      { dayOfWeek: 1, startTime: "24:00", endTime: "18:00" },
      { dayOfWeek: 1, startTime: "18:00", endTime: "08:00" },
    ]) {
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/schedules",
            headers,
            payload: { name: "Bad", windows: [window] },
          })
        ).statusCode,
      ).toBe(400);
    }
    expect(
      (await app.inject({ method: "DELETE", url: `/api/schedules/${id}`, headers })).statusCode,
    ).toBe(200);
    await app.close();
  });

  it("provides an idempotent seven-day 24/7 template", async () => {
    const { app, headers } = await setup();
    for (let i = 0; i < 2; i++) {
      const response = await app.inject({ method: "GET", url: "/api/schedules", headers });
      expect(response.statusCode).toBe(200);
      const schedule = response.json().schedules.find((s: any) => s.name === "Siempre (24/7)");
      expect(
        schedule.windows.map(({ dayOfWeek, startTime, endTime }: any) => ({
          dayOfWeek,
          startTime,
          endTime,
        })),
      ).toEqual(
        [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
          dayOfWeek,
          startTime: "00:00",
          endTime: "23:59",
        })),
      );
    }
    expect(store.schedules).toHaveLength(1);
    const id = store.schedules[0].id;
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `/api/schedules/${id}`,
          headers,
          payload: { name: "Changed" },
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (await app.inject({ method: "DELETE", url: `/api/schedules/${id}`, headers })).statusCode,
    ).toBe(409);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/schedules",
          headers,
          payload: { name: "Siempre (24/7)", windows: weekdays },
        })
      ).statusCode,
    ).toBe(400);
    await app.close();
  });

  it("returns the template when another request creates it concurrently", async () => {
    const { app, headers } = await setup();
    defaultCreateRace = true;
    const response = await app.inject({ method: "GET", url: "/api/schedules", headers });
    expect(response.statusCode).toBe(200);
    expect(response.json().schedules).toMatchObject([{ name: "Siempre (24/7)" }]);
    expect(store.schedules).toHaveLength(1);
    await app.close();
  });

  it("upserts a unique rule, retains revoked configuration, marks pending and hides secrets", async () => {
    const { app, headers, person, device } = await setup();
    const schedule = (
      await app.inject({
        method: "POST",
        url: "/api/schedules",
        headers,
        payload: { name: "Laboral", windows: weekdays },
      })
    ).json().schedule;
    const url = `/api/persons/${person.id}/access-rules`;
    const first = await app.inject({
      method: "POST",
      url,
      headers,
      payload: { deviceId: device.id, scheduleId: schedule.id },
    });
    expect(first.statusCode).toBe(200);
    expect(first.body).not.toContain("secret-");
    const rule = first.json().rule;
    expect(rule.enabled).toBe(true);
    expect(store.syncs).toMatchObject([
      { personId: person.id, deviceId: device.id, status: "PENDING" },
    ]);
    const second = await app.inject({
      method: "POST",
      url,
      headers,
      payload: { deviceId: device.id, scheduleId: schedule.id },
    });
    expect(second.json().rule.id).toBe(rule.id);
    expect(store.rules).toHaveLength(1);
    const list = await app.inject({ method: "GET", url, headers });
    expect(list.json().rules).toMatchObject([{ id: rule.id, device: { name: "Entrada" } }]);
    expect(list.body).not.toContain("secret-");
    const detail = await app.inject({ method: "GET", url: `/api/persons/${person.id}`, headers });
    expect(detail.json().person.accessSummary).toMatchObject([
      {
        device: { name: "Entrada", location: "Lobby" },
        schedule: { name: "Laboral", windows: weekdays },
      },
    ]);
    expect(detail.body).not.toContain("secret-");
    store.syncs[0].status = "SYNCED";
    expect(
      (await app.inject({ method: "DELETE", url: `${url}/${rule.id}`, headers })).statusCode,
    ).toBe(200);
    expect(store.syncs[0].status).toBe("PENDING");
    const after = (
      await app.inject({ method: "GET", url: `/api/persons/${person.id}`, headers })
    ).json().person;
    expect(after.accessRules).toMatchObject([{ id: rule.id, enabled: false }]);
    expect(after.accessSummary).toEqual([]);
    await app.close();
  });

  it("marks affected devices pending when changing a schedule or explicitly disabling and re-enabling a rule", async () => {
    const { app, headers, person, device } = await setup();
    const schedule = (
      await app.inject({
        method: "POST",
        url: "/api/schedules",
        headers,
        payload: { name: "Laboral", windows: weekdays },
      })
    ).json().schedule;
    const url = `/api/persons/${person.id}/access-rules`;
    const body = { deviceId: device.id, scheduleId: schedule.id };
    const rule = (await app.inject({ method: "POST", url, headers, payload: body })).json().rule;
    store.syncs[0].status = "SYNCED";
    expect(
      (
        await app.inject({
          method: "PUT",
          url: `/api/schedules/${schedule.id}`,
          headers,
          payload: { windows: [{ dayOfWeek: 1, startTime: "07:00", endTime: "17:00" }] },
        })
      ).statusCode,
    ).toBe(200);
    expect(store.syncs[0].status).toBe("PENDING");
    store.syncs[0].status = "SYNCED";
    const disabled = await app.inject({
      method: "POST",
      url,
      headers,
      payload: { ...body, enabled: false },
    });
    expect(disabled.json().rule).toMatchObject({ id: rule.id, enabled: false });
    expect(store.syncs[0].status).toBe("PENDING");
    expect(
      (await app.inject({ method: "GET", url: `/api/persons/${person.id}`, headers })).json().person
        .accessSummary,
    ).toEqual([]);
    const enabled = await app.inject({ method: "POST", url, headers, payload: body });
    expect(enabled.json().rule).toMatchObject({ id: rule.id, enabled: true });
    expect(
      (await app.inject({ method: "GET", url: `/api/persons/${person.id}`, headers })).json().person
        .accessSummary,
    ).toHaveLength(1);
    await app.close();
  });

  it("rejects a concurrent rule uniqueness conflict without an internal server error", async () => {
    const { app, headers, person, device } = await setup();
    const schedule = (
      await app.inject({
        method: "POST",
        url: "/api/schedules",
        headers,
        payload: { name: "Laboral", windows: weekdays },
      })
    ).json().schedule;
    ruleCreateRace = true;
    const response = await app.inject({
      method: "POST",
      url: `/api/persons/${person.id}/access-rules`,
      headers,
      payload: { deviceId: device.id, scheduleId: schedule.id },
    });
    expect(response.statusCode).toBe(409);
    await app.close();
  });

  it("keeps inactive persons out of effective access and validates references and ownership", async () => {
    const { app, headers, person, device } = await setup();
    const schedule = (
      await app.inject({
        method: "POST",
        url: "/api/schedules",
        headers,
        payload: { name: "Laboral", windows: weekdays },
      })
    ).json().schedule;
    const url = `/api/persons/${person.id}/access-rules`;
    for (const payload of [
      { deviceId: uuid(), scheduleId: schedule.id },
      { deviceId: device.id, scheduleId: uuid() },
    ]) {
      expect((await app.inject({ method: "POST", url, headers, payload })).statusCode).toBe(404);
    }
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/persons/${uuid()}/access-rules`,
          headers,
          payload: { deviceId: device.id, scheduleId: schedule.id },
        })
      ).statusCode,
    ).toBe(404);
    const rule = (
      await app.inject({
        method: "POST",
        url,
        headers,
        payload: { deviceId: device.id, scheduleId: schedule.id },
      })
    ).json().rule;
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/persons/${uuid()}/access-rules/${rule.id}`,
          headers,
        })
      ).statusCode,
    ).toBe(404);
    person.active = false;
    const detail = (
      await app.inject({ method: "GET", url: `/api/persons/${person.id}`, headers })
    ).json().person;
    expect(detail.accessRules).toHaveLength(1);
    expect(detail.accessSummary).toEqual([]);
    expect(
      (await app.inject({ method: "DELETE", url: `/api/schedules/${schedule.id}`, headers }))
        .statusCode,
    ).toBe(409);
    await app.close();
  });

  it.each(["ADMIN", "OPERATOR"] as const)("allows %s to mutate access", async (role) => {
    const { app, headers } = await setup(role);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/schedules",
          headers,
          payload: { name: "Laboral", windows: weekdays },
        })
      ).statusCode,
    ).toBe(201);
    await app.close();
  });

  it("allows viewers to read but not mutate, and requires authentication", async () => {
    const { app, headers, person, device } = await setup("VIEWER");
    expect((await app.inject({ method: "GET", url: "/api/schedules" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/schedules", headers })).statusCode).toBe(
      200,
    );
    const id = uuid();
    for (const [method, url, payload] of [
      ["POST", "/api/schedules", { name: "X", windows: weekdays }],
      ["PUT", `/api/schedules/${id}`, { name: "X" }],
      ["DELETE", `/api/schedules/${id}`, undefined],
      ["POST", `/api/persons/${person.id}/access-rules`, { deviceId: device.id, scheduleId: id }],
      ["DELETE", `/api/persons/${person.id}/access-rules/${id}`, undefined],
    ] as const)
      expect((await app.inject({ method, url, headers, payload })).statusCode).toBe(403);
    await app.close();
  });
});

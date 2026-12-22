import { beforeEach, describe, expect, it, vi } from "vitest";

const store: { persons: any[]; cards: any[]; events: any[]; users: any[]; syncs: any[] } = {
  persons: [],
  cards: [],
  events: [],
  users: [],
  syncs: [],
};
let seq = 0;
let listFailure: Error | undefined;
let failMarkerAt = 0;
const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`;
const error = (code: string) => Object.assign(new Error(code), { code });
const withRelations = (person: any, include?: any) => ({
  ...person,
  cards: store.cards.filter((card) => card.personId === person.id),
  accessRules: (person.accessRules ?? []).map((rule: any) => ({
    ...rule,
    device: include?.accessRules?.include?.device?.select
      ? Object.fromEntries(
          Object.keys(include.accessRules.include.device.select).map((key) => [
            key,
            rule.device[key],
          ]),
        )
      : rule.device,
  })),
});

function matchesOr(row: any, where: any) {
  if (!where?.OR) return true;
  return where.OR.some((clause: any) =>
    Object.entries(clause).some(([key, value]: any) => {
      const needle = String(value?.contains ?? "").toLowerCase();
      return String(row?.[key] ?? "")
        .toLowerCase()
        .includes(needle);
    }),
  );
}
function applyQuery<T>(rows: T[], args: any = {}) {
  let out = rows.filter((row) => matchesOr(row, args.where));
  const total = out.length;
  if (typeof args.skip === "number") out = out.slice(args.skip);
  if (typeof args.take === "number") out = out.slice(0, args.take);
  return { rows: out, total };
}

vi.mock("../db.js", () => {
  const prisma: any = {
    user: {
      findUnique: async ({ where }: any) =>
        store.users.find((user) => user.id === where.id) ?? null,
    },
    person: {
      findMany: async (args: any = {}) => {
        if (listFailure) throw listFailure;
        const rows = store.persons.map((person) => withRelations(person, args.include));
        return applyQuery(rows, args).rows;
      },
      count: async (args: any = {}) => {
        if (listFailure) throw listFailure;
        const rows = store.persons.map((person) => withRelations(person, args.include));
        return applyQuery(rows, args).total;
      },
      findUnique: async ({ where, include }: any) => {
        const person = store.persons.find((p) =>
          where.id ? p.id === where.id : p.employeeNo === where.employeeNo,
        );
        return person ? withRelations(person, include) : null;
      },
      create: async ({ data, include }: any) => {
        if (store.persons.some((p) => p.employeeNo === data.employeeNo)) throw error("P2002");
        const person = {
          id: uuid(),
          document: null,
          notes: null,
          active: true,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        store.persons.push(person);
        return withRelations(person, include);
      },
      update: async ({ where, data, include }: any) => {
        const person = store.persons.find((p) => p.id === where.id);
        if (!person) throw error("P2025");
        Object.assign(person, data);
        return withRelations(person, include);
      },
    },
    card: {
      findUnique: async ({ where }: any) =>
        store.cards.find((c) =>
          where.id ? c.id === where.id : c.cardNoNormalized === where.cardNoNormalized,
        ) ?? null,
      findFirst: async ({ where }: any) =>
        store.cards.find((c) => c.id === where.id && c.personId === where.personId) ?? null,
      create: async ({ data }: any) => {
        if (store.cards.some((c) => c.cardNoNormalized === data.cardNoNormalized))
          throw error("P2002");
        const card = {
          id: uuid(),
          type: "mifare",
          active: true,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        store.cards.push(card);
        return card;
      },
      update: async ({ where, data }: any) => {
        const card = store.cards.find(
          (c) => c.id === where.id && (!where.personId || c.personId === where.personId),
        );
        if (!card) throw error("P2025");
        Object.assign(card, data);
        return card;
      },
    },
    accessRule: {
      findMany: async ({ where }: any) =>
        store.persons
          .filter((person) => person.id === where.personId)
          .flatMap((person) => person.accessRules ?? []),
    },
    personDeviceSync: {
      findMany: async ({ where }: any) =>
        store.syncs.filter((sync) => sync.personId === where.personId),
      upsert: async ({ where, create, update }: any) => {
        if (failMarkerAt && --failMarkerAt === 0) throw new Error("marker write failed");
        const { personId, deviceId } = where.personId_deviceId;
        let sync = store.syncs.find(
          (row) => row.personId === personId && row.deviceId === deviceId,
        );
        if (sync) Object.assign(sync, update);
        else {
          sync = { id: uuid(), lastSyncAt: null, lastError: null, payloadHash: null, ...create };
          store.syncs.push(sync);
        }
        return sync;
      },
    },
    $transaction: async (callback: any) => {
      const snapshot = structuredClone({
        persons: store.persons,
        cards: store.cards,
        syncs: store.syncs,
      });
      try {
        return await callback(prisma);
      } catch (error) {
        store.persons = snapshot.persons;
        store.cards = snapshot.cards;
        store.syncs = snapshot.syncs;
        throw error;
      }
    },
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
  const { buildApp } = await import("../app.js");
  const app = await buildApp();
  const token = app.jwt.sign({
    id: user.id,
    sub: user.id,
    username: user.username,
    role,
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
  return { app, headers: { cookie: `session=${token}` } };
}

describe("persons and cards", () => {
  beforeEach(() => {
    store.persons = [];
    store.cards = [];
    store.events = [];
    store.users = [];
    store.syncs = [];
    seq = 0;
    listFailure = undefined;
    failMarkerAt = 0;
  });

  it("marks historical and configured devices pending on person edit and deactivation", async () => {
    const { app, headers } = await setup();
    const person = (
      await app.inject({
        method: "POST",
        url: "/api/persons",
        headers,
        payload: { firstName: "Ana", lastName: "Lopez" },
      })
    ).json().person;
    const historicalDevice = uuid(),
      configuredDevice = uuid(),
      sharedDevice = uuid(),
      otherPerson = uuid();
    const makeRule = (deviceId: string, enabled: boolean) => ({
      id: uuid(),
      personId: person.id,
      deviceId,
      scheduleId: uuid(),
      enabled,
      device: { id: deviceId, name: "Terminal", location: null },
      schedule: { id: uuid(), name: "Schedule", description: null, windows: [] },
    });
    store.persons[0].accessRules = [
      makeRule(configuredDevice, false),
      makeRule(sharedDevice, true),
    ];
    store.syncs.push(
      {
        id: uuid(),
        personId: person.id,
        deviceId: historicalDevice,
        status: "SYNCED",
        lastSyncAt: null,
        lastError: null,
        payloadHash: "old",
      },
      {
        id: uuid(),
        personId: person.id,
        deviceId: sharedDevice,
        status: "SYNCED",
        lastSyncAt: null,
        lastError: null,
        payloadHash: null,
      },
      {
        id: uuid(),
        personId: otherPerson,
        deviceId: historicalDevice,
        status: "SYNCED",
        lastSyncAt: null,
        lastError: null,
        payloadHash: null,
      },
    );
    const url = `/api/persons/${person.id}`;
    expect(
      (await app.inject({ method: "PUT", url, headers, payload: { firstName: "Maria" } }))
        .statusCode,
    ).toBe(200);
    expect(store.syncs.filter((s) => s.personId === person.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          deviceId: historicalDevice,
          status: "PENDING",
          payloadHash: "old",
        }),
        expect.objectContaining({ deviceId: configuredDevice, status: "PENDING" }),
        expect.objectContaining({ deviceId: sharedDevice, status: "PENDING" }),
      ]),
    );
    expect(store.syncs.filter((s) => s.personId === person.id)).toHaveLength(3);
    expect(store.syncs.find((s) => s.personId === otherPerson).status).toBe("SYNCED");
    store.syncs
      .filter((s) => s.personId === person.id)
      .forEach((s) => {
        s.status = "SYNCED";
      });
    expect((await app.inject({ method: "DELETE", url, headers })).statusCode).toBe(200);
    expect(store.syncs.filter((s) => s.personId === person.id).map((s) => s.status)).toEqual([
      "PENDING",
      "PENDING",
      "PENDING",
    ]);
    expect(store.persons[0].accessRules).toHaveLength(2);
    await app.close();
  });

  it("marks historical and configured device pairs pending on card addition and revocation", async () => {
    const { app, headers } = await setup();
    const person = (
      await app.inject({
        method: "POST",
        url: "/api/persons",
        headers,
        payload: { firstName: "A", lastName: "B" },
      })
    ).json().person;
    const oldDevice = uuid(),
      configuredDevice = uuid();
    store.syncs.push({
      id: uuid(),
      personId: person.id,
      deviceId: oldDevice,
      status: "SYNCED",
      lastSyncAt: null,
      lastError: null,
      payloadHash: null,
    });
    store.persons[0].accessRules = [
      {
        id: uuid(),
        personId: person.id,
        deviceId: configuredDevice,
        scheduleId: uuid(),
        enabled: false,
        device: { id: configuredDevice, name: "Terminal", location: null },
        schedule: { id: uuid(), name: "Daily", description: null, windows: [] },
      },
    ];
    const url = `/api/persons/${person.id}/cards`;
    const added = await app.inject({ method: "POST", url, headers, payload: { cardNo: "1234" } });
    expect(added.statusCode).toBe(201);
    expect(store.syncs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ personId: person.id, deviceId: oldDevice, status: "PENDING" }),
        expect.objectContaining({
          personId: person.id,
          deviceId: configuredDevice,
          status: "PENDING",
        }),
      ]),
    );
    store.syncs.forEach((s) => {
      s.status = "SYNCED";
    });
    expect(
      (await app.inject({ method: "DELETE", url: `${url}/${added.json().card.id}`, headers }))
        .statusCode,
    ).toBe(200);
    expect(store.syncs.map((s) => s.status)).toEqual(["PENDING", "PENDING"]);
    expect(store.cards[0].active).toBe(false);
    await app.close();
  });

  it.each(["edit", "deactivate", "add card", "remove card"] as const)(
    "rolls back %s and earlier pending writes if a marker fails",
    async (operation) => {
      const { app, headers } = await setup();
      const person = (
        await app.inject({
          method: "POST",
          url: "/api/persons",
          headers,
          payload: { firstName: "A", lastName: "B" },
        })
      ).json().person;
      const cardsUrl = `/api/persons/${person.id}/cards`;
      const card = (
        await app.inject({ method: "POST", url: cardsUrl, headers, payload: { cardNo: "1234" } })
      ).json().card;
      store.syncs.push(
        {
          id: uuid(),
          personId: person.id,
          deviceId: uuid(),
          status: "SYNCED",
          lastSyncAt: null,
          lastError: null,
          payloadHash: null,
        },
        {
          id: uuid(),
          personId: person.id,
          deviceId: uuid(),
          status: "SYNCED",
          lastSyncAt: null,
          lastError: null,
          payloadHash: null,
        },
      );
      failMarkerAt = 2;
      const personUrl = `/api/persons/${person.id}`;
      const response =
        operation === "edit"
          ? await app.inject({
              method: "PUT",
              url: personUrl,
              headers,
              payload: { firstName: "Changed" },
            })
          : operation === "deactivate"
            ? await app.inject({ method: "DELETE", url: personUrl, headers })
            : operation === "add card"
              ? await app.inject({
                  method: "POST",
                  url: cardsUrl,
                  headers,
                  payload: { cardNo: "5678" },
                })
              : await app.inject({ method: "DELETE", url: `${cardsUrl}/${card.id}`, headers });
      expect(response.statusCode).toBe(500);
      expect(store.persons[0]).toMatchObject({ firstName: "A", active: true });
      expect(store.cards).toHaveLength(1);
      expect(store.cards[0]).toMatchObject({ id: card.id, active: true });
      expect(store.syncs.map((s) => s.status)).toEqual(["SYNCED", "SYNCED"]);
      await app.close();
    },
  );

  it("creates distinct stable employee numbers and returns cards and access summary", async () => {
    const { app, headers } = await setup();
    const a = await app.inject({
      method: "POST",
      url: "/api/persons",
      headers,
      payload: { firstName: "Ana", lastName: "Lopez" },
    });
    const b = await app.inject({
      method: "POST",
      url: "/api/persons",
      headers,
      payload: { firstName: "Bob", lastName: "Diaz" },
    });
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(201);
    expect(a.json().person.employeeNo).toMatch(/^EMP\d+$/);
    expect(a.json().person.employeeNo).not.toBe(b.json().person.employeeNo);
    expect(a.json().person.cards).toEqual([]);
    expect(a.json().person.accessSummary).toBeDefined();
    const detail = await app.inject({
      method: "GET",
      url: `/api/persons/${a.json().person.id}`,
      headers,
    });
    expect(detail.json().person.employeeNo).toBe(a.json().person.employeeNo);
    await app.close();
  });

  it("stores raw and normalized card numbers and rejects duplicates even after removal", async () => {
    const { app, headers } = await setup();
    const person = (
      await app.inject({
        method: "POST",
        url: "/api/persons",
        headers,
        payload: { firstName: "Ana", lastName: "Lopez" },
      })
    ).json().person;
    const url = `/api/persons/${person.id}/cards`;
    const added = await app.inject({
      method: "POST",
      url,
      headers,
      payload: { cardNo: " ab:12-34 " },
    });
    expect(added.statusCode).toBe(201);
    expect(added.json().card).toMatchObject({
      cardNo: " ab:12-34 ",
      cardNoNormalized: "AB1234",
      active: true,
    });
    expect(
      (await app.inject({ method: "POST", url, headers, payload: { cardNo: "AB 1234" } }))
        .statusCode,
    ).toBe(409);
    const cardId = added.json().card.id;
    store.events.push({ personId: person.id, cardNo: "AB1234" });
    expect(
      (await app.inject({ method: "DELETE", url: `${url}/${cardId}`, headers })).statusCode,
    ).toBe(200);
    const detail = await app.inject({ method: "GET", url: `/api/persons/${person.id}`, headers });
    expect(detail.json().person.cards[0]).toMatchObject({ id: cardId, active: false });
    expect(store.events).toEqual([{ personId: person.id, cardNo: "AB1234" }]);
    expect(
      (await app.inject({ method: "POST", url, headers, payload: { cardNo: "AB1234" } }))
        .statusCode,
    ).toBe(409);
    await app.close();
  });

  it("enforces viewer read-only access and authenticates reads", async () => {
    const { app, headers } = await setup("VIEWER");
    expect((await app.inject({ method: "GET", url: "/api/persons" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/persons", headers })).statusCode).toBe(
      200,
    );
    const id = uuid();
    for (const [method, url, payload] of [
      ["POST", "/api/persons", { firstName: "A", lastName: "B" }],
      ["PUT", `/api/persons/${id}`, { firstName: "B" }],
      ["DELETE", `/api/persons/${id}`, undefined],
      ["POST", `/api/persons/${id}/cards`, { cardNo: "1234" }],
      ["DELETE", `/api/persons/${id}/cards/${uuid()}`, undefined],
    ] as const) {
      expect((await app.inject({ method, url, headers, payload })).statusCode).toBe(403);
    }
    await app.close();
  });

  it("updates and soft-deletes persons while retaining their cards and history", async () => {
    const { app, headers } = await setup("ADMIN");
    const created = await app.inject({
      method: "POST",
      url: "/api/persons",
      headers,
      payload: { firstName: "Ana", lastName: "Lopez" },
    });
    const person = created.json().person;
    await app.inject({
      method: "POST",
      url: `/api/persons/${person.id}/cards`,
      headers,
      payload: { cardNo: "1234" },
    });
    store.events.push({ personId: person.id });
    const updated = await app.inject({
      method: "PUT",
      url: `/api/persons/${person.id}`,
      headers,
      payload: { firstName: "Maria" },
    });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().person).toMatchObject({
      firstName: "Maria",
      employeeNo: person.employeeNo,
    });
    expect(
      (await app.inject({ method: "DELETE", url: `/api/persons/${person.id}`, headers }))
        .statusCode,
    ).toBe(200);
    const detail = await app.inject({ method: "GET", url: `/api/persons/${person.id}`, headers });
    expect(detail.json().person).toMatchObject({ active: false, cards: [{ cardNo: "1234" }] });
    expect(store.events).toEqual([{ personId: person.id }]);
    await app.close();
  });

  it("rejects invalid bodies, missing records, and cards belonging to another person", async () => {
    const { app, headers } = await setup();
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/persons",
          headers,
          payload: { firstName: " ", lastName: "B" },
        })
      ).statusCode,
    ).toBe(400);
    const a = (
      await app.inject({
        method: "POST",
        url: "/api/persons",
        headers,
        payload: { firstName: "A", lastName: "B" },
      })
    ).json().person;
    const b = (
      await app.inject({
        method: "POST",
        url: "/api/persons",
        headers,
        payload: { firstName: "C", lastName: "D" },
      })
    ).json().person;
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/persons/${a.id}/cards`,
          headers,
          payload: { cardNo: "---" },
        })
      ).statusCode,
    ).toBe(400);
    const card = (
      await app.inject({
        method: "POST",
        url: `/api/persons/${a.id}/cards`,
        headers,
        payload: { cardNo: "1234" },
      })
    ).json().card;
    expect(
      (
        await app.inject({
          method: "DELETE",
          url: `/api/persons/${b.id}/cards/${card.id}`,
          headers,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: "GET", url: `/api/persons/${uuid()}`, headers })).statusCode,
    ).toBe(404);
    await app.close();
  });

  it("returns access rules and summaries without exposing device credentials", async () => {
    const { app, headers } = await setup();
    const created = await app.inject({
      method: "POST",
      url: "/api/persons",
      headers,
      payload: { firstName: "A", lastName: "B" },
    });
    const person = store.persons[0];
    person.accessRules = [
      {
        id: uuid(),
        personId: person.id,
        deviceId: uuid(),
        scheduleId: uuid(),
        enabled: true,
        device: {
          id: uuid(),
          name: "Entrance",
          location: null,
          username: "admin",
          passwordEncrypted: "secret",
        },
        schedule: { id: uuid(), name: "Daily", description: null, windows: [] },
      },
    ];
    for (const url of ["/api/persons", `/api/persons/${created.json().person.id}`]) {
      const response = await app.inject({ method: "GET", url, headers });
      expect(response.statusCode).toBe(200);
      const row = url === "/api/persons" ? response.json().persons[0] : response.json().person;
      expect(row.accessRules).toHaveLength(1);
      expect(row.accessSummary[0].device.name).toBe("Entrance");
      expect(response.body).not.toContain("passwordEncrypted");
      expect(response.body).not.toContain("admin");
    }
    await app.close();
  });

  it("retains configured rules but reports no effective access after deactivation", async () => {
    const { app, headers } = await setup();
    const created = await app.inject({
      method: "POST",
      url: "/api/persons",
      headers,
      payload: { firstName: "A", lastName: "B" },
    });
    const person = store.persons[0];
    const deviceId = uuid();
    const ruleId = uuid();
    person.accessRules = [
      {
        id: ruleId,
        personId: person.id,
        deviceId,
        scheduleId: uuid(),
        enabled: true,
        device: { id: deviceId, name: "Entrance", location: null },
        schedule: { id: uuid(), name: "Daily", description: null, windows: [] },
      },
    ];
    const url = `/api/persons/${created.json().person.id}`;
    const before = await app.inject({ method: "GET", url, headers });
    expect(before.statusCode).toBe(200);
    expect(before.json().person.accessSummary).toHaveLength(1);
    const deleted = await app.inject({ method: "DELETE", url, headers });
    expect(deleted.statusCode).toBe(200);
    const detail = await app.inject({ method: "GET", url, headers });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().person).toMatchObject({
      active: false,
      accessRules: [{ id: ruleId, enabled: true }],
      accessSummary: [],
    });
    const list = await app.inject({ method: "GET", url: "/api/persons", headers });
    expect(list.statusCode).toBe(200);
    expect(list.json().persons[0].accessSummary).toEqual([]);
    await app.close();
  });

  it("does not disclose internal database errors", async () => {
    const { app, headers } = await setup();
    listFailure = new Error("sensitive database details");
    const response = await app.inject({ method: "GET", url: "/api/persons", headers });
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain("sensitive database details");
    await app.close();
  });

  it("pagina y filtra personas por q", async () => {
    const { app, headers } = await setup();
    for (const [firstName, lastName] of [
      ["Ana", "Lopez"],
      ["Ana", "Perez"],
      ["Ana", "Ruiz"],
      ["Ana", "Sosa"],
      ["Beto", "Gomez"],
    ]) {
      const r = await app.inject({
        method: "POST",
        url: "/api/persons",
        headers,
        payload: { firstName, lastName },
      });
      expect(r.statusCode).toBe(201);
    }
    const response = await app.inject({
      method: "GET",
      url: "/api/persons?page=2&pageSize=2&q=Ana",
      headers,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.persons).toHaveLength(2);
    expect(body.meta).toEqual({ page: 2, pageSize: 2, total: 4 });
    expect(body.persons.every((p: any) => p.firstName === "Ana")).toBe(true);

    const first = await app.inject({
      method: "GET",
      url: "/api/persons?page=1&pageSize=2&q=Ana",
      headers,
    });
    expect(first.statusCode).toBe(200);
    expect(first.json().persons).toHaveLength(2);
    expect(first.json().meta).toEqual({ page: 1, pageSize: 2, total: 4 });
    await app.close();
  });

  it("rechaza parámetros de paginación inválidos en personas", async () => {
    const { app, headers } = await setup();
    for (const url of [
      "/api/persons?page=0",
      "/api/persons?pageSize=101",
      "/api/persons?page=-1",
      "/api/persons?pageSize=0",
    ]) {
      const response = await app.inject({ method: "GET", url, headers });
      expect(response.statusCode).toBe(400);
    }
    await app.close();
  });
});

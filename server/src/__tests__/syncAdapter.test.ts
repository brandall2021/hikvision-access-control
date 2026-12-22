import { describe, expect, it, vi } from "vitest";
import {
  applyAccess,
  revokeCard,
  unlinkAccess,
  upsertCard,
  upsertUser,
} from "../integrations/hikvision/hikvisionApi.js";
import type { HikvisionClient } from "../integrations/hikvision/client.js";

describe("unverified ISAPI access adapter", () => {
  it("fails closed without sending device requests for unverified writes", async () => {
    const client = {
      get: vi.fn(),
      post: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
    } as unknown as HikvisionClient;
    const operations = [
      () =>
        upsertUser(client, {
          employeeNo: "EMP1",
          name: "A",
          userType: "normal",
          Valid: { enable: true },
        }),
      () => upsertCard(client, { employeeNo: "EMP1", cardNo: "123", cardType: "normalCard" }),
      () => revokeCard(client, "EMP1", "123"),
      () => applyAccess(client, { employeeNo: "EMP1", windows: [] }),
      () => unlinkAccess(client, "EMP1"),
    ];
    for (const operation of operations) await expect(operation()).rejects.toThrow(/not verified/i);
    expect(client.post).not.toHaveBeenCalled();
    expect(client.put).not.toHaveBeenCalled();
    expect(client.delete).not.toHaveBeenCalled();
  });
});

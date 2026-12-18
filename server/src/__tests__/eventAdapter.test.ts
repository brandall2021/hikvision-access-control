import { describe, expect, it, vi } from "vitest";
import { fetchAcsEvents } from "../integrations/hikvision/hikvisionApi.js";
import type { HikvisionClient } from "../integrations/hikvision/client.js";

describe("provisional ISAPI event search", () => {
  it("fetches all pages within a fixed time window", async () => {
    const post = vi.fn()
      .mockResolvedValueOnce({ AcsEvent: { responseStatusStrg: "MORE", numOfMatches: 1, InfoList: [{ time: "2026-01-01T00:00:00Z", serialNo: 1 }] } })
      .mockResolvedValueOnce({ AcsEvent: { responseStatusStrg: "OK", numOfMatches: 1, InfoList: [{ time: "2026-01-01T00:00:01Z", serialNo: 2 }] } });
    const events = await fetchAcsEvents({ post } as unknown as HikvisionClient, { startTime: new Date("2026-01-01T00:00:00Z"), endTime: new Date("2026-01-01T00:01:00Z"), maxResults: 1 });
    expect(events).toHaveLength(2);
    expect(post.mock.calls[0][0]).toBe("/ISAPI/AccessControl/AcsEvent?format=json");
    expect(post.mock.calls[1][1].AcsEventCond.searchResultPosition).toBe(1);
    expect(post.mock.calls[0][1].AcsEventCond.endTime).toBe("2026-01-01T00:01:00.000Z");
  });

  it("rejects malformed and incomplete pages instead of silently advancing a cursor", async () => {
    const post = vi.fn().mockResolvedValue({ AcsEvent: { responseStatusStrg: "MORE", numOfMatches: 0, InfoList: [] } });
    await expect(fetchAcsEvents({ post } as unknown as HikvisionClient, { startTime: new Date(), endTime: new Date(), maxResults: 10 })).rejects.toThrow();
  });

  it("rejects an OK response that declares more results than returned", async () => {
    const post = vi.fn().mockResolvedValue({ AcsEvent: { responseStatusStrg: "OK", numOfMatches: 1, totalMatches: 3, InfoList: [{ time: "2026-01-01T00:00:00Z" }] } });
    await expect(fetchAcsEvents({ post } as unknown as HikvisionClient, { startTime: new Date(), endTime: new Date(), maxResults: 10 })).rejects.toThrow();
  });
});

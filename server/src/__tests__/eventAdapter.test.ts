import { describe, expect, it, vi } from "vitest";
import { fetchAcsEvents } from "../integrations/hikvision/hikvisionApi.js";
import type { HikvisionClient } from "../integrations/hikvision/client.js";

describe("provisional ISAPI event search", () => {
  it("fetches all pages within a fixed time window", async () => {
    const post = vi
      .fn()
      .mockResolvedValueOnce({
        AcsEvent: {
          responseStatusStrg: "MORE",
          numOfMatches: 1,
          InfoList: [{ time: "2026-01-01T00:00:00Z", serialNo: 1 }],
        },
      })
      .mockResolvedValueOnce({
        AcsEvent: {
          responseStatusStrg: "OK",
          numOfMatches: 1,
          InfoList: [{ time: "2026-01-01T00:00:01Z", serialNo: 2 }],
        },
      });
    const events = await fetchAcsEvents({ post } as unknown as HikvisionClient, {
      startTime: new Date("2026-01-01T00:00:00Z"),
      endTime: new Date("2026-01-01T00:01:00Z"),
      maxResults: 1,
    });
    expect(events.events).toHaveLength(2);
    expect(events.nextPosition).toBeNull();
    expect(post.mock.calls[0][0]).toBe("/ISAPI/AccessControl/AcsEvent?format=json");
    expect(post.mock.calls[1][1].AcsEventCond.searchResultPosition).toBe(1);
    expect(post.mock.calls[0][1].AcsEventCond.endTime).toBe("2026-01-01T00:01:00.000Z");
  });

  it("rejects malformed and incomplete pages instead of silently advancing a cursor", async () => {
    const post = vi.fn().mockResolvedValue({
      AcsEvent: { responseStatusStrg: "MORE", numOfMatches: 0, InfoList: [] },
    });
    await expect(
      fetchAcsEvents({ post } as unknown as HikvisionClient, {
        startTime: new Date(),
        endTime: new Date(),
        maxResults: 10,
      }),
    ).rejects.toThrow();
  });

  it("rejects an OK response that declares more results than returned", async () => {
    const post = vi.fn().mockResolvedValue({
      AcsEvent: {
        responseStatusStrg: "OK",
        numOfMatches: 1,
        totalMatches: 3,
        InfoList: [{ time: "2026-01-01T00:00:00Z" }],
      },
    });
    await expect(
      fetchAcsEvents({ post } as unknown as HikvisionClient, {
        startTime: new Date(),
        endTime: new Date(),
        maxResults: 10,
      }),
    ).rejects.toThrow();
  });

  it("caps a cycle and returns a resumable position for the same fixed search", async () => {
    const post = vi.fn().mockResolvedValue({
      AcsEvent: {
        responseStatusStrg: "MORE",
        numOfMatches: 1,
        InfoList: [{ time: "2026-01-01T00:00:00Z" }],
      },
    });
    const result = await fetchAcsEvents({ post } as unknown as HikvisionClient, {
      startTime: new Date("2026-01-01T00:00:00Z"),
      endTime: new Date("2026-01-01T01:00:00Z"),
      maxResults: 1,
      maxPages: 2,
      searchId: "stable",
      startPosition: 10,
    });
    expect(result.events).toHaveLength(2);
    expect(result.nextPosition).toBe(12);
    expect(post).toHaveBeenCalledTimes(2);
    expect(
      post.mock.calls.map(([, body]) => [
        body.AcsEventCond.searchID,
        body.AcsEventCond.searchResultPosition,
      ]),
    ).toEqual([
      ["stable", 10],
      ["stable", 11],
    ]);
  });

  it("passes malformed individual records through for durable quarantine", async () => {
    const post = vi.fn().mockResolvedValue({
      AcsEvent: { responseStatusStrg: "OK", numOfMatches: 2, InfoList: [null, "bad"] },
    });
    const result = await fetchAcsEvents({ post } as unknown as HikvisionClient, {
      startTime: new Date(),
      endTime: new Date(),
      maxResults: 10,
    });
    expect(result.events).toEqual([null, "bad"]);
  });
});

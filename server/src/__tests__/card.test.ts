import { describe, it, expect } from "vitest";
import { normalizeCardNo } from "../lib/card.js";

describe("normalizeCardNo", () => {
  it("trims and collapses spaces", () => {
    expect(normalizeCardNo("  0012 3456  ")).toBe("00123456");
  });
  it("uppercases hex-like input", () => {
    expect(normalizeCardNo("ab:cd:ef")).toBe("ABCDEF");
  });
  it("rejects empty", () => {
    expect(() => normalizeCardNo("   ")).toThrow();
  });
});

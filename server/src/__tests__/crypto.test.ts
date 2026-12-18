import { describe, it, expect } from "vitest";
import { encryptSecret, decryptSecret } from "../lib/crypto.js";

describe("secret crypto", () => {
  it("round-trips", () => {
    const enc = encryptSecret("device-pass", "test-secret-1234567890");
    expect(enc).not.toContain("device-pass");
    expect(decryptSecret(enc, "test-secret-1234567890")).toBe("device-pass");
  });
});

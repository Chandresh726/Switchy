import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("local secret encryption", () => {
  let tempRoot: string;

  beforeEach(() => {
    vi.resetModules();
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "switchy-encryption-"));
    vi.stubEnv("SWITCHY_HOME", tempRoot);
    vi.stubEnv("NODE_ENV", "development");
  });

  afterEach(() => {
    vi.doUnmock("crypto");
    vi.unstubAllEnvs();
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it("preserves ciphertext format and API interoperability across cold loads while rejecting tampered data", async () => {
    const first = await import("@/lib/encryption");
    const apiKey = "sk-test-secret-123";
    const genericSecret = "oauth-refresh-token-456";

    const apiKeyCiphertext = first.encryptApiKey(apiKey);
    const secretCiphertext = first.encryptSecret(genericSecret);

    expect(apiKeyCiphertext.split(":")).toHaveLength(4);
    expect(apiKeyCiphertext).not.toContain(apiKey);
    expect(secretCiphertext.split(":")).toHaveLength(4);
    expect(secretCiphertext).not.toContain(genericSecret);

    expect(first.decryptApiKey(apiKeyCiphertext)).toBe(apiKey);
    expect(first.decryptSecret(apiKeyCiphertext)).toBe(apiKey);
    expect(first.decryptSecret(secretCiphertext)).toBe(genericSecret);
    expect(first.decryptApiKey(secretCiphertext)).toBe(genericSecret);

    // Verify a cold process with the same encryption.secret decrypts existing ciphertexts.
    vi.resetModules();
    const second = await import("@/lib/encryption");
    expect(second.decryptApiKey(apiKeyCiphertext)).toBe(apiKey);
    expect(second.decryptSecret(secretCiphertext)).toBe(genericSecret);

    const parts = apiKeyCiphertext.split(":");
    const tampered = [parts[0], parts[1], parts[2], Buffer.from("tampered").toString("base64")].join(":");
    expect(() => second.decryptApiKey(tampered)).toThrow("Failed to decrypt API key");
    expect(second.decryptApiKey(apiKeyCiphertext)).toBe(apiKey);
  });

  it("reuses cached derived keys and evicts oldest entries past the 128-key bound", async () => {
    const actualCrypto = await vi.importActual<typeof import("crypto")>("crypto");
    const scryptSpy = vi.fn((secret: string | Buffer, salt: string | Buffer, keylen: number) =>
      actualCrypto.createHash("sha256").update(String(secret)).update(salt).digest().subarray(0, keylen)
    );
    vi.doMock("crypto", () => ({
      ...actualCrypto,
      scryptSync: scryptSpy,
    }));

    const encryption = await import("@/lib/encryption");
    const oldest = encryption.encryptSecret("secret-0");
    expect(scryptSpy).toHaveBeenCalledTimes(1);

    // Repeated decrypts reuse the cached derived key without invoking scryptSync again.
    expect(encryption.decryptSecret(oldest)).toBe("secret-0");
    expect(encryption.decryptSecret(oldest)).toBe("secret-0");
    expect(scryptSpy).toHaveBeenCalledTimes(1);

    // Filling 128 newer unique salts evicts the oldest entry.
    let newest = oldest;
    for (let i = 1; i <= 128; i += 1) {
      newest = encryption.encryptSecret(`secret-${i}`);
    }
    expect(scryptSpy).toHaveBeenCalledTimes(129);

    expect(encryption.decryptSecret(newest)).toBe("secret-128");
    expect(scryptSpy).toHaveBeenCalledTimes(129);

    expect(encryption.decryptSecret(oldest)).toBe("secret-0");
    expect(scryptSpy).toHaveBeenCalledTimes(130);
  });
});

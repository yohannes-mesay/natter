import { beforeEach, describe, expect, it } from "vitest";
import { DecryptionError, KeyUnavailableError, decryptNote, encryptNote, sealKeyCheck, verifyKeyCheck } from "@/server/crypto";
import { resetEnvForTests } from "@/server/env";
import { buildPayload } from "@/lib/note";
import { b64, useTestEnv } from "../helpers";

const ctx = { userId: "11111111-1111-4111-8111-111111111111", noteId: "22222222-2222-4222-8222-222222222222" };
const SECRET = "my-very-private-reflection-MARKER-7f3a";
const payload = () => buildPayload(`Morning pages\n${SECRET}\n#reflection`);

describe("note encryption", () => {
  beforeEach(() => useTestEnv());

  it("round-trips a page", () => {
    const { ciphertext, keyVersion } = encryptNote(payload(), ctx);
    expect(decryptNote(ciphertext, keyVersion, ctx)).toEqual(payload());
  });

  it("never contains the plaintext, and uses a fresh nonce every time", () => {
    const a = encryptNote(payload(), ctx).ciphertext;
    const b = encryptNote(payload(), ctx).ciphertext;
    expect(a.includes(Buffer.from(SECRET))).toBe(false);
    expect(a.toString("latin1")).not.toContain("reflection");
    expect(a.equals(b)).toBe(false);
  });

  it("rejects a flipped bit anywhere in the stored value", () => {
    const { ciphertext, keyVersion } = encryptNote(payload(), ctx);
    for (const index of [0, 1, 12, 13, Math.floor(ciphertext.length / 2), ciphertext.length - 1]) {
      const tampered = Buffer.from(ciphertext);
      tampered[index] = tampered[index]! ^ 0x01;
      expect(() => decryptNote(tampered, keyVersion, ctx), `byte ${index}`).toThrow(DecryptionError);
    }
  });

  it("rejects a ciphertext moved to another note or another user", () => {
    const { ciphertext, keyVersion } = encryptNote(payload(), ctx);
    expect(() => decryptNote(ciphertext, keyVersion, { ...ctx, noteId: "33333333-3333-4333-8333-333333333333" })).toThrow(DecryptionError);
    expect(() => decryptNote(ciphertext, keyVersion, { ...ctx, userId: "44444444-4444-4444-8444-444444444444" })).toThrow(DecryptionError);
  });

  it("rejects truncated or empty data", () => {
    const { ciphertext, keyVersion } = encryptNote(payload(), ctx);
    expect(() => decryptNote(ciphertext.subarray(0, 20), keyVersion, ctx)).toThrow(DecryptionError);
    expect(() => decryptNote(Buffer.alloc(0), keyVersion, ctx)).toThrow(DecryptionError);
  });

  it("cannot be relabelled with a different key version", () => {
    const { ciphertext } = encryptNote(payload(), ctx); // encrypted under key 1
    expect(() => decryptNote(ciphertext, 2, ctx)).toThrow(DecryptionError);
  });

  it("keeps old notes readable after the active key moves on (rotation)", () => {
    const old = encryptNote(payload(), ctx);
    expect(old.keyVersion).toBe(1);
    process.env.NOTES_KEY_ACTIVE = "2";
    resetEnvForTests();
    const fresh = encryptNote(payload(), ctx);
    expect(fresh.keyVersion).toBe(2);
    expect(decryptNote(old.ciphertext, 1, ctx)).toEqual(payload());
    expect(decryptNote(fresh.ciphertext, 2, ctx)).toEqual(payload());
  });

  it("fails clearly when the key version is missing from the key ring", () => {
    const { ciphertext } = encryptNote(payload(), ctx);
    expect(() => decryptNote(ciphertext, 9, ctx)).toThrow(KeyUnavailableError);
  });

  it("cannot be read with a different master key", () => {
    const { ciphertext, keyVersion } = encryptNote(payload(), ctx);
    useTestEnv({ NOTES_KEYS: JSON.stringify({ "1": b64() }) });
    expect(() => decryptNote(ciphertext, keyVersion, ctx)).toThrow(DecryptionError);
  });
});

describe("key check canary", () => {
  beforeEach(() => useTestEnv());

  it("verifies with the right key and fails with a wrong one", () => {
    const { value, keyVersion } = sealKeyCheck();
    expect(verifyKeyCheck(value, keyVersion)).toBe(true);
    useTestEnv({ NOTES_KEYS: JSON.stringify({ "1": b64() }) });
    expect(verifyKeyCheck(value, keyVersion)).toBe(false);
  });
});

describe("configuration validation", () => {
  it("refuses weak or inconsistent key settings", async () => {
    const { getEnv } = await import("@/server/env");
    useTestEnv({ NOTES_KEYS: JSON.stringify({ "1": "c2hvcnQ=" }) }); // 5 bytes
    expect(() => getEnv()).toThrow(/at least 32 bytes/);
    useTestEnv({ NOTES_KEYS: JSON.stringify({ "1": b64() }), NOTES_KEY_ACTIVE: "3" });
    expect(() => getEnv()).toThrow(/NOTES_KEY_ACTIVE=3/);
    useTestEnv({ SETUP_TOKEN: "short" });
    expect(() => getEnv()).toThrow(/SETUP_TOKEN/);
  });
});

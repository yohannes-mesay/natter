import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import type { InkItem } from "@/lib/ink";
import type { NotePayload } from "@/lib/note";
import { getEnv } from "./env";

/**
 * Envelope encryption for notes, done on the server before anything reaches the database.
 *
 *   master key (env, version N)  --HKDF-->  subkey for "notes-v1"
 *   page  = AES-256-GCM(subkey, random 96-bit nonce, plaintext JSON, AAD)
 *   AAD   = natter|v1|<userId>|<noteId>|<keyVersion>
 *
 * Binding the user id, note id and key version into the AAD means a ciphertext copied to a
 * different row or user, or relabelled with another key version, fails authentication.
 * Stored layout: [format byte 0x01][12-byte nonce][ciphertext][16-byte GCM tag].
 */

const FORMAT_V1 = 0x01;
const NONCE_LEN = 12;
const TAG_LEN = 16;
const KEY_CHECK_PLAINTEXT = "natter-key-check-v1";

// Derived subkeys are cached per master-key buffer, so a changed key ring can never be
// answered with a stale derived key.
const subkeyCache = new WeakMap<Buffer, Map<string, Buffer>>();

function subkey(version: number, purpose: string): Buffer {
  const master = getEnv().keyRing.get(version);
  if (!master) throw new KeyUnavailableError(version);
  let perMaster = subkeyCache.get(master);
  if (!perMaster) subkeyCache.set(master, (perMaster = new Map()));
  let key = perMaster.get(purpose);
  if (!key) {
    key = Buffer.from(hkdfSync("sha256", master, Buffer.from("natter"), Buffer.from(purpose), 32));
    perMaster.set(purpose, key);
  }
  return key;
}

/** Is this key version in NOTES_KEYS at all? (Different from "the key is wrong".) */
export function keyVersionAvailable(version: number): boolean {
  try {
    subkey(version, "notes-v1");
    return true;
  } catch {
    return false;
  }
}

export class KeyUnavailableError extends Error {
  constructor(version: number) {
    super(`Encryption key version ${version} is not in NOTES_KEYS`);
    this.name = "KeyUnavailableError";
  }
}

export class DecryptionError extends Error {
  constructor() {
    super("Could not decrypt: wrong key, or the data was changed");
    this.name = "DecryptionError";
  }
}

export function seal(plaintext: Buffer, aad: string, version: number, purpose = "notes-v1"): Buffer {
  const nonce = randomBytes(NONCE_LEN);
  const cipher = createCipheriv("aes-256-gcm", subkey(version, purpose), nonce, { authTagLength: TAG_LEN });
  cipher.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([Buffer.from([FORMAT_V1]), nonce, ct, cipher.getAuthTag()]);
}

export function open(sealed: Buffer, aad: string, version: number, purpose = "notes-v1"): Buffer {
  if (sealed.length < 1 + NONCE_LEN + TAG_LEN || sealed[0] !== FORMAT_V1) throw new DecryptionError();
  const nonce = sealed.subarray(1, 1 + NONCE_LEN);
  const tag = sealed.subarray(sealed.length - TAG_LEN);
  const ct = sealed.subarray(1 + NONCE_LEN, sealed.length - TAG_LEN);
  try {
    const decipher = createDecipheriv("aes-256-gcm", subkey(version, purpose), nonce, { authTagLength: TAG_LEN });
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  } catch (e) {
    if (e instanceof KeyUnavailableError) throw e;
    throw new DecryptionError();
  }
}

const noteAad = (userId: string, noteId: string, version: number) => `natter|v1|${userId}|${noteId}|${version}`;

export interface NoteContext {
  userId: string;
  noteId: string;
}

export function encryptNote(payload: NotePayload, ctx: NoteContext): { ciphertext: Buffer; keyVersion: number } {
  const keyVersion = getEnv().NOTES_KEY_ACTIVE;
  const ciphertext = seal(Buffer.from(JSON.stringify(payload), "utf8"), noteAad(ctx.userId, ctx.noteId, keyVersion), keyVersion);
  return { ciphertext, keyVersion };
}

export function decryptNote(ciphertext: Buffer, keyVersion: number, ctx: NoteContext): NotePayload {
  const plain = open(ciphertext, noteAad(ctx.userId, ctx.noteId, keyVersion), keyVersion);
  return JSON.parse(plain.toString("utf8")) as NotePayload;
}

/** Drawing id → its content. Sealed separately from the words, and bound to the same page. */
export type StoredDrawings = Record<string, { rev: string; items: InkItem[] }>;

const drawingsAad = (userId: string, noteId: string, version: number) => `${noteAad(userId, noteId, version)}|drawings`;

export function encryptDrawings(drawings: StoredDrawings, ctx: NoteContext): { ciphertext: Buffer; keyVersion: number } {
  const keyVersion = getEnv().NOTES_KEY_ACTIVE;
  const ciphertext = seal(Buffer.from(JSON.stringify(drawings), "utf8"), drawingsAad(ctx.userId, ctx.noteId, keyVersion), keyVersion);
  return { ciphertext, keyVersion };
}

export function decryptDrawings(ciphertext: Buffer, keyVersion: number, ctx: NoteContext): StoredDrawings {
  const plain = open(ciphertext, drawingsAad(ctx.userId, ctx.noteId, keyVersion), keyVersion);
  return JSON.parse(plain.toString("utf8")) as StoredDrawings;
}

// ---- key check: a canary that proves the configured key is the one the data was written with ----

export function sealKeyCheck(): { value: Buffer; keyVersion: number } {
  const keyVersion = getEnv().NOTES_KEY_ACTIVE;
  return {
    value: seal(Buffer.from(KEY_CHECK_PLAINTEXT), `natter|v1|meta|key_check|${keyVersion}`, keyVersion, "meta-v1"),
    keyVersion,
  };
}

export function verifyKeyCheck(value: Buffer, keyVersion: number): boolean {
  try {
    const plain = open(value, `natter|v1|meta|key_check|${keyVersion}`, keyVersion, "meta-v1");
    return plain.toString("utf8") === KEY_CHECK_PLAINTEXT;
  } catch {
    return false;
  }
}

// ---- small helpers shared by auth code ----

export const sha256Hex = (value: string): string => createHash("sha256").update(value).digest("hex");

/** A 32-byte key derived from the server pepper, domain-separated by purpose. */
export function pepperKey(purpose: string): Buffer {
  return createHmac("sha256", getEnv().pepper).update(`natter:${purpose}`).digest();
}

/** HMAC keyed with the server pepper and domain-separated by purpose. */
export function pepperedHmac(purpose: string, value: string): string {
  return createHmac("sha256", pepperKey(purpose)).update(value).digest("hex");
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

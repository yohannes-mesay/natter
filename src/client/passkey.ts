import {
  browserSupportsWebAuthn,
  platformAuthenticatorIsAvailable,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
} from "@simplewebauthn/browser";
import { api } from "./api";

/**
 * Fingerprint unlock, browser side. The phone checks your finger (or face, or screen lock) itself;
 * Natter only ever receives a signature that proves it happened.
 */

/** True when this browser can use the phone's own sensor. */
export async function fingerprintSupported(): Promise<boolean> {
  try {
    return browserSupportsWebAuthn() && (await platformAuthenticatorIsAvailable());
  } catch {
    return false;
  }
}

export interface Passkey {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export function deviceName(): string {
  const ua = navigator.userAgent;
  if (/Android/i.test(ua)) return "Android phone";
  if (/iPhone|iPad/i.test(ua)) return "iPhone";
  return "This computer";
}

export async function addFingerprint(password: string): Promise<void> {
  const optionsJSON = await api<PublicKeyCredentialCreationOptionsJSON>("POST", "/api/passkeys/register/options", {
    body: { password },
    activity: true,
  });
  const response = await startRegistration({ optionsJSON });
  await api("POST", "/api/passkeys/register/verify", { body: { response, label: deviceName() }, activity: true });
}

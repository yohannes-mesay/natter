import type { RegistrationResponseJSON } from "@simplewebauthn/server";
import { z } from "zod";
import { readJson, route } from "@/server/http";
import { finishRegistration } from "@/server/passkeys";

const body = z.object({
  response: z.looseObject({ id: z.string().max(1024), rawId: z.string().max(1024), type: z.literal("public-key"), response: z.looseObject({}) }),
  label: z.string().max(60).default("This device"),
});

export const POST = route("unlocked", async ({ req, db, auth }) => {
  const { response, label } = await readJson(req, body);
  await finishRegistration(db, auth!, response as unknown as RegistrationResponseJSON, label);
  return { ok: true };
});

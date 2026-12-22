import { redirect } from "next/navigation";
import { SetupForm } from "@/components/AuthForms";
import { NotMigrated } from "@/components/NotMigrated";
import { authGate } from "@/server/current";
import { getEnv } from "@/server/env";

export default async function SetupPage() {
  const gate = await authGate();
  if (gate.status === "not_migrated") return <NotMigrated />;
  if (gate.status === "signed_in") redirect("/");
  if (gate.status === "needs_login") redirect("/login");
  return <SetupForm pinMaxAttempts={getEnv().PIN_MAX_ATTEMPTS} keyVersion={getEnv().NOTES_KEY_ACTIVE} />;
}

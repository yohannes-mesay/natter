import { redirect } from "next/navigation";
import { RecoverForm } from "@/components/AuthForms";
import { NotMigrated } from "@/components/NotMigrated";
import { authGate } from "@/server/current";

export default async function RecoverPage() {
  const gate = await authGate();
  if (gate.status === "not_migrated") return <NotMigrated />;
  if (gate.status === "signed_in") redirect("/");
  if (gate.status === "needs_setup") redirect("/setup");
  return <RecoverForm />;
}

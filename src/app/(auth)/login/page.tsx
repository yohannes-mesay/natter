import { redirect } from "next/navigation";
import { LoginForm } from "@/components/AuthForms";
import { NotMigrated } from "@/components/NotMigrated";
import { authGate } from "@/server/current";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ reason?: string }> }) {
  const gate = await authGate();
  if (gate.status === "not_migrated") return <NotMigrated />;
  if (gate.status === "signed_in") redirect("/");
  if (gate.status === "needs_setup") redirect("/setup");
  const { reason } = await searchParams;
  return <LoginForm reason={reason === "pin" ? "pin" : undefined} />;
}

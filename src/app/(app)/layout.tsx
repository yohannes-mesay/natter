import { redirect } from "next/navigation";
import { SessionProvider } from "@/client/SessionProvider";
import { NotMigrated } from "@/components/NotMigrated";
import { authGate } from "@/server/current";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const gate = await authGate();
  if (gate.status === "not_migrated") return <NotMigrated />;
  if (gate.status === "needs_setup") redirect("/setup");
  if (gate.status === "needs_login") redirect("/login");
  if (gate.status !== "signed_in") return null;
  return <SessionProvider initial={gate.state}>{children}</SessionProvider>;
}

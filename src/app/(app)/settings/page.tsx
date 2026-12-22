import { SettingsView } from "@/components/SettingsView";
import { getEnv } from "@/server/env";

export default function SettingsPage() {
  return <SettingsView pinMaxAttempts={getEnv().PIN_MAX_ATTEMPTS} />;
}

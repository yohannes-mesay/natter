import { route } from "@/server/http";
import { listSessions } from "@/server/session";

/** Every device that is currently signed in. */
export const GET = route("unlocked", async ({ db, auth }) => {
  const rows = await listSessions(db, auth!.user.id);
  return {
    devices: rows.map((r) => ({
      id: r.id,
      label: r.deviceLabel,
      signedInAt: r.createdAt.toISOString(),
      lastSeenAt: r.lastSeenAt.toISOString(),
      current: r.id === auth!.session.id,
    })),
  };
});

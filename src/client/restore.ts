import { buildPayload } from "@/lib/note";
import { ApiFailure, api } from "./api";

export interface RestoreReport {
  created: number;
  /** Already in the notebook; left exactly as they were. */
  existing: number;
  /** Entries in the file that weren't pages. */
  skipped: number;
  failed: number;
  /** Set when it had to stop early (locked or signed out). */
  stoppedBecause?: "locked" | "signed_out";
}

type Raw = { id?: unknown; createdAt?: unknown; updatedAt?: unknown; payload?: { body?: unknown; kind?: unknown; source?: unknown; blocks?: unknown } | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Reads a Natter JSON export and puts its pages back, one request each, keeping their original dates. */
export async function restoreFromBackup(text: string, onProgress: (done: number, total: number) => void): Promise<RestoreReport> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("That file isn't a Natter backup (it isn't valid JSON).");
  }
  const list: unknown = Array.isArray(data) ? data : (data as { notes?: unknown })?.notes;
  if (!Array.isArray(list)) throw new Error("That file isn't a Natter backup (no pages found in it).");

  const report: RestoreReport = { created: 0, existing: 0, skipped: 0, failed: 0 };
  for (const [i, item] of (list as Raw[]).entries()) {
    onProgress(i, list.length);
    const body = item?.payload?.body;
    if (typeof item?.id !== "string" || !UUID.test(item.id) || typeof body !== "string" || !body.trim()) {
      report.skipped++;
      continue;
    }
    const created = typeof item.createdAt === "string" && !Number.isNaN(Date.parse(item.createdAt)) ? new Date(item.createdAt).toISOString() : new Date().toISOString();
    const updated = typeof item.updatedAt === "string" && !Number.isNaN(Date.parse(item.updatedAt)) ? new Date(item.updatedAt).toISOString() : created;
    const src = item.payload!.source as { url?: string; title?: string } | undefined;
    const payload = buildPayload(body, {
      kind: item.payload!.kind === "reading" ? "reading" : "note",
      ...(src && typeof src === "object" ? { source: src } : {}),
      ...(Array.isArray(item.payload!.blocks) ? { blocks: item.payload!.blocks } : {}),
    });
    try {
      const r = await api<{ status: "created" | "exists" }>("POST", "/api/import", { body: { id: item.id, payload, createdAt: created, updatedAt: updated }, activity: true });
      if (r.status === "created") report.created++;
      else report.existing++;
    } catch (e) {
      if (e instanceof ApiFailure && e.status === 423) return { ...report, stoppedBecause: "locked" };
      if (e instanceof ApiFailure && e.status === 401) return { ...report, stoppedBecause: "signed_out" };
      report.failed++;
    }
  }
  onProgress(list.length, list.length);
  return report;
}

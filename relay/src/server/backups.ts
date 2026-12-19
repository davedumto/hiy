/**
 * Keeps a few recent copies of the database next to it, so a volume that goes wrong can be restored (docs/ops/hosting.md).
 * The copies hold public data only. Each is taken with SQLite's online backup, so it is consistent while the relay runs.
 */
import { mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

export interface Backupable {
  backupTo(path: string): Promise<void>;
}

const NAME = /^relay-(\d{14})\.sqlite$/;

function stamp(ms: number): string {
  return new Date(ms).toISOString().replace(/\D/g, "").slice(0, 14);
}

/** Takes one backup into `dir` and deletes all but the newest `keep`. Returns the file's name. A failed backup leaves the older ones alone. */
export async function takeBackup(store: Backupable, dir: string, keep: number, now: number): Promise<string> {
  mkdirSync(dir, { recursive: true });
  const name = `relay-${stamp(now)}.sqlite`;
  const partial = join(dir, `${name}.partial`);
  try {
    await store.backupTo(partial);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
  renameSync(partial, join(dir, name)); // a half-written file never has a backup's name
  const all = readdirSync(dir).filter((f) => NAME.test(f)).sort();
  for (const old of all.slice(0, Math.max(0, all.length - Math.max(1, keep)))) rmSync(join(dir, old), { force: true });
  return name;
}

/** Backs up now and then every `everyHours`. Returns a function that stops it. Does nothing when `everyHours` is 0. */
export function startBackups(
  store: Backupable, dir: string, keep: number, everyHours: number, log: (message: string, detail?: object) => void,
): () => void {
  if (everyHours <= 0) return () => undefined;
  const run = (): void => {
    takeBackup(store, dir, keep, Date.now()).then((name) => log("database backed up", { name }), (error: unknown) => log("database backup failed", { error: String(error) }));
  };
  run();
  const timer = setInterval(run, everyHours * 3_600_000);
  timer.unref();
  return () => clearInterval(timer);
}

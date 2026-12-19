import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { takeBackup } from "./backups.js";
import { Store } from "./store.js";

const fake = (fail = false) => ({ backupTo: async (path: string) => { if (fail) throw new Error("disk full"); writeFileSync(path, "x"); } });
const dir = (): string => mkdtempSync(join(tmpdir(), "hiy-backups-"));
const at = (iso: string): number => Date.parse(iso);

describe("database backups", () => {
  it("keeps the newest few and deletes the rest", async () => {
    const d = dir();
    for (const day of ["01", "02", "03", "04", "05"]) await takeBackup(fake(), d, 3, at(`2026-12-${day}T10:00:00Z`));
    assert.deepEqual(readdirSync(d).sort(), ["relay-20261203100000.sqlite", "relay-20261204100000.sqlite", "relay-20261205100000.sqlite"]);
  });

  it("a failed backup leaves the old ones and no half-written file", async () => {
    const d = dir();
    await takeBackup(fake(), d, 3, at("2026-12-01T10:00:00Z"));
    await assert.rejects(takeBackup(fake(true), d, 3, at("2026-12-02T10:00:00Z")), /disk full/);
    assert.deepEqual(readdirSync(d), ["relay-20261201100000.sqlite"]);
  });

  it("always keeps at least one, whatever keep says", async () => {
    const d = dir();
    await takeBackup(fake(), d, 0, at("2026-12-01T10:00:00Z"));
    await takeBackup(fake(), d, 0, at("2026-12-02T10:00:00Z"));
    assert.deepEqual(readdirSync(d), ["relay-20261202100000.sqlite"]);
  });

  it("makes the folder when it is not there yet and does not touch other files", async () => {
    const d = join(dir(), "deeper", "backups");
    await takeBackup(fake(), d, 1, at("2026-12-01T10:00:00Z"));
    writeFileSync(join(d, "notes.txt"), "keep me");
    await takeBackup(fake(), d, 1, at("2026-12-02T10:00:00Z"));
    assert.ok(existsSync(join(d, "notes.txt")));
  });

  it("a real database is copied whole and opens again", async () => {
    const d = dir();
    const store = new Store(join(d, "live.sqlite"));
    const name = await takeBackup(store, join(d, "b"), 3, at("2026-12-01T10:00:00Z"));
    const copy = new Store(join(d, "b", name));
    copy.close();
    store.close();
  });
});

/** Test-only: the shared API samples in docs/vectors/relay-v1/. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export interface Fixture {
  description: string;
  request: Record<string, unknown> | null;
  response: Record<string, unknown>;
}

export function fixture(name: string): Fixture {
  const path = fileURLToPath(new URL(`../../../../docs/vectors/relay-v1/${name}.json`, import.meta.url));
  return JSON.parse(readFileSync(path, "utf8")) as Fixture;
}

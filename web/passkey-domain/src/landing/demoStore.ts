/** The one demo the page's pieces share: the form, the tabs, the phone and the Mac all read and change this. Created on first use in the browser. */
import { browserDeps, createDemo, type Demo } from "./demo.ts";

let current: Demo | undefined;

export function getDemo(): Demo {
  current ??= createDemo(browserDeps());
  return current;
}

/** Stops the demo's timers and forgets it, so the next visit to the page starts fresh. */
export function resetDemo(): void {
  current?.dispose();
  current = undefined;
}

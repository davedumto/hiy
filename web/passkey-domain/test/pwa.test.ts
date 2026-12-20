import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { runInNewContext } from "node:vm";
import { RELAY_URL } from "../src/wallet/config.ts";
import { webRoot } from "./helpers.ts";

const read = (p: string): string => readFileSync(resolve(webRoot, p), "utf8");
const manifest = JSON.parse(read("public/manifest.webmanifest")) as Record<string, any>;

describe("the manifest", () => {
  it("makes Hiy installable: a name, a start page inside the scope, standalone, dark colours like the app", () => {
    assert.equal(manifest.name, "Hiy");
    assert.equal(manifest.start_url, "/app");
    assert.equal(manifest.scope, "/");
    assert.equal(manifest.display, "standalone");
    assert.equal(manifest.background_color, "#1C1C1E");
    assert.equal(manifest.theme_color, "#1C1C1E");
    assert.ok(manifest.start_url.startsWith(manifest.scope));
  });
  it("has real icon files of the sizes it claims, including a maskable one", () => {
    const purposes = manifest.icons.map((i: any) => i.purpose);
    assert.ok(purposes.includes("maskable") && purposes.includes("any"));
    for (const icon of manifest.icons) {
      const png = readFileSync(resolve(webRoot, "public" + icon.src));
      assert.equal(png.subarray(1, 4).toString(), "PNG");
      const [w, h] = icon.sizes.split("x").map(Number);
      assert.equal(png.readUInt32BE(16), w, icon.src);
      assert.equal(png.readUInt32BE(20), h, icon.src);
    }
    assert.ok(manifest.icons.some((i: any) => i.sizes === "192x192") && manifest.icons.some((i: any) => i.sizes === "512x512"));
  });
  it("the page links the manifest and the touch icon", async () => {
    const { metadata } = await import("../src/lib/metadata.ts");
    assert.equal(metadata.manifest, "/manifest.webmanifest");
    assert.deepEqual((metadata.icons as any).apple, "/apple-touch-icon.png");
    assert.ok(readFileSync(resolve(webRoot, "public/apple-touch-icon.png")).length > 100);
  });
  it("vercel serves the worker uncached and the manifest with its own type", () => {
    const cfg = JSON.parse(read("vercel.json")) as { headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }> };
    const of = (source: string) => Object.fromEntries(cfg.headers.find((h) => h.source === source)!.headers.map((h) => [h.key, h.value]));
    assert.equal(of("/sw.js")["Cache-Control"], "no-cache");
    assert.equal(of("/manifest.webmanifest")["Content-Type"], "application/manifest+json");
  });
});

describe("the site's policy matches the app", () => {
  const cfg = JSON.parse(read("vercel.json")) as { rewrites: Array<{ source: string; destination: string }>; headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }> };
  const csp = cfg.headers.find((h) => h.source === "/(.*)")!.headers.find((h) => h.key === "Content-Security-Policy")!.value;
  it("lets the page talk to the relay it is built to use, and to no other site (blob: is the page's own in-memory files: the 3D models' textures)", () => {
    const connect = /connect-src ([^;]*)/.exec(csp)![1]!.split(" ");
    assert.deepEqual(connect.sort(), ["'self'", "blob:", RELAY_URL].sort());
  });
  it("allows no worker from anywhere but the site itself", () => {
    assert.equal(/worker-src/.test(csp) || /default-src 'self'/.test(csp), true);
    assert.equal(/worker-src[^;]*\*/.test(csp), false);
  });
  it("serves the self-check page at its plain address", () => {
    assert.equal(cfg.rewrites.find((r) => r.source === "/selfcheck")?.destination, "/selfcheck.html");
  });
  it("keeps passkeys allowed for this site only", () => {
    const policy = cfg.headers.find((h) => h.source === "/(.*)")!.headers.find((h) => h.key === "Permissions-Policy")!.value;
    assert.match(policy, /publickey-credentials-get=\(self\)/);
    assert.match(policy, /publickey-credentials-create=\(self\)/);
  });
});

// --- the worker, run in a sandbox with a fake cache and a fake network -------------------------------------------
type Handler = (event: any) => void;

function worker(opts: { online?: boolean; status?: number } = {}) {
  const handlers: Record<string, Handler> = {};
  const stores = new Map<string, Map<string, Response>>();
  const network: string[] = [];
  let online = opts.online ?? true;
  const key = (r: Request | string): string => (typeof r === "string" ? new URL(r, "https://hiy.test").href : r.url);
  const caches = {
    async open(name: string) {
      if (!stores.has(name)) stores.set(name, new Map());
      const s = stores.get(name)!;
      return {
        async addAll(urls: string[]) { for (const u of urls) s.set(key(u), new Response("kept " + u)); },
        async put(r: Request | string, res: Response) { s.set(key(r), res); },
      };
    },
    async match(r: Request | string) {
      for (const s of stores.values()) { const hit = s.get(key(r)); if (hit) return hit.clone(); }
      return undefined;
    },
    async keys() { return [...stores.keys()]; },
    async delete(name: string) { return stores.delete(name); },
  };
  const self = { addEventListener: (type: string, fn: Handler) => { handlers[type] = fn; }, location: { origin: "https://hiy.test" }, skipWaiting: async () => undefined, clients: { claim: async () => undefined } };
  const fetchFn = async (request: Request): Promise<Response> => {
    network.push(request.url);
    if (!online) throw new TypeError("offline");
    return new Response("fresh " + request.url, { status: opts.status ?? 200 });
  };
  runInNewContext(read("public/sw.js"), { self, caches, fetch: fetchFn, URL, Response, Promise });
  const dispatch = async (request: Request): Promise<Response | "passed"> => {
    let answer: Promise<Response> | undefined;
    const waits: Promise<unknown>[] = [];
    handlers["fetch"]!({ request, respondWith: (p: Promise<Response>) => { answer = p; }, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    if (!answer) return "passed";
    const res = await answer;
    await Promise.all(waits);
    return res;
  };
  const nav = (path: string): Request => { const r = new Request("https://hiy.test" + path); Object.defineProperty(r, "mode", { value: "navigate" }); return r; };
  return { handlers, stores, network, dispatch, nav, setOnline: (v: boolean) => { online = v; }, caches };
}

describe("the service worker", () => {
  it("installs the app's own pages and takes over at once", async () => {
    const w = worker();
    const waits: Promise<unknown>[] = [];
    w.handlers["install"]!({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
    assert.ok(w.stores.get("hiy-shell-v1")!.has("https://hiy.test/app"));
  });

  it("the app page comes from the network when there is one, and from the kept copy when there is not", async () => {
    const w = worker();
    const online = await w.dispatch(w.nav("/app"));
    assert.equal(await (online as Response).text(), "fresh https://hiy.test/app");
    w.setOnline(false);
    const offline = await w.dispatch(w.nav("/app"));
    assert.equal(await (offline as Response).text(), "fresh https://hiy.test/app", "the copy made on the last good visit");
    const deep = await w.dispatch(w.nav("/app/anything"));
    assert.equal((deep as Response).ok, true);
  });

  it("with no kept copy and no connection the page fails like any offline site (it does not invent one)", async () => {
    const w = worker({ online: false });
    const res = (await w.dispatch(w.nav("/app"))) as Response;
    assert.equal(res.type, "error");
  });

  it("an error page is shown but never kept as the app", async () => {
    const failing = worker({ status: 500 });
    const res = (await failing.dispatch(failing.nav("/app"))) as Response;
    assert.equal(res.status, 500);
    assert.equal(failing.stores.get("hiy-shell-v1")?.size ?? 0, 0);
    const script = (await failing.dispatch(new Request("https://hiy.test/_next/static/a.js"))) as Response;
    assert.equal(script.status, 500);
    assert.equal(failing.stores.get("hiy-assets-v1")?.size ?? 0, 0);
  });

  it("fingerprinted scripts are kept after one use and then come from the cache", async () => {
    const w = worker();
    const url = "/_next/static/chunks/app-123.js";
    await w.dispatch(new Request("https://hiy.test" + url));
    w.setOnline(false);
    const second = (await w.dispatch(new Request("https://hiy.test" + url))) as Response;
    assert.equal(await second.text(), "fresh https://hiy.test" + url);
    assert.equal(w.network.filter((u) => u.endsWith(url)).length, 1);
  });

  it("anything that is not a GET to this site goes straight through, untouched: the relay, other sites, posts, the landing page", async () => {
    const w = worker();
    const passed = [
      new Request("https://relay-production-46f25af5.up.railway.app/v1/accounts/x/balance"),
      new Request("https://example.com/_next/static/x.js"),
      new Request("https://hiy.test/app", { method: "POST", body: "x" }),
      new Request("https://hiy.test/"),
      new Request("https://hiy.test/h/0123456789abcdef"),
      new Request("https://hiy.test/v1/anything"),
    ];
    for (const r of passed) assert.equal(await w.dispatch(r), "passed", r.url);
    assert.deepEqual([...w.stores.values()].flatMap((s) => [...s.keys()]), []);
  });

  it("a new version removes the old versions' caches and keeps its own", async () => {
    const w = worker();
    await w.caches.open("hiy-shell-v0");
    await w.caches.open("hiy-shell-v1");
    await w.caches.open("somebody-elses");
    const waits: Promise<unknown>[] = [];
    w.handlers["activate"]!({ waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
    assert.deepEqual([...w.stores.keys()], ["hiy-shell-v1"]);
  });

  it("holds no balance, relay address or token", () => {
    const source = read("public/sw.js");
    assert.equal(/balance|railway|\/v1\/|token|secret/i.test(source.replace(/\/\*[\s\S]*?\*\//, "")), false);
  });
});

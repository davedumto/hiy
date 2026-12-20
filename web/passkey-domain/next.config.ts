import type { NextConfig } from "next";
import { resolve } from "node:path";

const config: NextConfig = {
  output: "export", // a static site: the Hiy web app runs in the browser (passkeys, signing, the guard), nothing renders on a server
  trailingSlash: false,
  images: { unoptimized: true },
  reactStrictMode: true,
  poweredByHeader: false,
  // shared/copy, shared/core and the Mac app's colours.json live outside this folder
  experimental: { externalDir: true },
  turbopack: { root: resolve(import.meta.dirname, "../..") },
};
export default config;

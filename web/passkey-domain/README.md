# web/passkey-domain

`https://hiy-passkey.vercel.app`: the landing page, the invite pages, the passkey domain (`/.well-known`) and, from Part C, the Hiy web app. Next.js (static export) + React + TypeScript, Node 24 (`.nvmrc`).

- Words come from `shared/copy/en.json` and colours from the Mac app's `colors.json`, through `src/lib/copy.ts`. An unknown key throws at build time.
- `shared/core` is the wallet code shared with the app (no Node built-ins).
- Tests: `npm test` (Node only, no browser; pages are rendered with `react-dom/server`). Browser checks: `docs/web/chrome-test.md`.
- Deploy: `ops/web/deploy.sh` builds under Node 24 and uploads the finished site to the existing project, adding hashes for Next's inline scripts to the content security policy.

| Path | Page |
|---|---|
| `/` | `src/app/page.tsx` (landing) |
| `/app`, `/app/*` | `src/app/app/page.tsx` |
| `/@tag`, `/h/{hiyveId}` | `src/app/invite/page.tsx` (rewritten by `vercel.json`) |

    npm install && (cd ../../shared/core && npm install)
    npm run dev        # http://localhost:3000
    npm test

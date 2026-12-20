# web/passkey-domain

`https://hiy-passkey.vercel.app`: the landing page, the invite pages, the passkey domain (`/.well-known`) and, from Part C, the Hiy web app. Vite + TypeScript.

- Words come from `shared/copy/en.json` and colours from the Mac app's `colors.json`: pages write `{{copy:key}}` and `{{tokens}}`, and `build/htmlCopy.ts` fills them. An unknown key fails the build.
- `shared/core` is the wallet code shared with the app (no Node built-ins).
- Tests: `npm test` (Node only, no browser). Browser checks: `docs/web/chrome-test.md`.
- Deploy: `ops/web/deploy.sh` builds here and uploads the finished site to the existing project. Vercel's own build cannot be used: it only sees this folder, and runs an older Node than the repo.

| Path | Page |
|---|---|
| `/` | `index.html` (no script) |
| `/app`, `/app/*` | `app/index.html` |
| `/@tag`, `/h/{hiyveId}` | `invite/index.html` (rewritten by `vercel.json`) |

    npm install && (cd ../../shared/core && npm install)
    npm run dev        # http://localhost:5173
    npm test

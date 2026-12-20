# Hiy

A social payments app: send, ask for and share dollars with people you know. Testnet only for now.

| Folder | What |
|---|---|
| `ios/` | Hiy for Mac (Xcode project and the `HiyKit` Swift package) |
| `relay/` | The relay server (Node, TypeScript, Fastify), deployed to Railway |
| `contracts/` | Soroban contracts (Rust) |
| `shared/` | Copy (`shared/copy`) and the browser wallet core (`shared/core`) used by every platform |
| `web/passkey-domain/` | `hiy-passkey.vercel.app`: landing page, invite pages, the web app |
| `docs/` | Decisions (`DECISIONS.md`), glossary, plans, release and ops notes |
| `ops/` | Release, Railway, web deploy and dev scripts |

## Before you push (do this once per clone)

    ops/dev/install-hooks.sh

This makes git run `ops/dev/check.sh` before every push: the word lints, the relay, `shared/core` and web tests, the
type checks, and a rule that every shell script runs under bash with `set -euo pipefail`. If anything fails, the push is
blocked. Run it by hand any time with `ops/dev/check.sh`. The Swift tests are slower and run before a release.

Never pipe a test or lint command through `tail` or `head` in a script: it hides the exit code. Scripts use `set -euo pipefail`.

## Web builds

Web builds use Node 24 (`web/passkey-domain/.nvmrc`, and `engines` in its `package.json`), which Vercel also supports.
`ops/web/deploy.sh` switches to it for you with `fnm`.

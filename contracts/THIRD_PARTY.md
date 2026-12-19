# Third-party code

Three crates in this workspace are copies of the OpenZeppelin Stellar Contracts
example contracts. OpenZeppelin publishes the logic as the `stellar-accounts`
library, but the concrete deployable contracts exist only as unpublished
examples, so we carry copies. Contract logic is not modified.

| Our crate | Upstream path (tag `v0.8.0`, commit `ddc327eb92d63709436da3a8455f641c2d5476c5`) |
|---|---|
| `smart-account` | `examples/multisig-smart-account/account` |
| `webauthn-verifier` | `examples/multisig-smart-account/webauthn-verifier` |
| `account-factory` | `examples/multisig-smart-account/factory` |

Source repository: https://github.com/OpenZeppelin/stellar-contracts

Differences from upstream:

- `Cargo.toml` files: package names, and dependencies taken from this
  workspace instead of the upstream workspace.
- `account-factory/src/test.rs`: the `contractimport!` line points at the
  smart-account wasm built by `scripts/test.sh`, instead of a committed binary.
- All other source files are byte-identical to upstream.

## Licence

MIT License

Copyright (c) 2024 OpenZeppelin

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

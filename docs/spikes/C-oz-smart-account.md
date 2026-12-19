# Spike C: OpenZeppelin Stellar smart account and WebAuthn verifier

Status: complete (source read only, no code). Date: 2026-12-19.
Settles: SPEC P3 and SPEC 3.2 step 5.

## Sources read

| Repo | Tag | Commit |
|---|---|---|
| https://github.com/OpenZeppelin/stellar-contracts | `v0.8.0` (latest stable) | `ddc327eb92d63709436da3a8455f641c2d5476c5` |
| same | `v0.9.0-rc.1` (pre-release) | `1f88887cacd8b4788226db406dbee32527293858` |

All paths and line ranges below are for `v0.8.0` unless stated. Between `v0.8.0` and
`v0.9.0-rc.1`, `packages/accounts/src/verifiers/webauthn.rs` and
`packages/accounts/src/smart_account/storage.rs` are byte-identical (checked with `diff`).
What changed in `packages/accounts` is policies (new `recipient_guard.rs`, `social_recovery.rs`)
and a `testutils` module. So everything in this doc holds for both tags.

The Soroban host source was read from `soroban-env-host 30.0.1` (pulled in by our own
`contracts/` scaffold). OZ `v0.8.0` pins `soroban-sdk 28.0.0`, which uses an older host. I did
not read the 28.x host (see section 5).

## How to reproduce

```sh
D=$(mktemp -d) && git clone --depth 1 --branch v0.8.0 \
  https://github.com/OpenZeppelin/stellar-contracts.git "$D" \
  && sed -n 92,101p "$D/packages/accounts/src/verifiers/webauthn.rs"
```

Swap the `sed` range for any citation below.

## 1. Crate names, release tag, soroban-sdk version

- Library crate: **`stellar-accounts`** (`packages/accounts/Cargo.toml:2`), version `0.8.0`
  (workspace `Cargo.toml:54`). It is published: `cargo search stellar-accounts` returns
  `stellar-accounts = "0.8.0"`.
- Its modules (`packages/accounts/src/lib.rs`): `policies`, `smart_account`, `verifiers`.
  The WebAuthn logic is the module `stellar_accounts::verifiers::webauthn`
  (`packages/accounts/src/verifiers/webauthn.rs`). It is **not** a separate crate.
- Deployable contracts exist only as examples (`publish = false`, so we compile them ourselves):
  - `multisig-account-example` (`examples/multisig-smart-account/account/Cargo.toml:2`)
  - `multisig-webauthn-verifier-example` (`examples/multisig-smart-account/webauthn-verifier/Cargo.toml:2`)
  - `multisig-account-factory-example` (`examples/multisig-smart-account/factory/Cargo.toml:2`)
- Required soroban-sdk: **`28.0.0`** (workspace `Cargo.toml:57`; `packages/accounts/Cargo.toml` uses
  `workspace = true`). Same in `v0.9.0-rc.1`.
- **Conflict with our scaffold:** `contracts/Cargo.toml` currently pins `soroban-sdk = "30.1.0"`
  (the newest on crates.io today). A crate that depends on `stellar-accounts 0.8.0` must use
  soroban-sdk 28. See QUESTIONS in the session report.

## 2. Smart account construction, signers, context rules, registering a WebAuthn signer

Constructor (`examples/multisig-smart-account/account/src/contract.rs:32-41`):

```rust
pub fn __constructor(e: &Env, signers: Vec<Signer>, policies: Map<Address, Val>) {
    smart_account::add_context_rule(
        e, &ContextRuleType::Default, &String::from_str(e, "multisig"),
        None, &signers, &policies,
    );
}
```

`Signer` (`packages/accounts/src/smart_account/storage.rs:96-114`):

```rust
#[contracttype]
pub enum Signer {
    Delegated(Address),
    External(Address, Bytes),   // (verifier contract address, key_data)
}
```

- **A WebAuthn signer is `Signer::External(<webauthn verifier contract address>, key_data)`.**
- `key_data` = the 65-byte uncompressed secp256r1 key (`0x04 || x || y`) followed by the
  credential ID bytes, which can be any length
  (`examples/multisig-smart-account/webauthn-verifier/src/contract.rs:14-18`, `:36-41`; test
  construction at `.../webauthn-verifier/src/test.rs:90-91`). The credential ID is optional
  (`packages/accounts/src/verifiers/webauthn.rs:361-366`).
- Registration paths: (a) the `signers` argument to `__constructor`; (b) after deploy,
  `add_signer(context_rule_id, signer) -> u32` (`smart_account/mod.rs:424`, impl
  `storage.rs:1107`) and `batch_add_signer` (`storage.rs:1231`; example wrapper
  `account/src/contract.rs:43-47` calls `e.current_contract_address().require_auth()` first).
- Context rules (`storage.rs:180-214`): `ContextRuleType` is `Default`, `CallContract(Address)`,
  `CreateContract(BytesN<32>)`, `CreateContractExternalRef(Address, String)`. A `ContextRule`
  holds `id`, `context_type`, `name`, `signers`, `signer_ids`, `policies`, `policy_ids`,
  `valid_until: Option<u32>`. The example constructor creates one `Default` rule named
  `"multisig"`, which can authorize any context.
- `add_context_rule` signature: `smart_account/mod.rs:273`, impl `storage.rs:803`.
- The verifier example contract has **no constructor** (`webauthn-verifier/src/contract.rs:26-29`;
  tests register it with `e.register(WebauthnVerifierContract, ())`, `test.rs:64-66`).
  It is deployed once and shared by all accounts.

## 3. Exact signature struct expected in `__check_auth`

The account's `Signature` type is `AuthPayload`
(`account/src/contract.rs:53`, `:72-79`). Definition (`storage.rs:141-148`):

```rust
#[contracttype]
pub struct AuthPayload {
    /// Signature data mapped to each signer.
    pub signers: Map<Signer, Bytes>,
    /// Per-context rule IDs, aligned by index with `auth_contexts`.
    pub context_rule_ids: Vec<u32>,
}
```

- `context_rule_ids.len()` must equal `auth_contexts.len()`, otherwise
  `ContextRuleIdsLengthMismatch` (`storage.rs:635-637`).
- For a WebAuthn signer, the `Bytes` value in `signers` is **the XDR encoding of
  `WebAuthnSigData`** (`webauthn-verifier/src/contract.rs:42-43`, `:57-58`;
  `WebAuthnSigData::from_xdr` at `:57`; `.to_xdr(&e)` at `test.rs:93`).

`WebAuthnSigData` (`packages/accounts/src/verifiers/webauthn.rs:92-101`):

```rust
#[contracttype]
pub struct WebAuthnSigData {
    pub signature: BytesN<64>,      // raw r||s, 64 bytes, must be low-S (see 5)
    pub authenticator_data: Bytes,  // raw authenticatorData from the assertion
    pub client_data: Bytes,         // raw clientDataJSON bytes from the assertion
}
```

Field names are `signature`, `authenticator_data`, `client_data`. As a `#[contracttype]` struct
it is an `ScVal::Map` keyed by those field-name symbols. The tests build it in the order
`{ client_data, authenticator_data, signature }` (`test.rs:89`), so order in source is not
significant. NOT FOUND in OZ source: an explicit statement of the on-wire key order. Soroban
maps are ordered by key, so the client should emit the symbol keys sorted
(`authenticator_data`, `client_data`, `signature`). NOT VERIFIED by running it; Spike B/the first
on-chain test should confirm.

## 4. How the clientDataJSON challenge is checked

Two layers.

**(a) What reaches the verifier is not the raw host payload.** `do_check_auth`
(`storage.rs:629-689`) builds

```rust
AuthDigestPreimage {                       // storage.rs:155-164
    account: e.current_contract_address(),
    signature_payload: <32-byte payload from the host>,
    context_rule_ids: signatures.context_rule_ids.clone(),
}
```

and for each `External` signer `authenticate` (`storage.rs:396-405`) passes
`preimage.digest(e)` to the verifier, where `digest = sha256(XDR(AuthDigestPreimage))`
(`storage.rs:166-175`). The doc comment at `storage.rs:138-140` says so directly: signers do
not sign the raw `signature_payload`.

**(b) The verifier compares the challenge to that digest.** `validate_challenge`
(`webauthn.rs:151-163`):

- takes the **first 32 bytes** of the `signature_payload` argument (`:152`), which is the
  digest from (a);
- base64url-encodes them into a fixed 43-byte buffer (`:156-158`). The encoder has no padding
  and uses the URL alphabet (`verifiers/utils/base64_url.rs:5-7`, `:40`);
- compares byte-for-byte with `clientDataJSON.challenge` (`:160`). Mismatch gives
  `ChallengeInvalid` (3114).

So the value the passkey must be asked to sign is:

`challenge = base64url_nopad( sha256( XDR(AuthDigestPreimage{account, signature_payload, context_rule_ids}) ) )`

Other checks in `verify` (`webauthn.rs:302-359`): `client_data.len() <= 1024` (`:320`); JSON parsed
with `serde-json-core` into just `{challenge, type}` (`:78-85`, `:324-327`); `type == "webauthn.get"`
(`:121-126`); `authenticator_data.len() >= 37` (`:338`); flag **UP** and **UV** both required
(`:184-189`, `:217-221`); **BE=0 with BS=1 rejected** (`:257-261`). Deliberately **not** checked:
origin, `rpIdHash`, signature counter, extensions, attestation (`:9-25`). The signed message is
`authenticator_data || sha256(client_data)`, hashed once more with sha256 and passed to
`secp256r1_verify` (`:349-356`). That is the standard ES256 WebAuthn message, so CryptoKit's
`isValidSignature(_, for: authData || sha256(clientData))` checks the same thing.

## 5. Is low-S required, by the verifier or by the host?

**By the host. The OZ verifier does not check or normalize S.**

- OZ: `webauthn::verify` (`webauthn.rs:302-359`) contains no S-value check; it calls
  `e.crypto().secp256r1_verify(pub_key, &digest, signature)` at `:356`.
- Host (`soroban-env-host 30.0.1`): `verify_sig_ecdsa_secp256r1` (`src/host.rs:3064-3077`) decodes the
  signature via `ecdsa_signature_from_bytesobj_input::<p256::NistP256>`
  (`src/crypto/mod.rs:198-208`), which calls `ecdsa_signature_from_bytes`
  (`src/crypto/mod.rs:169-196`). That function rejects it when
  `sig.s().is_high()` (`:186-192`) with the message
  *"ECDSA signature 's' part is not normalized to low form"*.
- OZ's own tests normalize before verifying: `signature.normalize_s()`
  (`webauthn-verifier/src/test.rs:37`, `packages/accounts/src/verifiers/test/webauthn.rs:41`).
- The SDK doc for `secp256r1_verify` (`soroban-sdk 30.1.0`, `src/crypto.rs:179-182`) does not
  mention low-S. The requirement is only visible in the host.
- **Caveat:** I read host `30.0.1`. OZ v0.8.0 targets sdk 28 (an older host). NOT CHECKED in 28.x. The
  client should normalize to low-S regardless, and we should confirm on testnet.

Consequence: iOS returns DER signatures with arbitrary S, so our Swift signer must convert
DER to raw `r||s` and replace `s` with `n - s` when `s > n/2` (override 1 already requires this).

## 6. Factory/deployer pattern and address derivation

Example factory (`examples/multisig-smart-account/factory/src/contract.rs`):

- `__constructor(account_wasm_hash)` pins the account wasm hash (`:30-32`).
- `deploy(signers, policies, salt: u32) -> Address` (`:77-90`) and
  `predict_address(signers, policies, salt) -> Address` (`:54-64`):

```rust
let signers = canonical_signers(e, &signers);
let chain_salt = chain_salt(e, &signers, &policies, salt);
e.deployer().with_current_contract(chain_salt).deployed_address()      // :63
e.deployer().with_current_contract(chain_salt)
    .deploy_contract(ContractExecutable::Wasm(wasm_hash), (signers, policies))   // :87-89
```

- `chain_salt = sha256( XDR( (signers, policies, salt) ) )` (`:105-114`).
- `canonical_signers` (`:94-102`) rejects duplicate identities via
  `validate_no_canonical_duplicates` (`storage.rs:712-752`), then sorts through a host `Map`.
  It does **not** strip credential IDs, so `key_data` enters the hash exactly as passed.
- Host derivation (`soroban-env-host 30.0.1`, `src/host/lifecycle.rs:295-307` and
  `src/host/data_helper.rs:456-466`):
  `contract_id = sha256( XDR( HashIdPreimage::ContractId{ network_id, ContractIdPreimage::Address{ deployer address, salt (u256) } } ) )`.
  The **wasm hash is not an input.**

So the address is: `deployer = factory contract`, `salt = chain_salt`, on a given network.
It is a function of the **full signer list (public key and credential ID bytes), the policies,
and a `u32` salt**, not of the credential ID and a salt alone.

**This contradicts SPEC 3.2 step 5** ("derive from credential ID and salt"). To compute the `C…`
address, the client needs the 65-byte public key. The registration response gives it
(Spike B). NOT FOUND in OZ source: any way to get the public key back on a new device. Inference
(WebAuthn behaviour, not from this repo): an assertion does not return the public key, so we
must store it, or recover it from a signature (two candidates) and match against the known
address.

## Findings that change what we build

1. **Challenge is `sha256(XDR(AuthDigestPreimage))`, not the host payload.** The Swift signer
   (override 1) must build that XDR itself, or get it from a trusted source. It needs a small
   `ScVal` XDR encoder for a `contracttype` struct (map with sorted symbol keys: `account`,
   `context_rule_ids`, `signature_payload`). The user must still see what they are signing
   (SPEC 8, no blind signing).
2. **UV must be set.** The verifier rejects assertions without the User Verified flag
   (`webauthn.rs:217-221`), so the iOS assertion request must use
   `userVerificationPreference = .required` (Spike B does).
3. **sdk 28 vs 30** (section 1).
4. **Address derivation differs from the SPEC** (section 6).
5. **Low-S is a host rule** (section 5): normalize client-side.
6. The verifier ignores `rpIdHash` and origin (`webauthn.rs:9-19`), so the on-chain check does
   not tie signatures to `hiy.app`. That binding is enforced only by the OS at signing time.

#![no_std]
//! Hiy claimable escrow (testnet only).
//!
//! A *claim* is a USDC payment held by this contract for at most 24 hours. The
//! contract itself enforces every rule; neither the app nor the relayer is
//! trusted for escrow or refund behaviour.
//!
//! # Lifecycle
//!
//! ```text
//!            create_claim
//!                |
//!              Open --- accept (before expires_at) ---> Accepted   (USDC -> recipient)
//!                |  \-- decline (before expires_at) --> Declined  (USDC -> sender)
//!                \----- refund (at/after expires_at) -> Refunded  (USDC -> sender)
//! ```
//!
//! Every transition leaves `Open` exactly once, so a claim pays out at most once.
//! The new state is written before the token transfer (checks-effects-interactions).
//!
//! # Who may accept
//!
//! * `recipient = Some(r)` (recipient already on Hiy): `accept` / `decline` must be
//!   called with `recipient == r` and `r` must authorise the call. No attestation.
//! * `recipient = None` (recipient not on Hiy yet): `accept` / `decline` need an
//!   ed25519 attestation from the `attester` key fixed at deploy time. The
//!   attestation binds the funds to exactly one recipient address, so the relayer
//!   may submit it and no recipient auth is required in this branch.
//!
//! # Attestation message (byte-exact; the TypeScript relay must reproduce it)
//!
//! The signature is ed25519 over the 32-byte SHA-256 digest of the concatenation:
//!
//! | bytes | content |
//! |-------|---------|
//! | 13    | ASCII `hiy-escrow-v1` (domain separator) |
//! | 1     | op: `0x01` accept, `0x02` decline |
//! | 56    | this escrow's own `C...` strkey, ASCII |
//! | 32    | `claim_id` |
//! | 56    | recipient `G...` / `C...` strkey, ASCII |
//! | 8     | `valid_until`, big-endian u64 (ledger timestamp seconds) |
//!
//! See [`attestation_digest`]. The attestation is valid while
//! `ledger timestamp <= valid_until`, and never past the claim's `expires_at`.
//!
//! # Time
//!
//! `expires_at = ledger timestamp at create + 86_400`. An accept or decline needs
//! `timestamp < expires_at`; a refund needs `timestamp >= expires_at`. There is
//! no overlap and no gap. Refund is permissionless because it can only ever pay
//! the stored sender.
//!
//! # Keys
//!
//! There is no admin, no upgrade path and no key rotation. To rotate the attester
//! key, deploy a new escrow (testnet).

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Bytes,
    BytesN, Env,
};

/// How long a claim stays open.
pub const CLAIM_LIFETIME_SECS: u64 = 86_400;

/// Domain separator that prefixes every attestation message.
pub const ATTESTATION_DOMAIN: &[u8; 13] = b"hiy-escrow-v1";
/// Attestation operation byte for `accept`.
pub const OP_ACCEPT: u8 = 0x01;
/// Attestation operation byte for `decline`.
pub const OP_DECLINE: u8 = 0x02;
/// Length of a `G...` or `C...` strkey.
pub const STRKEY_LEN: usize = 56;

// Ledgers close about every 5 seconds: 17_280 ledgers per day.
const DAY_LEDGERS: u32 = 17_280;
// Extend whenever less than 7 days remain, back out to 60 days. A claim lives
// 1 day, so even a long relayer outage cannot let the entry be archived before
// it is refunded.
const TTL_THRESHOLD: u32 = 7 * DAY_LEDGERS;
const TTL_EXTEND_TO: u32 = 60 * DAY_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// `amount` was zero or negative.
    InvalidAmount = 1,
    /// A claim with this `claim_id` already exists.
    ClaimExists = 2,
    /// No claim with this `claim_id`.
    NoSuchClaim = 3,
    /// The claim is already Accepted, Declined or Refunded.
    NotOpen = 4,
    /// Claim or decline attempted at or after `expires_at`.
    Expired = 5,
    /// Refund attempted before `expires_at`.
    NotExpired = 6,
    /// `recipient` does not match the claim's recipient.
    WrongRecipient = 7,
    /// The claim has no recipient and no attestation was supplied.
    AttestationRequired = 8,
    /// The ledger timestamp is past the attestation's `valid_until`.
    AttestationExpired = 9,
    /// A strkey was not 56 characters (for example a muxed address).
    InvalidAddress = 10,
}

#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum ClaimState {
    Open,
    Accepted,
    Declined,
    Refunded,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Claim {
    pub sender: Address,
    /// `Some` for a recipient already on Hiy; `None` means attestation-gated.
    pub recipient: Option<Address>,
    pub amount: i128,
    pub created_at: u64,
    pub expires_at: u64,
    pub state: ClaimState,
}

#[contracttype]
enum DataKey {
    // Instance storage.
    Usdc,
    Attester,
    // Persistent storage, one entry per claim.
    Claim(BytesN<32>),
}

#[contractevent(topics = ["claim_created"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClaimCreated {
    #[topic]
    pub claim_id: BytesN<32>,
    pub sender: Address,
    pub recipient: Option<Address>,
    pub amount: i128,
    pub expires_at: u64,
}

#[contractevent(topics = ["claim_accepted"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClaimAccepted {
    #[topic]
    pub claim_id: BytesN<32>,
    pub recipient: Address,
    pub amount: i128,
}

#[contractevent(topics = ["claim_declined"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClaimDeclined {
    #[topic]
    pub claim_id: BytesN<32>,
    pub recipient: Address,
    pub sender: Address,
    pub amount: i128,
}

#[contractevent(topics = ["claim_refunded"])]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClaimRefunded {
    #[topic]
    pub claim_id: BytesN<32>,
    pub sender: Address,
    pub amount: i128,
}

/// Copies a 56-character strkey into a fixed buffer and appends it to `out`.
fn append_strkey(env: &Env, out: &mut Bytes, addr: &Address) -> Result<(), Error> {
    let s = addr.to_string();
    if s.len() as usize != STRKEY_LEN {
        return Err(Error::InvalidAddress);
    }
    let mut buf = [0u8; STRKEY_LEN];
    s.copy_into_slice(&mut buf);
    out.append(&Bytes::from_array(env, &buf));
    Ok(())
}

/// Digest the attester signs, for an explicit escrow `contract` address.
///
/// `op` is [`OP_ACCEPT`] or [`OP_DECLINE`]. See the crate docs for the layout.
/// Exposed with an explicit contract address so tests (and the TypeScript
/// vectors) can compute it outside a contract invocation.
pub fn attestation_digest_for(
    env: &Env,
    contract: &Address,
    op: u8,
    claim_id: &BytesN<32>,
    recipient: &Address,
    valid_until: u64,
) -> Result<BytesN<32>, Error> {
    let mut msg = Bytes::from_array(env, ATTESTATION_DOMAIN);
    msg.push_back(op);
    append_strkey(env, &mut msg, contract)?;
    msg.append(&Bytes::from_array(env, &claim_id.to_array()));
    append_strkey(env, &mut msg, recipient)?;
    msg.append(&Bytes::from_array(env, &valid_until.to_be_bytes()));
    Ok(env.crypto().sha256(&msg).to_bytes())
}

/// Digest the attester signs, bound to the currently executing escrow contract.
pub fn attestation_digest(
    env: &Env,
    op: u8,
    claim_id: &BytesN<32>,
    recipient: &Address,
    valid_until: u64,
) -> Result<BytesN<32>, Error> {
    attestation_digest_for(
        env,
        &env.current_contract_address(),
        op,
        claim_id,
        recipient,
        valid_until,
    )
}

fn load_claim(env: &Env, claim_id: &BytesN<32>) -> Result<Claim, Error> {
    env.storage()
        .persistent()
        .get(&DataKey::Claim(claim_id.clone()))
        .ok_or(Error::NoSuchClaim)
}

fn save_claim(env: &Env, claim_id: &BytesN<32>, claim: &Claim) {
    let key = DataKey::Claim(claim_id.clone());
    env.storage().persistent().set(&key, claim);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn usdc(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Usdc).unwrap()
}

fn pay(env: &Env, to: &Address, amount: i128) {
    token::Client::new(env, &usdc(env)).transfer(&env.current_contract_address(), to, &amount);
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

/// Shared body of `accept` and `decline`: they differ only in the attestation op
/// and in who is paid.
fn settle(
    env: &Env,
    op: u8,
    claim_id: &BytesN<32>,
    recipient: &Address,
    attestation: Option<BytesN<64>>,
    valid_until: u64,
) -> Result<(), Error> {
    bump_instance(env);
    let mut claim = load_claim(env, claim_id)?;
    if claim.state != ClaimState::Open {
        return Err(Error::NotOpen);
    }
    let now = env.ledger().timestamp();
    if now >= claim.expires_at {
        return Err(Error::Expired);
    }

    match &claim.recipient {
        // Known recipient: only that account, authorising this call.
        Some(known) => {
            if known != recipient {
                return Err(Error::WrongRecipient);
            }
            recipient.require_auth();
        }
        // Unknown recipient: the attester vouches for exactly this address.
        None => {
            let signature = attestation.ok_or(Error::AttestationRequired)?;
            if now > valid_until {
                return Err(Error::AttestationExpired);
            }
            let digest = attestation_digest(env, op, claim_id, recipient, valid_until)?;
            let attester: BytesN<32> = env.storage().instance().get(&DataKey::Attester).unwrap();
            // Traps (aborting the whole invocation) if the signature is invalid.
            env.crypto().ed25519_verify(
                &attester,
                &Bytes::from_array(env, &digest.to_array()),
                &signature,
            );
        }
    }

    // Effects before interactions.
    let amount = claim.amount;
    if op == OP_ACCEPT {
        claim.state = ClaimState::Accepted;
        save_claim(env, claim_id, &claim);
        pay(env, recipient, amount);
        ClaimAccepted {
            claim_id: claim_id.clone(),
            recipient: recipient.clone(),
            amount,
        }
        .publish(env);
    } else {
        claim.state = ClaimState::Declined;
        save_claim(env, claim_id, &claim);
        pay(env, &claim.sender, amount);
        ClaimDeclined {
            claim_id: claim_id.clone(),
            recipient: recipient.clone(),
            sender: claim.sender.clone(),
            amount,
        }
        .publish(env);
    }
    Ok(())
}

#[contract]
pub struct Escrow;

#[contractimpl]
impl Escrow {
    /// `usdc` is the USDC Stellar Asset Contract; `attester` is the ed25519
    /// public key whose signatures release attestation-gated claims.
    pub fn __constructor(env: Env, usdc: Address, attester: BytesN<32>) {
        env.storage().instance().set(&DataKey::Usdc, &usdc);
        env.storage().instance().set(&DataKey::Attester, &attester);
    }

    /// Locks `amount` USDC from `sender` for 24 hours and returns `expires_at`.
    pub fn create_claim(
        env: Env,
        sender: Address,
        claim_id: BytesN<32>,
        recipient: Option<Address>,
        amount: i128,
    ) -> Result<u64, Error> {
        sender.require_auth();
        bump_instance(&env);
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if env
            .storage()
            .persistent()
            .has(&DataKey::Claim(claim_id.clone()))
        {
            return Err(Error::ClaimExists);
        }

        let created_at = env.ledger().timestamp();
        let expires_at = created_at + CLAIM_LIFETIME_SECS;
        save_claim(
            &env,
            &claim_id,
            &Claim {
                sender: sender.clone(),
                recipient: recipient.clone(),
                amount,
                created_at,
                expires_at,
                state: ClaimState::Open,
            },
        );

        // The sender's account authorises this transfer as a sub-invocation.
        token::Client::new(&env, &usdc(&env)).transfer(
            &sender,
            env.current_contract_address(),
            &amount,
        );

        ClaimCreated {
            claim_id,
            sender,
            recipient,
            amount,
            expires_at,
        }
        .publish(&env);
        Ok(expires_at)
    }

    /// Pays the claim to `recipient`. Only before `expires_at`.
    pub fn accept(
        env: Env,
        claim_id: BytesN<32>,
        recipient: Address,
        attestation: Option<BytesN<64>>,
        valid_until: u64,
    ) -> Result<(), Error> {
        settle(
            &env,
            OP_ACCEPT,
            &claim_id,
            &recipient,
            attestation,
            valid_until,
        )
    }

    /// Returns the claim to its sender immediately. Same checks as `accept`, but
    /// an attestation-gated claim needs a *decline* attestation.
    pub fn decline(
        env: Env,
        claim_id: BytesN<32>,
        recipient: Address,
        attestation: Option<BytesN<64>>,
        valid_until: u64,
    ) -> Result<(), Error> {
        settle(
            &env,
            OP_DECLINE,
            &claim_id,
            &recipient,
            attestation,
            valid_until,
        )
    }

    /// Permissionless: pays an expired, still-Open claim back to its sender.
    pub fn refund(env: Env, claim_id: BytesN<32>) -> Result<(), Error> {
        bump_instance(&env);
        let mut claim = load_claim(&env, &claim_id)?;
        if claim.state != ClaimState::Open {
            return Err(Error::NotOpen);
        }
        if env.ledger().timestamp() < claim.expires_at {
            return Err(Error::NotExpired);
        }
        claim.state = ClaimState::Refunded;
        save_claim(&env, &claim_id, &claim);
        pay(&env, &claim.sender, claim.amount);
        ClaimRefunded {
            claim_id,
            sender: claim.sender,
            amount: claim.amount,
        }
        .publish(&env);
        Ok(())
    }

    pub fn get_claim(env: Env, claim_id: BytesN<32>) -> Result<Claim, Error> {
        load_claim(&env, &claim_id)
    }

    pub fn attester(env: Env) -> BytesN<32> {
        env.storage().instance().get(&DataKey::Attester).unwrap()
    }

    pub fn usdc(env: Env) -> Address {
        usdc(&env)
    }
}

#[cfg(test)]
mod test;

extern crate std;

use std::{format, string::String, vec::Vec};

use ed25519_dalek::{Signer, SigningKey};
use sha2::{Digest, Sha256};
use soroban_sdk::{
    testutils::{Address as _, Ledger, MockAuth, MockAuthInvoke},
    token::{Client as TokenClient, StellarAssetClient},
    Address, BytesN, Env, IntoVal,
};

use crate::{
    attestation_digest, attestation_digest_for, ClaimState, Error, Escrow, EscrowClient, OP_ACCEPT,
    OP_DECLINE,
};

const T0: u64 = 1_700_000_000;
const DAY: u64 = 86_400;
/// 1 USDC in base units (7 decimals).
const USDC: i128 = 10_000_000;
const SENDER_FUNDS: i128 = 1_000 * USDC;

const ATTESTER_SEED: [u8; 32] = [
    0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f,
    0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b, 0x1c, 0x1d, 0x1e, 0x1f,
];

// Fixed, valid strkeys (taken from docs/vectors/address-derivation.json) so the
// published test vector does not change between runs.
const VECTOR_ESCROW: &str = "CB4UNLHRC7UJQRE3GJNVPLTOQ6HUOQR5Z2LWP62CJFYA2FK2OHMKXIBH";
const VECTOR_RECIPIENT: &str = "CAKDVUISBCYKNL3RWEQYZTTUORGFEIPCL4UGWALO53OT4YHG4LWMHVZR";
const VECTOR_VALID_UNTIL: u64 = 1_766_000_000;

// Digests for the vector inputs, also computed with Python hashlib and pinned
// here (`digest_matches_independent_sha256` re-derives them with std + sha2).
const VECTOR_CLAIM_DIGEST: &str =
    "2e78580f7129087f88b5cc2aadaf70092d3ee2c4d16c44163f61c42223540f82";
const VECTOR_DECLINE_DIGEST: &str =
    "c0b2c149a6f4879d6e3be86b8111bd1dee1ef27657d8bbbd63584efbd44dc98e";

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

struct Fixture {
    env: Env,
    escrow: Address,
    client: EscrowClient<'static>,
    usdc: Address,
    token: TokenClient<'static>,
    attester: SigningKey,
    sender: Address,
    recipient: Address,
}

impl Fixture {
    /// Auths are fully mocked. Use `enforce_auth` to switch to real checking.
    fn new() -> Self {
        Self::build(None)
    }

    fn build(escrow_at: Option<&str>) -> Self {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().set_timestamp(T0);

        let admin = Address::generate(&env);
        let usdc = env.register_stellar_asset_contract_v2(admin).address();
        let attester = SigningKey::from_bytes(&ATTESTER_SEED);
        let pk = BytesN::from_array(&env, attester.verifying_key().as_bytes());
        let escrow = match escrow_at {
            Some(strkey) => {
                let at = Address::from_str(&env, strkey);
                env.register_at(&at, Escrow, (usdc.clone(), pk))
            }
            None => env.register(Escrow, (usdc.clone(), pk)),
        };
        let sender = Address::generate(&env);
        let recipient = Address::generate(&env);
        StellarAssetClient::new(&env, &usdc).mint(&sender, &SENDER_FUNDS);

        Fixture {
            client: EscrowClient::new(&env, &escrow),
            token: TokenClient::new(&env, &usdc),
            env,
            escrow,
            usdc,
            attester,
            sender,
            recipient,
        }
    }

    /// Stop mocking: from here every `require_auth` must be backed by an explicit
    /// `mock_auths` entry or the call fails.
    fn enforce_auth(&self) {
        self.env.mock_auths(&[]);
    }

    fn id(&self, n: u8) -> BytesN<32> {
        BytesN::from_array(&self.env, &[n; 32])
    }

    fn now(&self) -> u64 {
        self.env.ledger().timestamp()
    }

    fn set_time(&self, t: u64) {
        self.env.ledger().set_timestamp(t);
    }

    fn bal(&self, who: &Address) -> i128 {
        self.token.balance(who)
    }

    fn escrow_bal(&self) -> i128 {
        self.token.balance(&self.escrow)
    }

    /// Claim for a recipient already on Hiy.
    fn create_known(&self, n: u8, amount: i128) -> BytesN<32> {
        let claim_id = self.id(n);
        self.client.create_claim(
            &self.sender,
            &claim_id,
            &Some(self.recipient.clone()),
            &amount,
        );
        claim_id
    }

    /// Claim for a recipient not on Hiy yet (attestation-gated).
    fn create_unknown(&self, n: u8, amount: i128) -> BytesN<32> {
        let claim_id = self.id(n);
        self.client
            .create_claim(&self.sender, &claim_id, &None, &amount);
        claim_id
    }

    fn sign_digest(&self, digest: &BytesN<32>) -> BytesN<64> {
        let sig = self.attester.sign(&digest.to_array());
        BytesN::from_array(&self.env, &sig.to_bytes())
    }

    fn attest(
        &self,
        op: u8,
        claim_id: &BytesN<32>,
        recipient: &Address,
        valid_until: u64,
    ) -> BytesN<64> {
        let digest =
            attestation_digest_for(&self.env, &self.escrow, op, claim_id, recipient, valid_until)
                .unwrap();
        self.sign_digest(&digest)
    }

    /// Valid claim attestation for `recipient`, good for one hour.
    fn accept_att(&self, claim_id: &BytesN<32>, recipient: &Address) -> (Option<BytesN<64>>, u64) {
        let vu = self.now() + 3_600;
        (Some(self.attest(OP_ACCEPT, claim_id, recipient, vu)), vu)
    }

    fn decline_att(&self, claim_id: &BytesN<32>, recipient: &Address) -> (Option<BytesN<64>>, u64) {
        let vu = self.now() + 3_600;
        (Some(self.attest(OP_DECLINE, claim_id, recipient, vu)), vu)
    }

    fn state(&self, claim_id: &BytesN<32>) -> ClaimState {
        self.client.get_claim(claim_id).state
    }

    /// Sum of every balance that can ever hold this test's USDC.
    fn total(&self) -> i128 {
        self.bal(&self.sender) + self.bal(&self.recipient) + self.escrow_bal()
    }
}

// ---------------------------------------------------------------- constructor

#[test]
fn constructor_stores_usdc_and_attester() {
    let f = Fixture::new();
    assert_eq!(f.client.usdc(), f.usdc);
    assert_eq!(
        f.client.attester().to_array(),
        *f.attester.verifying_key().as_bytes()
    );
}

// ---------------------------------------------------------------- create_claim

#[test]
fn create_claim_locks_usdc_and_stores_state() {
    let f = Fixture::new();
    let claim_id = f.id(1);
    let expires = f.client.create_claim(
        &f.sender,
        &claim_id,
        &Some(f.recipient.clone()),
        &(25 * USDC),
    );

    assert_eq!(expires, T0 + DAY);
    assert_eq!(f.bal(&f.sender), SENDER_FUNDS - 25 * USDC);
    assert_eq!(f.escrow_bal(), 25 * USDC);

    let d = f.client.get_claim(&claim_id);
    assert_eq!(d.sender, f.sender);
    assert_eq!(d.recipient, Some(f.recipient.clone()));
    assert_eq!(d.amount, 25 * USDC);
    assert_eq!(d.created_at, T0);
    assert_eq!(d.expires_at, T0 + 86_400);
    assert_eq!(d.state, ClaimState::Open);
}

#[test]
fn create_claim_expiry_follows_ledger_time_not_the_caller() {
    let f = Fixture::new();
    f.set_time(1_234_567);
    let expires = f.client.create_claim(&f.sender, &f.id(1), &None, &USDC);
    assert_eq!(expires, 1_234_567 + 86_400);
    assert_eq!(f.client.get_claim(&f.id(1)).created_at, 1_234_567);
}

#[test]
fn create_claim_without_recipient_stores_none() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    assert_eq!(f.client.get_claim(&d).recipient, None);
}

#[test]
fn create_claim_rejects_zero_amount() {
    let f = Fixture::new();
    let r = f.client.try_create_claim(&f.sender, &f.id(1), &None, &0);
    assert_eq!(r, Err(Ok(Error::InvalidAmount)));
    assert_eq!(f.escrow_bal(), 0);
}

#[test]
fn create_claim_rejects_negative_amount() {
    let f = Fixture::new();
    let r = f.client.try_create_claim(&f.sender, &f.id(1), &None, &-5);
    assert_eq!(r, Err(Ok(Error::InvalidAmount)));
    assert_eq!(f.bal(&f.sender), SENDER_FUNDS);
}

#[test]
fn create_claim_rejects_duplicate_id() {
    let f = Fixture::new();
    f.create_known(1, USDC);
    let r = f
        .client
        .try_create_claim(&f.sender, &f.id(1), &None, &(2 * USDC));
    assert_eq!(r, Err(Ok(Error::ClaimExists)));
    // The original claim is untouched and only its funds are locked.
    assert_eq!(f.client.get_claim(&f.id(1)).amount, USDC);
    assert_eq!(f.escrow_bal(), USDC);
}

#[test]
fn duplicate_id_rejected_even_after_the_claim_is_settled() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    f.client.decline(&d, &f.recipient, &None, &0);
    let r = f.client.try_create_claim(&f.sender, &d, &None, &USDC);
    assert_eq!(r, Err(Ok(Error::ClaimExists)));
}

#[test]
fn create_claim_insufficient_balance_fails_and_leaves_no_claim() {
    let f = Fixture::new();
    let r = f
        .client
        .try_create_claim(&f.sender, &f.id(1), &None, &(SENDER_FUNDS + 1));
    assert!(r.is_err());
    assert_eq!(f.bal(&f.sender), SENDER_FUNDS);
    assert_eq!(f.escrow_bal(), 0);
    assert_eq!(
        f.client.try_get_claim(&f.id(1)),
        Err(Ok(Error::NoSuchClaim)),
        "a failed create must not leave a claim behind"
    );
}

#[test]
fn create_claim_of_entire_balance_works() {
    let f = Fixture::new();
    f.create_known(1, SENDER_FUNDS);
    assert_eq!(f.bal(&f.sender), 0);
    assert_eq!(f.escrow_bal(), SENDER_FUNDS);
}

#[test]
fn many_independent_claims_do_not_interfere() {
    let f = Fixture::new();
    let a = f.create_known(1, 10 * USDC);
    let b = f.create_unknown(2, 20 * USDC);
    let c = f.create_known(3, 30 * USDC);
    assert_eq!(f.escrow_bal(), 60 * USDC);

    f.client.accept(&a, &f.recipient, &None, &0);
    assert_eq!(f.state(&a), ClaimState::Accepted);
    assert_eq!(f.state(&b), ClaimState::Open);
    assert_eq!(f.state(&c), ClaimState::Open);
    assert_eq!(f.escrow_bal(), 50 * USDC);
    assert_eq!(f.bal(&f.recipient), 10 * USDC);
}

// --------------------------------------------------------------------- amounts

#[test]
fn seven_decimal_amount_round_trips_exactly() {
    let f = Fixture::new();
    let amount = 123_456_789; // 12.3456789 USDC
    let d = f.create_known(1, amount);
    assert_eq!(f.client.get_claim(&d).amount, amount);
    assert_eq!(f.escrow_bal(), amount);
    f.client.accept(&d, &f.recipient, &None, &0);
    assert_eq!(f.bal(&f.recipient), amount);
    assert_eq!(f.escrow_bal(), 0);
    assert_eq!(f.bal(&f.sender), SENDER_FUNDS - amount);
}

#[test]
fn one_base_unit_round_trips() {
    let f = Fixture::new();
    let d = f.create_unknown(1, 1);
    f.set_time(T0 + DAY);
    f.client.refund(&d);
    assert_eq!(f.bal(&f.sender), SENDER_FUNDS);
}

#[test]
fn very_large_amount_round_trips() {
    let f = Fixture::new();
    // 10^30 base units: far beyond any real USDC supply, well inside i128.
    let big: i128 = 1_000_000_000_000_000_000_000_000_000_000;
    StellarAssetClient::new(&f.env, &f.usdc).mint(&f.sender, &big);
    let d = f.create_known(1, big);
    assert_eq!(f.escrow_bal(), big);
    f.client.accept(&d, &f.recipient, &None, &0);
    assert_eq!(f.bal(&f.recipient), big);
}

#[test]
fn i128_max_amount_fails_cleanly() {
    let f = Fixture::new();
    let r = f
        .client
        .try_create_claim(&f.sender, &f.id(1), &None, &i128::MAX);
    assert!(r.is_err());
    assert_eq!(f.escrow_bal(), 0);
}

// --------------------------------------------------------- claim, known recipient

#[test]
fn accept_known_recipient_pays_and_marks_accepted() {
    let f = Fixture::new();
    let d = f.create_known(1, 40 * USDC);
    f.client.accept(&d, &f.recipient, &None, &0);
    assert_eq!(f.bal(&f.recipient), 40 * USDC);
    assert_eq!(f.escrow_bal(), 0);
    assert_eq!(f.state(&d), ClaimState::Accepted);
}

#[test]
fn accept_known_recipient_ignores_attestation_argument() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    let junk = Some(BytesN::from_array(&f.env, &[9u8; 64]));
    f.client.accept(&d, &f.recipient, &junk, &0);
    assert_eq!(f.state(&d), ClaimState::Accepted);
}

#[test]
fn accept_wrong_recipient_rejected() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    let other = Address::generate(&f.env);
    let r = f.client.try_accept(&d, &other, &None, &0);
    assert_eq!(r, Err(Ok(Error::WrongRecipient)));
    assert_eq!(f.bal(&other), 0);
    assert_eq!(f.state(&d), ClaimState::Open);
}

#[test]
fn accept_known_recipient_cannot_be_unlocked_with_an_attestation_for_someone_else() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    let thief = Address::generate(&f.env);
    let (att, vu) = f.accept_att(&d, &thief);
    let r = f.client.try_accept(&d, &thief, &att, &vu);
    assert_eq!(r, Err(Ok(Error::WrongRecipient)));
}

#[test]
fn accept_twice_rejected() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    f.client.accept(&d, &f.recipient, &None, &0);
    let r = f.client.try_accept(&d, &f.recipient, &None, &0);
    assert_eq!(r, Err(Ok(Error::NotOpen)));
    assert_eq!(f.bal(&f.recipient), USDC);
}

#[test]
fn accept_unknown_claim_rejected() {
    let f = Fixture::new();
    let r = f.client.try_accept(&f.id(77), &f.recipient, &None, &0);
    assert_eq!(r, Err(Ok(Error::NoSuchClaim)));
}

// ------------------------------------------------------- claim, unknown recipient

#[test]
fn accept_with_valid_attestation_pays() {
    let f = Fixture::new();
    let d = f.create_unknown(1, 15 * USDC);
    let (att, vu) = f.accept_att(&d, &f.recipient);
    f.client.accept(&d, &f.recipient, &att, &vu);
    assert_eq!(f.bal(&f.recipient), 15 * USDC);
    assert_eq!(f.escrow_bal(), 0);
    assert_eq!(f.state(&d), ClaimState::Accepted);
}

#[test]
fn accept_with_attestation_to_a_contract_account_recipient() {
    // Recipients are smart accounts (C...), not just G... addresses.
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    let smart_account = Address::from_str(&f.env, VECTOR_RECIPIENT);
    let (att, vu) = f.accept_att(&d, &smart_account);
    f.client.accept(&d, &smart_account, &att, &vu);
    assert_eq!(f.bal(&smart_account), USDC);
}

#[test]
fn accept_missing_attestation_rejected() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    let r = f.client.try_accept(&d, &f.recipient, &None, &(T0 + 100));
    assert_eq!(r, Err(Ok(Error::AttestationRequired)));
    assert_eq!(f.escrow_bal(), USDC);
}

#[test]
fn accept_attestation_signed_by_another_key_rejected() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    let vu = f.now() + 3_600;
    let digest = attestation_digest_for(&f.env, &f.escrow, OP_ACCEPT, &d, &f.recipient, vu).unwrap();
    let rogue = SigningKey::from_bytes(&[0xAA; 32]);
    let bad = BytesN::from_array(&f.env, &rogue.sign(&digest.to_array()).to_bytes());
    let r = f.client.try_accept(&d, &f.recipient, &Some(bad), &vu);
    assert!(r.is_err(), "a signature from a different key must trap");
    assert_eq!(f.state(&d), ClaimState::Open);
    assert_eq!(f.escrow_bal(), USDC);
    assert_eq!(f.bal(&f.recipient), 0);
}

#[test]
fn accept_attestation_for_a_different_recipient_rejected() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    let intended = Address::generate(&f.env);
    let thief = Address::generate(&f.env);
    let (att, vu) = f.accept_att(&d, &intended);
    let r = f.client.try_accept(&d, &thief, &att, &vu);
    assert!(r.is_err());
    assert_eq!(f.bal(&thief), 0);
    // The intended recipient can still claim with the same attestation.
    f.client.accept(&d, &intended, &att, &vu);
    assert_eq!(f.bal(&intended), USDC);
}

#[test]
fn accept_attestation_for_a_different_claim_rejected() {
    let f = Fixture::new();
    let d1 = f.create_unknown(1, USDC);
    let d2 = f.create_unknown(2, 2 * USDC);
    let (att, vu) = f.accept_att(&d1, &f.recipient);
    let r = f.client.try_accept(&d2, &f.recipient, &att, &vu);
    assert!(r.is_err());
    assert_eq!(f.state(&d2), ClaimState::Open);
}

#[test]
fn accept_attestation_for_a_different_contract_rejected() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    let vu = f.now() + 3_600;
    let other_escrow = Address::from_str(&f.env, VECTOR_ESCROW);
    let digest =
        attestation_digest_for(&f.env, &other_escrow, OP_ACCEPT, &d, &f.recipient, vu).unwrap();
    let att = f.sign_digest(&digest);
    let r = f.client.try_accept(&d, &f.recipient, &Some(att), &vu);
    assert!(r.is_err(), "cross-contract replay must fail");
    assert_eq!(f.state(&d), ClaimState::Open);
}

#[test]
fn decline_attestation_cannot_be_used_to_accept() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    let (att, vu) = f.decline_att(&d, &f.recipient);
    let r = f.client.try_accept(&d, &f.recipient, &att, &vu);
    assert!(r.is_err());
    assert_eq!(f.bal(&f.recipient), 0);
    assert_eq!(f.state(&d), ClaimState::Open);
}

#[test]
fn accept_attestation_cannot_be_used_to_decline() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    let (att, vu) = f.accept_att(&d, &f.recipient);
    let r = f.client.try_decline(&d, &f.recipient, &att, &vu);
    assert!(r.is_err());
    assert_eq!(f.state(&d), ClaimState::Open);
    assert_eq!(f.escrow_bal(), USDC);
}

#[test]
fn tampered_valid_until_rejected() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    let (att, vu) = f.accept_att(&d, &f.recipient);
    // Extending the validity window after signing must invalidate the signature.
    let r = f.client.try_accept(&d, &f.recipient, &att, &(vu + 1));
    assert!(r.is_err());
    assert_eq!(f.state(&d), ClaimState::Open);
}

#[test]
fn tampered_signature_rejected() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    let (att, vu) = f.accept_att(&d, &f.recipient);
    let mut bytes = att.unwrap().to_array();
    bytes[0] ^= 0x01;
    let r = f.client.try_accept(
        &d,
        &f.recipient,
        &Some(BytesN::from_array(&f.env, &bytes)),
        &vu,
    );
    assert!(r.is_err());
    let mut bytes2 = f.accept_att(&d, &f.recipient).0.unwrap().to_array();
    bytes2[63] ^= 0x80;
    let r2 = f.client.try_accept(
        &d,
        &f.recipient,
        &Some(BytesN::from_array(&f.env, &bytes2)),
        &vu,
    );
    assert!(r2.is_err());
    assert_eq!(f.state(&d), ClaimState::Open);
}

#[test]
fn all_zero_signature_rejected() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    let zero = Some(BytesN::from_array(&f.env, &[0u8; 64]));
    assert!(f
        .client
        .try_accept(&d, &f.recipient, &zero, &(f.now() + 10))
        .is_err());
}

#[test]
fn attestation_with_valid_until_in_the_past_rejected() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    let vu = T0 - 1;
    // Correctly signed, but stale.
    let att = f.attest(OP_ACCEPT, &d, &f.recipient, vu);
    let r = f.client.try_accept(&d, &f.recipient, &Some(att), &vu);
    assert_eq!(r, Err(Ok(Error::AttestationExpired)));
    assert_eq!(f.state(&d), ClaimState::Open);
}

#[test]
fn attestation_valid_until_equal_to_now_is_accepted() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    let att = f.attest(OP_ACCEPT, &d, &f.recipient, T0);
    f.client.accept(&d, &f.recipient, &Some(att), &T0);
    assert_eq!(f.state(&d), ClaimState::Accepted);
}

#[test]
fn attestation_expires_as_time_advances() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    let (att, vu) = f.accept_att(&d, &f.recipient);
    f.set_time(vu + 1);
    let r = f.client.try_accept(&d, &f.recipient, &att, &vu);
    assert_eq!(r, Err(Ok(Error::AttestationExpired)));
}

#[test]
fn attestation_cannot_be_replayed_after_an_accept() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    let (att, vu) = f.accept_att(&d, &f.recipient);
    f.client.accept(&d, &f.recipient, &att, &vu);
    let r = f.client.try_accept(&d, &f.recipient, &att, &vu);
    assert_eq!(r, Err(Ok(Error::NotOpen)));
    assert_eq!(f.bal(&f.recipient), USDC);
}

#[test]
fn attested_accept_needs_no_recipient_auth() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    let (att, vu) = f.accept_att(&d, &f.recipient);
    f.enforce_auth(); // nobody authorises anything; the relayer just submits
    f.client.accept(&d, &f.recipient, &att, &vu);
    assert_eq!(f.bal(&f.recipient), USDC);
}

// ------------------------------------------------------------------ expiry window

#[test]
fn accept_one_second_before_expiry_succeeds() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    f.set_time(T0 + DAY - 1);
    f.client.accept(&d, &f.recipient, &None, &0);
    assert_eq!(f.state(&d), ClaimState::Accepted);
}

#[test]
fn accept_exactly_at_expiry_rejected() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    f.set_time(T0 + DAY);
    let r = f.client.try_accept(&d, &f.recipient, &None, &0);
    assert_eq!(r, Err(Ok(Error::Expired)));
    assert_eq!(f.state(&d), ClaimState::Open);
}

#[test]
fn accept_after_expiry_rejected_and_funds_stay_refundable() {
    let f = Fixture::new();
    let d = f.create_known(1, 5 * USDC);
    f.set_time(T0 + DAY + 3_600);
    let r = f.client.try_accept(&d, &f.recipient, &None, &0);
    assert_eq!(r, Err(Ok(Error::Expired)));
    assert_eq!(f.escrow_bal(), 5 * USDC);
    f.client.refund(&d);
    assert_eq!(f.bal(&f.sender), SENDER_FUNDS);
}

#[test]
fn attested_accept_at_and_after_expiry_rejected_even_with_a_fresh_attestation() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    f.set_time(T0 + DAY);
    // Attestation is valid for another hour, but the claim is expired.
    let (att, vu) = f.accept_att(&d, &f.recipient);
    let r = f.client.try_accept(&d, &f.recipient, &att, &vu);
    assert_eq!(r, Err(Ok(Error::Expired)));
    f.set_time(T0 + DAY + 10);
    let (att, vu) = f.accept_att(&d, &f.recipient);
    assert_eq!(
        f.client.try_accept(&d, &f.recipient, &att, &vu),
        Err(Ok(Error::Expired))
    );
    assert_eq!(f.escrow_bal(), USDC);
}

#[test]
fn attested_accept_one_second_before_expiry_succeeds() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    f.set_time(T0 + DAY - 1);
    let (att, vu) = f.accept_att(&d, &f.recipient);
    f.client.accept(&d, &f.recipient, &att, &vu);
    assert_eq!(f.state(&d), ClaimState::Accepted);
}

// ------------------------------------------------------------------------ decline

#[test]
fn decline_known_recipient_returns_funds_to_sender_immediately() {
    let f = Fixture::new();
    let d = f.create_known(1, 8 * USDC);
    f.client.decline(&d, &f.recipient, &None, &0);
    assert_eq!(f.bal(&f.sender), SENDER_FUNDS);
    assert_eq!(f.bal(&f.recipient), 0);
    assert_eq!(f.escrow_bal(), 0);
    assert_eq!(f.state(&d), ClaimState::Declined);
}

#[test]
fn decline_attested_returns_funds_to_sender() {
    let f = Fixture::new();
    let d = f.create_unknown(1, 8 * USDC);
    let (att, vu) = f.decline_att(&d, &f.recipient);
    f.client.decline(&d, &f.recipient, &att, &vu);
    assert_eq!(f.bal(&f.sender), SENDER_FUNDS);
    assert_eq!(f.escrow_bal(), 0);
    assert_eq!(f.state(&d), ClaimState::Declined);
}

#[test]
fn decline_attested_without_attestation_rejected() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    let r = f.client.try_decline(&d, &f.recipient, &None, &(T0 + 5));
    assert_eq!(r, Err(Ok(Error::AttestationRequired)));
}

#[test]
fn decline_wrong_recipient_rejected() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    let other = Address::generate(&f.env);
    let r = f.client.try_decline(&d, &other, &None, &0);
    assert_eq!(r, Err(Ok(Error::WrongRecipient)));
    assert_eq!(f.state(&d), ClaimState::Open);
}

#[test]
fn decline_attested_with_other_recipient_attestation_rejected() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    let someone = Address::generate(&f.env);
    let (att, vu) = f.decline_att(&d, &someone);
    assert!(f.client.try_decline(&d, &f.recipient, &att, &vu).is_err());
    assert_eq!(f.state(&d), ClaimState::Open);
}

#[test]
fn declined_claim_cannot_be_accepted() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    f.client.decline(&d, &f.recipient, &None, &0);
    assert_eq!(
        f.client.try_accept(&d, &f.recipient, &None, &0),
        Err(Ok(Error::NotOpen))
    );
    assert_eq!(f.bal(&f.recipient), 0);
}

#[test]
fn declined_claim_cannot_be_refunded_afterwards() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    f.client.decline(&d, &f.recipient, &None, &0);
    f.set_time(T0 + DAY + 1);
    assert_eq!(f.client.try_refund(&d), Err(Ok(Error::NotOpen)));
    assert_eq!(f.bal(&f.sender), SENDER_FUNDS, "no double payout");
}

#[test]
fn declined_claim_cannot_be_declined_twice() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    f.client.decline(&d, &f.recipient, &None, &0);
    assert_eq!(
        f.client.try_decline(&d, &f.recipient, &None, &0),
        Err(Ok(Error::NotOpen))
    );
}

#[test]
fn decline_exactly_at_and_after_expiry_rejected() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    f.set_time(T0 + DAY);
    assert_eq!(
        f.client.try_decline(&d, &f.recipient, &None, &0),
        Err(Ok(Error::Expired))
    );
    f.set_time(T0 + DAY + 99);
    assert_eq!(
        f.client.try_decline(&d, &f.recipient, &None, &0),
        Err(Ok(Error::Expired))
    );
    assert_eq!(f.state(&d), ClaimState::Open);
}

#[test]
fn decline_attested_after_expiry_rejected() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    f.set_time(T0 + DAY);
    let (att, vu) = f.decline_att(&d, &f.recipient);
    assert_eq!(
        f.client.try_decline(&d, &f.recipient, &att, &vu),
        Err(Ok(Error::Expired))
    );
}

#[test]
fn decline_one_second_before_expiry_succeeds() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    f.set_time(T0 + DAY - 1);
    f.client.decline(&d, &f.recipient, &None, &0);
    assert_eq!(f.state(&d), ClaimState::Declined);
}

#[test]
fn accepted_claim_cannot_be_declined() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    f.client.accept(&d, &f.recipient, &None, &0);
    assert_eq!(
        f.client.try_decline(&d, &f.recipient, &None, &0),
        Err(Ok(Error::NotOpen))
    );
    assert_eq!(f.bal(&f.recipient), USDC);
}

// ------------------------------------------------------------------------- refund

#[test]
fn refund_before_expiry_rejected() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    assert_eq!(f.client.try_refund(&d), Err(Ok(Error::NotExpired)));
    f.set_time(T0 + DAY - 1);
    assert_eq!(f.client.try_refund(&d), Err(Ok(Error::NotExpired)));
    assert_eq!(f.escrow_bal(), USDC);
    assert_eq!(f.state(&d), ClaimState::Open);
}

#[test]
fn refund_exactly_at_expiry_succeeds_and_pays_sender() {
    let f = Fixture::new();
    let d = f.create_known(1, 30 * USDC);
    f.set_time(T0 + DAY);
    f.client.refund(&d);
    assert_eq!(f.bal(&f.sender), SENDER_FUNDS);
    assert_eq!(f.escrow_bal(), 0);
    assert_eq!(f.state(&d), ClaimState::Refunded);
}

#[test]
fn refund_unknown_recipient_claim_long_after_expiry() {
    let f = Fixture::new();
    let d = f.create_unknown(1, 30 * USDC);
    f.set_time(T0 + 30 * DAY); // relayer outage only delays the refund
    f.client.refund(&d);
    assert_eq!(f.bal(&f.sender), SENDER_FUNDS);
}

#[test]
fn refund_twice_rejected_and_pays_once() {
    let f = Fixture::new();
    let d = f.create_known(1, 30 * USDC);
    let other = f.create_known(2, 10 * USDC);
    f.set_time(T0 + DAY);
    f.client.refund(&d);
    assert_eq!(f.client.try_refund(&d), Err(Ok(Error::NotOpen)));
    // The second claim's funds were not touched by the failed refund.
    assert_eq!(f.escrow_bal(), 10 * USDC);
    assert_eq!(f.bal(&f.sender), SENDER_FUNDS - 10 * USDC);
    assert_eq!(f.state(&other), ClaimState::Open);
}

#[test]
fn refund_after_accept_rejected() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    f.client.accept(&d, &f.recipient, &None, &0);
    f.set_time(T0 + DAY + 1);
    assert_eq!(f.client.try_refund(&d), Err(Ok(Error::NotOpen)));
    assert_eq!(f.bal(&f.recipient), USDC);
    assert_eq!(f.bal(&f.sender), SENDER_FUNDS - USDC);
}

#[test]
fn refund_unknown_claim_rejected() {
    let f = Fixture::new();
    assert_eq!(f.client.try_refund(&f.id(99)), Err(Ok(Error::NoSuchClaim)));
}

#[test]
fn refund_needs_no_auth_from_anyone() {
    let f = Fixture::new();
    let d = f.create_unknown(1, USDC);
    f.set_time(T0 + DAY);
    f.enforce_auth(); // no one authorises: a relayer job, or any stranger, may call
    f.client.refund(&d);
    assert_eq!(f.bal(&f.sender), SENDER_FUNDS);
}

#[test]
fn refund_always_pays_the_stored_sender_not_the_caller() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    f.set_time(T0 + DAY);
    // There is no caller argument at all; a random account's balance is unchanged.
    let stranger = Address::generate(&f.env);
    f.client.refund(&d);
    assert_eq!(f.bal(&stranger), 0);
    assert_eq!(f.bal(&f.sender), SENDER_FUNDS);
}

#[test]
fn conservation_holds_across_every_outcome() {
    let f = Fixture::new();
    let total = f.total();
    assert_eq!(total, SENDER_FUNDS);

    let accepted = f.create_known(1, 11 * USDC);
    let declined = f.create_known(2, 22 * USDC);
    let attested = f.create_unknown(3, 33 * USDC);
    let refunded = f.create_unknown(4, 44 * USDC);
    assert_eq!(f.total(), total);

    f.client.accept(&accepted, &f.recipient, &None, &0);
    assert_eq!(f.total(), total);
    f.client.decline(&declined, &f.recipient, &None, &0);
    assert_eq!(f.total(), total);
    let (att, vu) = f.accept_att(&attested, &f.recipient);
    f.client.accept(&attested, &f.recipient, &att, &vu);
    assert_eq!(f.total(), total);
    assert_eq!(f.escrow_bal(), 44 * USDC);

    f.set_time(T0 + DAY);
    f.client.refund(&refunded);
    assert_eq!(f.total(), total);
    assert_eq!(f.escrow_bal(), 0, "escrow ends with no USDC");
    assert_eq!(f.bal(&f.recipient), (11 + 33) * USDC);
    assert_eq!(f.bal(&f.sender), SENDER_FUNDS - (11 + 33) * USDC);
}

// ------------------------------------------------------------------------ get_claim

#[test]
fn get_claim_unknown_errors() {
    let f = Fixture::new();
    assert_eq!(f.client.try_get_claim(&f.id(5)), Err(Ok(Error::NoSuchClaim)));
}

// ---------------------------------------------------- real (non-mocked) auth checks

#[test]
fn create_claim_fails_without_sender_auth() {
    let f = Fixture::new();
    f.enforce_auth();
    let r = f.client.try_create_claim(&f.sender, &f.id(1), &None, &USDC);
    assert!(r.is_err());
    assert_eq!(f.escrow_bal(), 0);
    assert_eq!(f.bal(&f.sender), SENDER_FUNDS);
}

fn create_accept_auth<'a>(
    f: &'a Fixture,
    who: &'a Address,
    claim_id: &'a BytesN<32>,
    amount: i128,
    with_token_subcall: bool,
) -> MockAuth<'a> {
    let transfer_args = (f.sender.clone(), f.escrow.clone(), amount).into_val(&f.env);
    let transfer = MockAuthInvoke {
        contract: &f.usdc,
        fn_name: "transfer",
        args: transfer_args,
        sub_invokes: &[],
    };
    // Leaked slices keep the borrows simple in a test.
    let subs: &'a [MockAuthInvoke<'a>] = if with_token_subcall {
        std::boxed::Box::leak(std::vec![transfer].into_boxed_slice())
    } else {
        &[]
    };
    let invoke = std::boxed::Box::leak(std::boxed::Box::new(MockAuthInvoke {
        contract: &f.escrow,
        fn_name: "create_claim",
        args: (f.sender.clone(), claim_id.clone(), None::<Address>, amount).into_val(&f.env),
        sub_invokes: subs,
    }));
    MockAuth {
        address: who,
        invoke,
    }
}

#[test]
fn create_claim_succeeds_with_exactly_the_senders_auth_for_create_and_transfer() {
    let f = Fixture::new();
    f.enforce_auth();
    let claim_id = f.id(1);
    f.env
        .mock_auths(&[create_accept_auth(&f, &f.sender, &claim_id, USDC, true)]);
    f.client.create_claim(&f.sender, &claim_id, &None, &USDC);
    assert_eq!(f.escrow_bal(), USDC);
}

#[test]
fn create_claim_fails_if_the_sender_did_not_authorise_the_token_transfer() {
    let f = Fixture::new();
    f.enforce_auth();
    let claim_id = f.id(1);
    f.env
        .mock_auths(&[create_accept_auth(&f, &f.sender, &claim_id, USDC, false)]);
    let r = f.client.try_create_claim(&f.sender, &claim_id, &None, &USDC);
    assert!(r.is_err());
    assert_eq!(f.escrow_bal(), 0);
}

#[test]
fn create_claim_fails_if_someone_else_authorises_the_sender_funds() {
    let f = Fixture::new();
    f.enforce_auth();
    let claim_id = f.id(1);
    let attacker = Address::generate(&f.env);
    f.env
        .mock_auths(&[create_accept_auth(&f, &attacker, &claim_id, USDC, true)]);
    assert!(f
        .client
        .try_create_claim(&f.sender, &claim_id, &None, &USDC)
        .is_err());
    assert_eq!(f.bal(&f.sender), SENDER_FUNDS);
}

fn accept_auth<'a>(f: &'a Fixture, who: &'a Address, claim_id: &BytesN<32>) -> MockAuth<'a> {
    let invoke = std::boxed::Box::leak(std::boxed::Box::new(MockAuthInvoke {
        contract: &f.escrow,
        fn_name: "accept",
        args: (
            claim_id.clone(),
            f.recipient.clone(),
            None::<BytesN<64>>,
            0u64,
        )
            .into_val(&f.env),
        sub_invokes: &[],
    }));
    MockAuth {
        address: who,
        invoke,
    }
}

#[test]
fn accept_known_recipient_fails_without_recipient_auth() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    f.enforce_auth();
    assert!(f.client.try_accept(&d, &f.recipient, &None, &0).is_err());
    assert_eq!(f.bal(&f.recipient), 0);
    assert_eq!(f.state(&d), ClaimState::Open);
}

#[test]
fn accept_known_recipient_fails_when_only_another_account_authorises() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    f.enforce_auth();
    let attacker = Address::generate(&f.env);
    f.env.mock_auths(&[accept_auth(&f, &attacker, &d)]);
    assert!(f.client.try_accept(&d, &f.recipient, &None, &0).is_err());
    assert_eq!(f.escrow_bal(), USDC);
}

#[test]
fn accept_known_recipient_succeeds_with_the_recipients_own_auth() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    f.enforce_auth();
    f.env.mock_auths(&[accept_auth(&f, &f.recipient, &d)]);
    f.client.accept(&d, &f.recipient, &None, &0);
    assert_eq!(f.bal(&f.recipient), USDC);
}

#[test]
fn decline_known_recipient_fails_without_recipient_auth() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    f.enforce_auth();
    assert!(f.client.try_decline(&d, &f.recipient, &None, &0).is_err());
    assert_eq!(f.state(&d), ClaimState::Open);
}

#[test]
fn the_sender_cannot_decline_on_the_recipients_behalf() {
    let f = Fixture::new();
    let d = f.create_known(1, USDC);
    f.enforce_auth();
    // Sender authorises a decline naming the real recipient: still not enough.
    let invoke = std::boxed::Box::leak(std::boxed::Box::new(MockAuthInvoke {
        contract: &f.escrow,
        fn_name: "decline",
        args: (d.clone(), f.recipient.clone(), None::<BytesN<64>>, 0u64).into_val(&f.env),
        sub_invokes: &[],
    }));
    f.env.mock_auths(&[MockAuth {
        address: &f.sender,
        invoke,
    }]);
    assert!(f.client.try_decline(&d, &f.recipient, &None, &0).is_err());
}

// --------------------------------------------------------------------------- digest

/// Builds the attestation message with plain std, independent of the host.
fn reference_digest(
    op: u8,
    contract: &str,
    claim_id: &[u8; 32],
    recipient: &str,
    valid_until: u64,
) -> [u8; 32] {
    assert_eq!(contract.len(), 56);
    assert_eq!(recipient.len(), 56);
    let mut msg: Vec<u8> = Vec::new();
    msg.extend_from_slice(b"hiy-escrow-v1");
    msg.push(op);
    msg.extend_from_slice(contract.as_bytes());
    msg.extend_from_slice(claim_id);
    msg.extend_from_slice(recipient.as_bytes());
    msg.extend_from_slice(&valid_until.to_be_bytes());
    assert_eq!(msg.len(), 13 + 1 + 56 + 32 + 56 + 8);
    Sha256::digest(&msg).into()
}

fn vector_claim_id() -> [u8; 32] {
    let mut b = [0u8; 32];
    for (i, v) in b.iter_mut().enumerate() {
        *v = i as u8;
    }
    b
}

#[test]
fn digest_matches_independent_sha256() {
    let f = Fixture::build(Some(VECTOR_ESCROW));
    let claim_id = BytesN::from_array(&f.env, &vector_claim_id());
    let recipient = Address::from_str(&f.env, VECTOR_RECIPIENT);

    for op in [OP_ACCEPT, OP_DECLINE] {
        let got = attestation_digest_for(
            &f.env,
            &f.escrow,
            op,
            &claim_id,
            &recipient,
            VECTOR_VALID_UNTIL,
        )
        .unwrap();
        let want = reference_digest(
            op,
            VECTOR_ESCROW,
            &vector_claim_id(),
            VECTOR_RECIPIENT,
            VECTOR_VALID_UNTIL,
        );
        assert_eq!(got.to_array(), want);
    }
}

#[test]
fn digest_inside_the_contract_equals_the_explicit_form() {
    let f = Fixture::new();
    let claim_id = f.id(3);
    let explicit =
        attestation_digest_for(&f.env, &f.escrow, OP_ACCEPT, &claim_id, &f.recipient, 1234).unwrap();
    let inside = f.env.as_contract(&f.escrow, || {
        attestation_digest(&f.env, OP_ACCEPT, &claim_id, &f.recipient, 1234).unwrap()
    });
    assert_eq!(explicit, inside);
}

#[test]
fn digest_changes_with_every_input() {
    let f = Fixture::new();
    let d1 = f.id(1);
    let d2 = f.id(2);
    let other = Address::generate(&f.env);
    let base = attestation_digest_for(&f.env, &f.escrow, OP_ACCEPT, &d1, &f.recipient, 100).unwrap();
    let variants = [
        attestation_digest_for(&f.env, &f.escrow, OP_DECLINE, &d1, &f.recipient, 100).unwrap(),
        attestation_digest_for(&f.env, &f.escrow, OP_ACCEPT, &d2, &f.recipient, 100).unwrap(),
        attestation_digest_for(&f.env, &f.escrow, OP_ACCEPT, &d1, &other, 100).unwrap(),
        attestation_digest_for(&f.env, &f.escrow, OP_ACCEPT, &d1, &f.recipient, 101).unwrap(),
        attestation_digest_for(&f.env, &other, OP_ACCEPT, &d1, &f.recipient, 100).unwrap(),
    ];
    for v in variants {
        assert_ne!(v, base);
    }
}

/// Fixed inputs, fixed seed, deterministic escrow address: the same bytes every
/// run. Pins the digests and writes the vector the TypeScript relay tests reuse.
#[test]
fn attestation_vector_is_pinned_and_written_for_the_relay() {
    let f = Fixture::build(Some(VECTOR_ESCROW));
    assert_eq!(
        f.escrow.to_string(),
        soroban_sdk::String::from_str(&f.env, VECTOR_ESCROW)
    );
    let claim_id_bytes = vector_claim_id();
    let claim_id = BytesN::from_array(&f.env, &claim_id_bytes);
    let recipient = Address::from_str(&f.env, VECTOR_RECIPIENT);

    let claim = attestation_digest_for(
        &f.env,
        &f.escrow,
        OP_ACCEPT,
        &claim_id,
        &recipient,
        VECTOR_VALID_UNTIL,
    )
    .unwrap();
    let decline = attestation_digest_for(
        &f.env,
        &f.escrow,
        OP_DECLINE,
        &claim_id,
        &recipient,
        VECTOR_VALID_UNTIL,
    )
    .unwrap();
    let accept_sig = f.attester.sign(&claim.to_array()).to_bytes();
    let decline_sig = f.attester.sign(&decline.to_array()).to_bytes();

    assert_eq!(hex(&claim.to_array()), VECTOR_CLAIM_DIGEST);
    assert_eq!(hex(&decline.to_array()), VECTOR_DECLINE_DIGEST);

    let json = format!(
        "{{\n  \"description\": \"Escrow attestation vector. message = sha256(\\\"hiy-escrow-v1\\\" || op || contractStrkey(56 ascii) || claimId(32) || recipientStrkey(56 ascii) || validUntil(u64 big-endian)); op 0x01 accept, 0x02 decline; signature = ed25519 over the 32-byte digest. Generated by contracts/escrow/src/test.rs (attestation_vector_is_pinned_and_written_for_the_relay). TEST KEY ONLY, never use this seed anywhere real.\",\n  \"contract\": \"{VECTOR_ESCROW}\",\n  \"claimId\": \"{}\",\n  \"recipient\": \"{VECTOR_RECIPIENT}\",\n  \"validUntil\": {VECTOR_VALID_UNTIL},\n  \"acceptDigest\": \"{}\",\n  \"declineDigest\": \"{}\",\n  \"attesterSeedHex\": \"{}\",\n  \"attesterPublicKeyHex\": \"{}\",\n  \"acceptSignature\": \"{}\",\n  \"declineSignature\": \"{}\"\n}}\n",
        hex(&claim_id_bytes),
        hex(&claim.to_array()),
        hex(&decline.to_array()),
        hex(&ATTESTER_SEED),
        hex(f.attester.verifying_key().as_bytes()),
        hex(&accept_sig),
        hex(&decline_sig),
    );
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../docs/vectors/escrow-attestation.json");
    std::fs::write(path, json).expect("write vector file");
}

#[test]
fn vector_signatures_release_funds_on_the_vector_contract() {
    // End to end with the exact vector inputs: claim id 00..1f, recipient C...,
    // contract at the fixed address, signing with the fixed seed.
    let f = Fixture::build(Some(VECTOR_ESCROW));
    f.set_time(VECTOR_VALID_UNTIL - 100);
    let claim_id = BytesN::from_array(&f.env, &vector_claim_id());
    let recipient = Address::from_str(&f.env, VECTOR_RECIPIENT);
    f.client.create_claim(&f.sender, &claim_id, &None, &USDC);

    let sig = f.attest(OP_ACCEPT, &claim_id, &recipient, VECTOR_VALID_UNTIL);
    f.client
        .accept(&claim_id, &recipient, &Some(sig), &VECTOR_VALID_UNTIL);
    assert_eq!(f.bal(&recipient), USDC);
}

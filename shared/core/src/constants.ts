/** The Default context rule is the first one added by the account constructor, so its id is 0. */
export const DEFAULT_CONTEXT_RULE_ID = 0;

/** NIST P-256 group order n, and floor(n / 2). A valid Soroban signature has s <= HALF_ORDER. */
export const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
export const P256_HALF_ORDER = P256_ORDER >> 1n;

/** WebAuthn authenticator data flags: user present, user verified. */
export const FLAG_UP = 0x01;
export const FLAG_UV = 0x04;

/** The OZ account rejects `key_data` longer than 256 bytes (MAX_EXTERNAL_KEY_SIZE). */
export const MAX_KEY_DATA_BYTES = 256;

/**
 * The address the factory gives an account, computed offline (D-015, D-033). The Swift client does the
 * same computation; this is the independent TypeScript version that checks it. The relay server never
 * calls it: it asks the chain (`predict_address`). It exists so the formula is tested against recorded
 * vectors on both sides and against the live chain (`npm run vectors:address`).
 *
 *   signer     = Vec[Symbol("External"), Address(verifier), Bytes(keyData)]
 *   chain_salt = sha256(XDR(ScVal Vec[ Vec[signer], Map{}, u32 salt ]))
 *   address    = sha256(XDR(HashIdPreimage::ContractId{ sha256(passphrase),
 *                  ContractIdPreimage::Address{ factory, chain_salt } }))
 *
 * The smart-account wasm hash is not an input.
 */
import { Address, StrKey, xdr } from "@stellar/stellar-sdk";
import { externalSignerScVal, sha256 } from "./smartAccount.js";

export interface AccountAddressInput {
  passphrase: string;
  factory: string;
  verifier: string;
  /** `publicKey65 || credentialId`. */
  keyData: Uint8Array;
  salt: number;
}

export function chainSalt(verifier: string, keyData: Uint8Array, salt: number): Buffer {
  if (!Number.isInteger(salt) || salt < 0 || salt > 0xffff_ffff) throw new RangeError("salt must be a u32");
  const signers = xdr.ScVal.scvVec([externalSignerScVal(verifier, keyData)]);
  const policies = xdr.ScVal.scvMap([]);
  return sha256(xdr.ScVal.scvVec([signers, policies, xdr.ScVal.scvU32(salt)]).toXDR());
}

export function predictAccountAddress(input: AccountAddressInput): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: sha256(Buffer.from(input.passphrase, "utf8")),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: new Address(input.factory).toScAddress(),
          salt: chainSalt(input.verifier, input.keyData, input.salt),
        }),
      ),
    }),
  );
  return StrKey.encodeContract(sha256(preimage.toXDR()));
}

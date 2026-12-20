/**
 * The account address, computed in the browser with no network (D-015, D-033):
 *
 *   signer     = Vec[Symbol("External"), Address(verifier), Bytes(keyData)]
 *   chain_salt = sha256(XDR(ScVal Vec[ Vec[signer], Map{}, u32 salt ]))
 *   address    = strkey(sha256(XDR(HashIdPreimage::ContractId{ sha256(passphrase),
 *                  ContractIdPreimage::Address{ factory, chain_salt } })))
 */
import { Address, StrKey, xdr } from "@stellar/stellar-sdk/base";
import { sha256, utf8 } from "./bytes.ts";
import { externalSignerScVal } from "./xdrHelpers.ts";

export interface AccountAddressInput {
  passphrase: string;
  factory: string;
  verifier: string;
  /** `publicKey65 || credentialId`. */
  keyData: Uint8Array;
  salt: number;
}

export function chainSalt(verifier: string, keyData: Uint8Array, salt: number): Uint8Array {
  if (!Number.isInteger(salt) || salt < 0 || salt > 0xffff_ffff) throw new RangeError("salt must be a u32");
  const signers = xdr.ScVal.scvVec([externalSignerScVal(verifier, keyData)]);
  const policies = xdr.ScVal.scvMap([]);
  return sha256(xdr.ScVal.scvVec([signers, policies, xdr.ScVal.scvU32(salt)]).toXDR());
}

export function predictAccountAddress(input: AccountAddressInput): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: sha256(utf8(input.passphrase)),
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

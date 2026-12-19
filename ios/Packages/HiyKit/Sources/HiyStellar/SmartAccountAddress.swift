import CryptoKit
import Foundation
import HiyCore
import stellarsdk

/// The address the account factory gives a passkey's smart account, computed on the device (D-015, D-033).
/// The relay's `/predict` is only a cross-check of this value; the app never adopts an address it did not
/// compute itself.
///
///     signer     = Vec[Symbol("External"), Address(verifier), Bytes(publicKey65 || credentialId)]
///     chain_salt = sha256(XDR(ScVal Vec[ Vec[signer], Map{}, U32(salt) ]))
///     address    = strkey(sha256(XDR(HashIDPreimage.contractID(
///                      networkID: sha256(passphrase),
///                      ContractIDPreimage.fromAddress(factory, chain_salt)))))
///
/// The smart-account wasm hash is not an input, so a redeploy of the wasm does not move addresses.
/// `docs/vectors/address-derivation.json` pins the result against the real e2e account and against the
/// factory's own `predict_address` on testnet.
public enum SmartAccountAddress {
    /// The relay deploys every account with this salt (one account per passkey, D-027).
    public static let relaySalt: UInt32 = 0

    /// The 32-byte value the factory feeds to the deployer.
    public static func chainSalt(signer: WebAuthnSigner, salt: UInt32 = relaySalt) throws -> Data {
        let signers = SCValXDR.vec([try signer.scVal()])
        let policies = SCValXDR.map([])
        let saltData = SCValXDR.vec([signers, policies, .u32(salt)])
        return Data(SHA256.hash(data: try xdrBytes(saltData)))
    }

    public static func derive(
        passphrase: String,
        factory: StellarAddress,
        signer: WebAuthnSigner,
        salt: UInt32 = relaySalt
    ) throws -> StellarAddress {
        guard factory.kind == .contract else { throw SmartAccountAddressError.factoryNotContract }
        let preimage = HashIDPreimageXDR.contractID(
            HashIDPreimageContractIDXDR(
                networkID: WrappedData32(Data(SHA256.hash(data: Data(passphrase.utf8)))),
                contractIDPreimage: .fromAddress(
                    ContractIDPreimageFromAddressXDR(
                        address: try factory.scAddress(),
                        salt: WrappedData32(try chainSalt(signer: signer, salt: salt))))))
        return try StellarAddress(kind: .contract, payload: Data(SHA256.hash(data: try xdrBytes(preimage))))
    }

    /// The address for one passkey on one network: the network's factory and verifier, the relay's salt.
    public static func derive(
        network: NetworkConfig,
        publicKey65: Data,
        credentialID: Data,
        salt: UInt32 = relaySalt
    ) throws -> StellarAddress {
        let signer = try WebAuthnSigner(verifier: network.webauthnVerifier, publicKey65: publicKey65, credentialID: credentialID)
        return try derive(passphrase: network.passphrase, factory: network.accountFactory, signer: signer, salt: salt)
    }
}

public enum SmartAccountAddressError: Error, Equatable, Sendable {
    case factoryNotContract
}

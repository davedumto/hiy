import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { predictAccountAddress, chainSalt } from "./accountAddress.js";
import { generateSoftwarePasskey, webAuthnKeyData } from "./smartAccount.js";

const vector = JSON.parse(readFileSync(fileURLToPath(new URL("../../docs/vectors/auth-digest.json", import.meta.url)), "utf8"));
const inputs = vector.inputs;
const passphrase: string = vector.network.passphrase ?? "Test SDF Network ; September 2015";

describe("predictAccountAddress", () => {
  it("reproduces the address of the account the e2e run deployed (golden vector)", () => {
    const keyData = Buffer.from(inputs.keyData, "hex");
    assert.equal(keyData.toString("hex"), inputs.publicKey65 + inputs.credentialId, "keyData is publicKey65 || credentialId");
    const address = predictAccountAddress({
      passphrase,
      factory: inputs.factoryContract,
      verifier: inputs.verifierContract,
      keyData,
      salt: inputs.factorySalt,
    });
    assert.equal(address, inputs.smartAccount);
  });

  it("changes with every input: salt, credential id, public key, verifier, factory, network", () => {
    const base = { passphrase, factory: inputs.factoryContract, verifier: inputs.verifierContract, keyData: Buffer.from(inputs.keyData, "hex"), salt: 0 };
    const reference = predictAccountAddress(base);
    const other = generateSoftwarePasskey();
    const variants = {
      salt: { ...base, salt: 1 },
      credentialId: { ...base, keyData: webAuthnKeyData(Buffer.from(inputs.publicKey65, "hex"), Buffer.from("00", "hex")) },
      publicKey: { ...base, keyData: webAuthnKeyData(other.publicKey65, Buffer.from(inputs.credentialId, "hex")) },
      verifier: { ...base, verifier: inputs.factoryContract },
      factory: { ...base, factory: inputs.verifierContract },
      network: { ...base, passphrase: "Public Global Stellar Network ; September 2015" },
    };
    for (const [name, input] of Object.entries(variants)) assert.notEqual(predictAccountAddress(input), reference, name);
  });

  it("is deterministic and starts with C", () => {
    const keyData = webAuthnKeyData(generateSoftwarePasskey().publicKey65, Buffer.alloc(16, 7));
    const input = { passphrase, factory: inputs.factoryContract, verifier: inputs.verifierContract, keyData, salt: 0 };
    assert.equal(predictAccountAddress(input), predictAccountAddress(input));
    assert.match(predictAccountAddress(input), /^C[A-Z2-7]{55}$/);
  });

  it("refuses a salt that is not a u32", () => {
    const keyData = Buffer.from(inputs.keyData, "hex");
    for (const salt of [-1, 2 ** 32, 1.5, Number.NaN]) assert.throws(() => chainSalt(inputs.verifierContract, keyData, salt), /u32/);
    assert.doesNotThrow(() => chainSalt(inputs.verifierContract, keyData, 0xffff_ffff));
  });
});

import {
  Account,
  Asset,
  FeeBumpTransaction,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-base";
import { describe, expect, it } from "vitest";

import {
  assertSignedMatchesBuilt,
  describeSignedWithdrawal,
  SIGNED_TX_MISMATCH_MESSAGE,
  signedTxHashOf,
} from "./signedTxCheck";

const kp = Keypair.random();
const dest = Keypair.random().publicKey();

function build(amount: string) {
  return new TransactionBuilder(new Account(kp.publicKey(), "1"), {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.payment({ destination: dest, asset: Asset.native(), amount }))
    .setTimeout(300)
    .build();
}

describe("assertSignedMatchesBuilt", () => {
  it("accepts the same transaction once signed", () => {
    const tx = build("10");
    const unsigned = tx.toXDR();
    tx.sign(kp);
    expect(() => assertSignedMatchesBuilt(unsigned, tx.toXDR(), Networks.TESTNET)).not.toThrow();
  });

  it("rejects a tampered envelope", () => {
    const unsigned = build("10").toXDR();
    const other = build("9999");
    other.sign(kp);
    expect(() => assertSignedMatchesBuilt(unsigned, other.toXDR(), Networks.TESTNET)).toThrow(
      SIGNED_TX_MISMATCH_MESSAGE,
    );
  });

  it("rejects an unsigned or wrongly signed envelope", () => {
    const tx = build("10");
    const unsigned = tx.toXDR();
    expect(() => assertSignedMatchesBuilt(unsigned, unsigned, Networks.TESTNET)).toThrow();
    tx.sign(Keypair.random());
    expect(() => assertSignedMatchesBuilt(unsigned, tx.toXDR(), Networks.TESTNET)).toThrow();
  });
});

describe("signedTxHashOf", () => {
  it("returns the hash of a known signed envelope XDR", () => {
    const tx = build("10");
    tx.sign(kp);
    expect(signedTxHashOf(tx.toXDR(), Networks.TESTNET)).toBe(tx.hash().toString("hex"));
  });

  it("returns null for unparseable XDR", () => {
    expect(signedTxHashOf("not-xdr", Networks.TESTNET)).toBeNull();
  });
});

describe("describeSignedWithdrawal", () => {
  it("throws when the transaction source does not match the expected account", () => {
    const tx = build("10");
    tx.sign(kp);
    const otherSource = Keypair.random().publicKey();
    expect(() => describeSignedWithdrawal(tx.toXDR(), Networks.TESTNET, otherSource)).toThrow();
  });

  it("rejects fee-bump envelopes unless explicitly opted in", () => {
    const inner = build("10");
    inner.sign(kp);
    const feeBump = new FeeBumpTransaction(
      kp.publicKey(),
      "200",
      inner,
      Networks.TESTNET,
    );
    feeBump.sign(kp);
    const xdr = feeBump.toXDR();

    expect(() => describeSignedWithdrawal(xdr, Networks.TESTNET, kp.publicKey())).toThrow();
    expect(() =>
      describeSignedWithdrawal(xdr, Networks.TESTNET, kp.publicKey(), { allowFeeBump: true }),
    ).not.toThrow();
  });
});

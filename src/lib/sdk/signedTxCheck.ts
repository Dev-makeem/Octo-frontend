import {
  FeeBumpTransaction,
  Keypair,
  Transaction,
  TransactionBuilder,
} from "@stellar/stellar-base";
import { baseAccountOf } from "@/lib/stellar/address";

export const SIGNED_TX_SOURCE_MISMATCH_MESSAGE =
  "This transaction was not created by your wallet account. Nothing was sent.";

export const FEE_BUMP_NOT_SUPPORTED_MESSAGE =
  "Fee-bump transactions are not supported here. Nothing was sent.";

interface ParseTxOptions {
  /** When true, unwrap a fee-bump envelope to its inner transaction instead of throwing. */
  allowFeeBump?: boolean;
}

function parseTx(xdr: string, passphrase: string, opts: ParseTxOptions = {}): Transaction {
  const decoded = TransactionBuilder.fromXDR(xdr, passphrase);
  if (decoded instanceof Transaction) return decoded;
  if (decoded instanceof FeeBumpTransaction) {
    if (!opts.allowFeeBump) throw new Error(FEE_BUMP_NOT_SUPPORTED_MESSAGE);
    return decoded.innerTransaction;
  }
  throw new Error(FEE_BUMP_NOT_SUPPORTED_MESSAGE);
}

/** Throw unless `tx` was sourced from `expectedSource` (wallet address). */
export function assertSourceMatches(tx: Transaction, expectedSource: string): void {
  if (baseAccountOf(tx.source) !== baseAccountOf(expectedSource)) {
    throw new Error(SIGNED_TX_SOURCE_MISMATCH_MESSAGE);
  }
}

/** True when at least one signature on `tx` verifies against the source account's key. */
export function verifySourceSignature(tx: Transaction): boolean {
  const signer = Keypair.fromPublicKey(baseAccountOf(tx.source));
  const hash = tx.hash();
  return tx.signatures.some((sig) => signer.verify(hash, sig.signature()));
}

export const SIGNED_TX_MISMATCH_MESSAGE =
  "Freighter returned a different transaction than the one you approved. Nothing was sent.";

/**
 * Throw unless `signedXdr` is the same transaction as `unsignedXdr` (equal hash; signatures do
 * not change the hash) and carries a valid signature from its source account.
 */
export function assertSignedMatchesBuilt(
  unsignedXdr: string,
  signedXdr: string,
  passphrase: string,
): void {
  let ok = false;
  try {
    const built = parseTx(unsignedXdr, passphrase);
    const signed = parseTx(signedXdr, passphrase);
    ok = built.hash().equals(signed.hash()) && verifySourceSignature(signed);
  } catch {
    ok = false;
  }
  if (!ok) throw new Error(SIGNED_TX_MISMATCH_MESSAGE);
}

/** Hash of a signed transaction envelope as lowercase hex, or null when it can't be parsed. */
export function signedTxHashOf(signedXdr: string, passphrase: string): string | null {
  try {
    return parseTx(signedXdr, passphrase).hash().toString("hex");
  } catch {
    return null;
  }
}

/**
 * Decode a signed withdrawal XDR for the OTP confirmation screen. Throws when the envelope is a
 * fee-bump (unless `allowFeeBump` is explicitly set) or when the transaction source is not the
 * wallet's own account.
 */
export function describeSignedWithdrawal(
  signedXdr: string,
  passphrase: string,
  expectedSource: string,
  opts: ParseTxOptions = {},
): Transaction {
  const tx = parseTx(signedXdr, passphrase, opts);
  assertSourceMatches(tx, expectedSource);
  return tx;
}

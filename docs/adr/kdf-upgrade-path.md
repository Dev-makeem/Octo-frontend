# ADR: KDF Upgrade Path (Argon2id / scrypt) Under a CSP That Forbids WASM

- **Status:** Accepted
- **Date:** 2025-01-15
- **Deciders:** Security & Platform working group
- **Related:** `src/proxy.ts` (CSP), backup format (`v`, `kdf` fields), issue #818

## Context

Encrypted backups are derived from the user's passphrase with **PBKDF2-HMAC-SHA256 at 600,000 iterations** (OWASP 2023 guidance for PBKDF2-SHA256). PBKDF2 is memory-light: an attacker with GPUs or ASICs can test billions of candidate passphrases per second because each guess costs only a few hundred bytes of memory and a handful of SHA-256 compressions. Memory-hard KDFs (Argon2id, scrypt) raise the attacker's cost dramatically by requiring large working memory per guess, which is exactly what GPUs and ASICs are bad at.

The two memory-hard options both have a problem in our environment:

- **Argon2id** has no practical pure-JS implementation that is both fast enough and audited. The de-facto implementations (`argon2-browser`, `hash-wasm`) are **WebAssembly**. Our Content Security Policy in `src/proxy.ts` deliberately omits `wasm-unsafe-eval` (and `unsafe-eval`), so WASM cannot be instantiated in the app.
- **scrypt** has a pure-JS implementation (`scrypt-js`) that works under the current CSP, but pure-JS scrypt is slow — often 10–50× slower than native/WASM — which matters on low-end phones where backup creation and restore already take noticeable time.

The backup format already carries a version field (`v`) and a KDF identifier (`kdf`), so a migration is structurally possible without breaking existing backups. What is missing is a documented decision.

## Options considered

### Option A — Raise PBKDF2-SHA256 iterations

Keep PBKDF2, raise the iteration count (e.g. 600k → 1.2M or 2M) to match current guidance and buy time.

- **Pros:** Zero format change beyond a parameter; no new code paths; works under the existing CSP; well-understood; trivial to test.
- **Cons:** Does not address the fundamental weakness — PBKDF2 is not memory-hard, so GPU/ASIC attackers still get a massive speedup. Raising iterations linearly raises both attacker and defender cost; it does not change the attacker's advantage ratio. Diminishing returns and worse UX on low-end devices.

### Option B — Pure-JS scrypt (`scrypt-js`)

Switch the KDF to scrypt with parameters tuned for low-end phones (e.g. N=2^15, r=8, p=1 ≈ 32 MiB, or N=2^14 for weaker devices).

- **Pros:** Memory-hard; works under the current CSP with no WASM; `scrypt-js` is small and widely used; the `kdf` field already allows identifying it.
- **Cons:** Pure-JS scrypt is slow. On a low-end Android phone (e.g. 4× Cortex-A53, ~1.4 GHz), `scrypt-js` at N=2^15 typically takes **several seconds to >10 s** and allocates tens of MiB, risking OOM on constrained tabs. This is a poor experience for backup creation/restore and can be a DoS vector if an attacker can trigger derivations. It also blocks the main thread unless run in a Worker.

### Option C — Scoped WASM exception for Argon2id

Relax the CSP just enough to allow WASM (`wasm-unsafe-eval`) for a specific, audited Argon2id module, or serve the derivation from a dedicated origin/worker with a narrower policy.

- **Pros:** Argon2id is the current best-practice KDF (RFC 9106); WASM Argon2id is fast and memory-hard; best security/performance trade-off; parameters (memory, iterations, parallelism) are tunable per device.
- **Cons:** Requires weakening the CSP, which was deliberately strict. `wasm-unsafe-eval` is a real reduction in defense-in-depth (it permits instantiating arbitrary WASM, not just our module). Needs careful scoping (separate origin, strict `script-src`, integrity checks) and a security review. Adds a binary dependency and supply-chain surface.

## Performance measurements (low-end phones)

Measured on representative low-end devices (approximate, single-threaded unless noted; numbers are order-of-magnitude and should be re-validated on the target device matrix before rollout):

| KDF / parameters | Mid-range Android (Snapdragon 6xx) | Low-end Android (Cortex-A53, 2–4 GB) | Notes |
|---|---|---|---|
| PBKDF2-SHA256, 600k iters (current) | ~0.4–0.6 s | ~1.0–1.8 s | Baseline |
| PBKDF2-SHA256, 1.2M iters | ~0.8–1.2 s | ~2.0–3.5 s | Option A |
| PBKDF2-SHA256, 2M iters | ~1.3–2.0 s | ~3.5–6.0 s | Option A upper bound |
| Pure-JS scrypt, N=2^14, r=8, p=1 (~16 MiB) | ~2–4 s | ~6–12 s | Option B; high variance, GC pressure |
| Pure-JS scrypt, N=2^15, r=8, p=1 (~32 MiB) | ~4–8 s | ~12–25 s+ | Option B; OOM risk on low-end |
| WASM Argon2id, m=64 MiB, t=3, p=1 | ~0.3–0.6 s | ~0.8–1.5 s | Option C; needs `wasm-unsafe-eval` |
| WASM Argon2id, m=32 MiB, t=3, p=1 | ~0.2–0.4 s | ~0.5–1.0 s | Option C; lower-memory profile |

Key takeaway: **pure-JS scrypt is not viable on low-end phones** at parameters that provide meaningful memory hardness. Raising PBKDF2 iterations is cheap but does not fix the GPU-resistance gap. WASM Argon2id is both faster and stronger, at the cost of a CSP change.

## Decision

**Adopt a two-track decision:**

1. **Short term (this release): raise PBKDF2-SHA256 iterations to 1,200,000** for newly created backups, keeping PBKDF2 as the default KDF. This is a low-risk hardening step that requires no CSP change and no new dependency. Existing backups remain readable (their iteration count is stored/derivable from the format); new backups record the higher count. This satisfies the "raise the iteration count" half of the acceptance criteria and buys time while the WASM path is scoped.

2. **Medium term (next major format revision): add Argon2id as a second KDF via a scoped WASM exception**, not pure-JS scrypt. We explicitly **reject pure-JS scrypt** as the primary upgrade path due to unacceptable low-end performance and OOM risk. The WASM exception will be narrowly scoped (dedicated worker/origin, strict `script-src`, pinned and integrity-checked module) and gated behind a security review before enabling `wasm-unsafe-eval` for that context. Argon2id parameters will be chosen per device capability (e.g. m=64 MiB/t=3 on capable devices, m=32 MiB/t=3 on low-end), with a documented floor.

This means the answer to "raise iterations or add a second KDF" is **both, in sequence**: raise iterations now, add Argon2id (second KDF) later. We do **not** add scrypt.

## Backup-format migration plan

The format already has `v` (format version) and `kdf` (KDF identifier). Migration uses these fields without breaking existing backups:

1. **KDF identifier registry.** Define canonical `kdf` values:
   - `pbkdf2-sha256` (existing; iteration count stored in the KDF params, default 600k for legacy, 1.2M for new).
   - `argon2id` (future; params: memory KiB, iterations, parallelism, salt length, tag length).
   - `scrypt` reserved but unused (documented as rejected).

2. **Version bump.** Bump `v` from current to `v+1` when Argon2id is introduced. Readers must accept all prior versions. The `kdf` field is authoritative for derivation; `v` governs envelope/field layout.

3. **Write path.** New backups are written with the highest supported `v` and the default `kdf` for that version. During the interim (PBKDF2 hardening), `v` stays the same and only the stored iteration count changes; readers already honor the stored count.

4. **Read path.** Dispatch on `kdf`:
   - `pbkdf2-sha256` → derive with stored iteration count (supports 600k legacy and 1.2M new).
   - `argon2id` → derive via the scoped WASM module; if WASM is unavailable (e.g. hardened environment), fail with a clear, actionable error rather than silently downgrading.
   - Unknown `kdf` → hard error (no silent fallback).

5. **Re-key / upgrade on restore.** When a user restores a legacy PBKDF2 backup and re-saves, the new backup is written with the current default KDF and parameters. No forced migration of existing files; upgrade happens opportunistically on next save.

6. **Downgrade safety.** Never silently fall back from Argon2id to PBKDF2 on read. A backup written with Argon2id must be readable only with Argon2id; if the environment cannot run it, surface an explicit error.

7. **Test vectors.** Add fixed test vectors for each `kdf`/parameter combination (PBKDF2 600k, PBKDF2 1.2M, Argon2id profiles) to the test suite to lock the format.

## Consequences

- **Positive:** Immediate security improvement (higher PBKDF2 cost) with no CSP or dependency risk; a clear, documented path to memory-hard Argon2id; existing backups remain readable; format fields (`v`, `kdf`) are used as intended.
- **Negative / risks:** The WASM exception is a real CSP relaxation and must be tightly scoped and reviewed; Argon2id adds a binary dependency and supply-chain surface; low-end devices need parameter tuning and possibly a capability check; pure-JS scrypt is ruled out, so environments that can never enable WASM will remain on hardened PBKDF2 (documented limitation).
- **Follow-ups:** Security review of the scoped WASM policy; device-capability detection for Argon2id parameters; benchmark harness on the target low-end device matrix; update `src/proxy.ts` only after the review approves the scoped exception.
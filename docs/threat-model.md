# Threat Model

This document describes the security properties of the browser wallet client: what it protects against, how, and what it explicitly does **not** protect against. It is a companion to [SECURITY.md](../SECURITY.md).

## Scope

The app is a client-side web application that runs entirely in the user's browser. It talks to a backend API over HTTPS and holds key material in page memory for the duration of a session. There is no native binary, no browser extension, and no server-side custody of user keys.

## Assets

| Asset | Where it lives | Lifetime |
| --- | --- | --- |
| **Mnemonic / seed phrase** | Component-scoped ref during wallet creation or recovery only | From generation/entry until the user confirms the reveal step, then dropped |
| **Wallet password** | Transient form state; used to derive the unlock key | Until the unlock/creation request completes |
| **Derived keys / signing material** | In-memory SDK state | For the unlocked session |
| **Session token** | In-memory SDK state (and, where configured, `sessionStorage`) | Until lock, logout, or idle timeout |
| **Signed transactions / messages** | In-memory, then sent to the network | Transient |

## Trust boundaries

1. **Browser tab ↔ user.** The user is assumed to be looking at the real origin over a trusted connection. Anything rendered in the tab is assumed visible to the user and to any extension with page access.
2. **Page ↔ browser extensions.** Extensions with host permissions can read DOM content, intercept network requests, and inject script. They are treated as **untrusted**.
3. **Page ↔ network.** All API traffic is assumed to traverse an untrusted network. TLS is required; the app does not pin certificates.
4. **Page ↔ server.** The server is trusted to relay requests and to be honest about chain state, but it is **not** trusted with key material. Keys never leave the browser.
5. **Page ↔ operating system.** The OS and its memory are treated as trusted for the purposes of this model (see [Non-goals](#non-goals-and-known-gaps)).

## Mitigations

### Key material never leaves the browser

Key derivation, signing, and address derivation all happen locally in the SDK. The mnemonic and password are never included in API request bodies, logs, or analytics.

- Key derivation and signing: [`src/lib/sdk/keys.ts`](../src/lib/sdk/keys.ts)
- Request construction that deliberately excludes secrets: [`src/lib/sdk/client.ts`](../src/lib/sdk/client.ts)

### Mnemonic handling during creation and recovery

The mnemonic is held in a `ref` scoped to the reveal component rather than in long-lived component state, and the reference is nulled when the user confirms the reveal step or when the component unmounts. This means the phrase is not reachable from React DevTools after confirmation and is not retained by closures for the remainder of the flow. The phrase is never logged or serialised into request payloads.

- Reveal component and ref lifecycle: [`src/components/dashboard/NewWalletClient.tsx`](../src/components/dashboard/NewWalletClient.tsx)

**Limitation:** JavaScript strings are immutable and cannot be zeroed. Dropping the reference removes the app's handle to the phrase, but the underlying bytes may persist in the JS heap until the garbage collector runs and the memory is reused. This mitigation reduces exposure; it does not guarantee erasure. See [Non-goals](#non-goals-and-known-gaps).

### Password handling and unlock

The wallet password is used to derive an unlock key and is not persisted. Unlock attempts are rate-limited client-side to slow down guessing on a shared machine.

- Unlock flow and derivation: [`src/lib/sdk/unlock.ts`](../src/lib/sdk/unlock.ts)

### Session token storage and lifetime

The session token is kept in memory and, where persistence across reloads is enabled, in `sessionStorage` (scoped to the tab and cleared when the tab closes). It is cleared on lock and logout.

- Token storage and clearing: [`src/lib/sdk/store.ts`](../src/lib/sdk/store.ts)

### Automatic idle lock

An idle timer locks the wallet after a period of inactivity, clearing derived keys and the session token from memory. Activity in other tabs does not extend the timer.

- Idle lock behaviour: [`src/components/dashboard/IdleLock.tsx`](../src/components/dashboard/IdleLock.tsx)

### Clipboard hygiene

Copy actions for sensitive values use a dedicated button that clears the clipboard after a short delay and avoids placing secrets in the DOM longer than necessary.

- Clipboard handling: [`src/components/CopyButton.tsx`](../src/components/CopyButton.tsx)

### Reduced secret exposure in the DOM

Secrets are rendered only in the specific step that requires them, are not placed in `data-*` attributes, and are not written to `console`, `localStorage`, or URL fragments.

- Client request/logging discipline: [`src/lib/sdk/client.ts`](../src/lib/sdk/client.ts)

## Threats considered

| Threat | Mitigation |
| --- | --- |
| **XSS in the app origin** | Secrets are short-lived and scoped to the step that needs them; the mnemonic ref is dropped on confirm/unmount; no secrets in `localStorage`; strict CSP recommended at deploy time. Residual risk: injected script running during the reveal step can read the phrase. |
| **Malicious browser extension** | Treated as untrusted. Extensions with page access can read anything rendered during the reveal step. Users are advised to use a clean profile. Residual risk: not fully mitigable from within the page. |
| **Shared computer** | Idle auto-lock, in-memory-only secrets, clipboard clearing, and no persistent mnemonic storage. Residual risk: a user who walks away mid-reveal exposes the phrase. |
| **Phishing** | The app never asks for a mnemonic outside the creation/recovery flow; recovery is initiated only from the app's own origin. Users are advised to verify the URL. Residual risk: a convincing clone on another origin is out of scope. |
| **Network attacker** | TLS for all API traffic; no key material on the wire. |
| **Malicious or compromised server** | Server never receives keys; it can only observe metadata (addresses, request timing). |
| **Token theft via `sessionStorage`** | Token is tab-scoped, cleared on lock/logout, and not shared across origins. Residual risk: XSS during an active session. |

## Non-goals and known gaps

The following are explicitly **out of scope** for this threat model:

- **Compromised operating system.** Malware, a kernel-level attacker, or a compromised browser binary can read process memory, keystrokes, and the clipboard. No client-side mitigation is possible.
- **Memory scraping / cold-boot attacks.** Secrets exist in JS heap memory while in use. An attacker with memory read access (debugger, crash dump, swap file, hibernation image) can recover them.
- **JavaScript string immutability.** Strings cannot be zeroed in place. Dropping references (as done for the mnemonic in [`NewWalletClient.tsx`](../src/components/dashboard/NewWalletClient.tsx)) limits reachability but does not guarantee the bytes are erased before GC. This is a platform limitation, not a bug.
- **Hardware-backed key storage.** Keys are not stored in a TPM, Secure Enclave, or hardware wallet. There is no secure element.
- **Side-channel attacks.** Timing and cache side channels against the JS crypto implementation are not mitigated.
- **Supply-chain compromise of dependencies.** Dependency integrity relies on lockfiles and review; it is not enforced at runtime.
- **Denial of service / availability.** The client does not defend against server-side outages or rate limiting beyond basic retry behaviour.
- **Physical coercion.** No duress features or plausible-deniability wallets.

## Reporting

Please report suspected vulnerabilities per [SECURITY.md](../SECURITY.md). Do not open public issues for security problems.
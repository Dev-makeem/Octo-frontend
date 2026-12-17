/**
 * Thin client for the octo REST API.
 *
 * All responses use the envelope `{ statusCode, message, data }`. `apiFetch` unwraps `data` on
 * success and throws an `ApiError` carrying the server message on failure.
 */

export const API_URL =
  process.env.NEXT_PUBLIC_OCTO_API_URL ?? "http://localhost:8080";

/** Default request timeout; long-running callers may override it explicitly. */
const DEFAULT_TIMEOUT_MS = 20_000;

/** Statuses that indicate a transient edge/gateway failure worth one retry on idempotent reads. */
const RETRYABLE_STATUSES = new Set([502, 503, 504]);

/** Base backoff for the single GET retry; jitter is added on top. */
const RETRY_BASE_DELAY_MS = 150;

/** Resolve after `ms`, rejecting promptly if `signal` aborts first. */
function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export class ApiError extends Error {
  status: number;
  /** Seconds to wait before retrying, parsed from a 429 `Retry-After` header when present. */
  retryAfterSeconds?: number;
  constructor(message: string, status: number, retryAfterSeconds?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    if (retryAfterSeconds !== undefined) this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * Parse a `Retry-After` header into a positive number of seconds.
 *
 * Accepts both delta-seconds (`"120"`) and HTTP-date forms (`"Wed, 21 Oct 2015 07:28:00 GMT"`).
 * Returns `undefined` when the header is missing or unparseable.
 */
function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!trimmed) return undefined;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) ? Math.max(1, Math.ceil(seconds)) : undefined;
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isNaN(dateMs)) return undefined;
  const seconds = Math.ceil((dateMs - Date.now()) / 1000);
  return Math.max(1, seconds);
}

/** The message of an error, or null when the value is not an Error. For callers that choose their own fallback. */
export function errorText(err: unknown): string | null {
  return err instanceof Error ? err.message : null;
}

/** Convert an unknown thrown value into a user-facing message; prefers ApiError, falls back to Error.message, then the caller's fallback. */
export function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return fallback;
}

type Envelope<T> = {
  statusCode: number;
  message: string;
  data: T;
};

/**
 * Tagged template that URL-encodes every interpolated value, so dynamic path segments can't
 * inject `/`, `..`, `?` or `#` and change the request path.
 */
export function path(
  strings: TemplateStringsArray,
  ...values: Array<string | number>
): string {
  return strings.reduce(
    (acc, str, i) =>
      i === 0 ? str : `${acc}${encodeURIComponent(String(values[i - 1]))}${str}`,
    "",
  );
}

/** Combine signals without relying on AbortSignal.any, which older browsers lack. */
function anySignal(signals: AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === "function") return AbortSignal.any(signals);
  const controller = new AbortController();
  const forward = (source: AbortSignal) => {
    if (source.aborted) {
      controller.abort(source.reason);
      return;
    }
    const onAbort = () => {
      source.removeEventListener("abort", onAbort);
      controller.abort(source.reason);
    };
    source.addEventListener("abort", onAbort, { once: true });
  };
  signals.forEach(forward);
  return controller.signal;
}

/** Build a timeout signal with the same TimeoutError reason as AbortSignal.timeout. */
function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("signal timed out", "TimeoutError")), ms);
  controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  return controller.signal;
}

/** True when a path has a `.`/`..` segment (raw or %2E-encoded), which URL parsing would resolve away. */
export function hasDotSegment(requestPath: string): boolean {
  const pathname = requestPath.split(/[?#]/, 1)[0] ?? "";
  return pathname.split("/").some((seg) => /^(\.|%2e){1,2}$/i.test(seg));
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit & {
    token?: string;
    signal?: AbortSignal;
    timeoutMs?: number;
    /**
     * Whether a 401 on this authenticated request means the session has expired.
     *
     * Defaults to `true`. Pass `false` for endpoints that verify a secret as part of the
     * request (e.g. `changePassword`, `disableTotp`): a wrong secret commonly answers 401,
     * and treating that as expiry would sign the user out and wipe local backups.
     */
    authFailureSignsOut?: boolean;
    /**
     * Retry idempotent GET requests once on network failure or 502/503/504.
     *
     * Defaults to `true`. Mutations (POST/PUT/PATCH/DELETE) never retry regardless of this flag.
     */
    retry?: boolean;
  } = {},
): Promise<T> {
  // An id like `..` would otherwise re-target the request at a different endpoint.
  if (hasDotSegment(path)) throw new ApiError("Invalid request path.", 400);
  const {
    token,
    signal: callerSignal,
    headers,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    authFailureSignsOut = true,
    retry = true,
    ...rest
  } = options;

  const method = (rest.method ?? "GET").toUpperCase();
  const canRetry = retry && method === "GET";
  const requestHeaders = {
    ...(rest.body !== undefined ? { "content-type": "application/json" } : {}),
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...headers,
  };

  const attempt = async (): Promise<Response> => {
    // Combine caller signal with a hard timeout so hung connections don't spin forever.
    const timeout = timeoutSignal(timeoutMs);
    const combined = callerSignal
      ? anySignal([callerSignal, timeout])
      : timeout;
    return fetch(`${API_URL}${path}`, {
      ...rest,
      signal: combined,
      headers: requestHeaders,
    });
  };

  let res: Response;
  try {
    res = await attempt();
  } catch (err) {
    // Map timeout/abort to a clear user-facing message.
    if (err instanceof DOMException && err.name === "TimeoutError") {
      throw new ApiError("Request timed out. Check your connection and try again.", 0);
    }
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err; // Let callers handle intentional cancellations.
    }
    if (!canRetry || callerSignal?.aborted) throw err;
    // Network failure on an idempotent read: wait a short jittered delay, then retry once.
    await delay(RETRY_BASE_DELAY_MS + Math.random() * RETRY_BASE_DELAY_MS, callerSignal);
    try {
      res = await attempt();
    } catch (retryErr) {
      if (retryErr instanceof DOMException && retryErr.name === "TimeoutError") {
        throw new ApiError("Request timed out. Check your connection and try again.", 0);
      }
      throw retryErr;
    }
  }

  if (canRetry && RETRYABLE_STATUSES.has(res.status) && !callerSignal?.aborted) {
    await delay(RETRY_BASE_DELAY_MS + Math.random() * RETRY_BASE_DELAY_MS, callerSignal);
    try {
      res = await attempt();
    } catch (retryErr) {
      if (retryErr instanceof DOMException && retryErr.name === "TimeoutError") {
        throw new ApiError("Request timed out. Check your connection and try again.", 0);
      }
      throw retryErr;
    }
  }

  // 204 No Content — no body to parse; resolve with undefined.
  if (res.status === 204) {
    return undefined as T;
  }

  let body: Envelope<T> | null = null;
  try {
    body = (await res.json()) as Envelope<T>;
  } catch {
    // Non-JSON response body.
  }

  if (!res.ok) {
    // On 401 for authenticated requests, broadcast a session-expired event so useAuth can
    // redirect once regardless of how many concurrent requests are in-flight. Callers that
    // verify a secret opt out, since a wrong secret also answers 401.
    if (res.status === 401 && token && authFailureSignsOut) {
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("session-expired"));
      }
    }

    // The backend's 500 message is a generic "internal server error" with no actionable detail —
    // swap in something a user can actually act on rather than surfacing that verbatim.
    const message =
      res.status >= 500
        ? "Something went wrong on our end. Please try again in a moment."
        : body?.message ?? `Request failed (${res.status})`;
    const retryAfterSeconds =
      res.status === 429 ? parseRetryAfter(res.headers.get("retry-after")) : undefined;
    throw new ApiError(message, res.status, retryAfterSeconds);
  }

  // Unexpected non-JSON body on a successful response.
  if (body === null) {
    throw new ApiError(
      `Unexpected response from server (status ${res.status}, no JSON body).`,
      res.status,
    );
  }

  // The envelope can carry an error status inside a 2xx response; treat it the same way as a
  // non-2xx failure so callers only ever see one error path.
  if (typeof body.statusCode === "number" && body.statusCode >= 400) {
    const message =
      body.statusCode >= 500
        ? "Something went wrong on our end. Please try again in a moment."
        : body.message || `Request failed (${body.statusCode})`;
    throw new ApiError(message, body.statusCode);
  }

  return body.data;
}

/** TOTP enrolment payload: the shared secret and an `otpauth://` URL for QR rendering. */
export type TotpSetup = {
  secret: string;
  otpauthUrl: string;
};

/** Begin TOTP enrolment for the authenticated user. */
export function setupTotp(token: string): Promise<TotpSetup> {
  return apiFetch<TotpSetup>("/auth/2fa/setup", { method: "POST", token });
}

/** Confirm enrolment with a code from the authenticator app; returns one-time recovery codes. */
export function verifyTotpEnrolment(
  token: string,
  code: string,
): Promise<{ recoveryCodes: string[] }> {
  return apiFetch<{ recoveryCodes: string[] }>("/auth/2fa/verify", {
    method: "POST",
    token,
    body: JSON.stringify({ code }),
  });
}

/** Fetch the current recovery codes (regenerating them invalidates the previous set). */
export function getRecoveryCodes(token: string): Promise<{ recoveryCodes: string[] }> {
  return apiFetch<{ recoveryCodes: string[] }>("/auth/2fa/recovery-codes", { token });
}

/** Disable TOTP; requires the account password as confirmation. */
export function disableTotp(token: string, password: string): Promise<void> {
  return apiFetch<void>("/auth/2fa/disable", {
    method: "POST",
    token,
    authFailureSignsOut: false,
    body: JSON.stringify({ password }),
  });
}

/** A single active session as returned by the backend. */
export type Session = {
  id: string;
  createdAt: string;
  lastUsedAt?: string;
  userAgent?: string;
  ip?: string;
  current?: boolean;
};

/** List the caller's active sessions. */
export async function listSessions(token: string): Promise<Session[]> {
  const data = await apiFetch<Session[] | { sessions: Session[] }>(path`/sessions`, { token });
  return Array.isArray(data) ? data : data.sessions;
}

/** Revoke a single session by id, signing that device out. */
export async function revokeSession(token: string, id: string): Promise<void> {
  await apiFetch<unknown>(path`/sessions/${id}`, { method: "DELETE", token });
}

/** Revoke every session except the caller's current one. */
export async function revokeOtherSessions(token: string): Promise<void> {
  await apiFetch<unknown>(path`/sessions`, { method: "DELETE", token });
}

/** A registered webhook endpoint. The signing secret is never included here. */
export type WebhookEndpoint = {
  id: string;
  url: string;
  createdAt: string;
  updatedAt?: string;
  active?: boolean;
  description?: string;
};

/** A single webhook delivery attempt, as returned by the backend when available. */
export type WebhookDelivery = {
  id: string;
  endpointId?: string;
  event?: string;
  status?: string;
  statusCode?: number;
  attempts?: number;
  error?: string;
  createdAt: string;
  deliveredAt?: string;
};

/** Normalise list responses that may be a bare array or wrapped in an object. */
function asList<T>(data: T[] | Record<string, T[]>, key: string): T[] {
  if (Array.isArray(data)) return data;
  const value = (data as Record<string, T[]>)[key];
  return Array.isArray(value) ? value : [];
}

/** List the webhook endpoints registered for a wallet. */
export async function listWebhooks(
  token: string,
  walletId: string,
): Promise<WebhookEndpoint[]> {
  const data = await apiFetch<WebhookEndpoint[] | { webhooks: WebhookEndpoint[] }>(
    path`/v1/wallets/${walletId}/webhooks`,
    { token },
  );
  return asList(data, "webhooks");
}

/**
 * Register a new webhook endpoint.
 *
 * The response carries the signing secret, which the backend only ever returns once.
 */
export async function createWebhook(
  token: string,
  walletId: string,
  url: string,
): Promise<{ webhook: WebhookEndpoint; secret: string }> {
  const data = await apiFetch<{
    webhook?: WebhookEndpoint;
    endpoint?: WebhookEndpoint;
    secret: string;
  }>(path`/v1/wallets/${walletId}/webhooks`, {
    method: "POST",
    token,
    body: JSON.stringify({ url }),
  });
  const webhook = data.webhook ?? data.endpoint;
  if (!webhook) {
    throw new ApiError("Unexpected response from server (missing webhook).", 0);
  }
  return { webhook, secret: data.secret };
}

/** Rotate an endpoint's signing secret; the previous secret stops working immediately. */
export async function rotateWebhookSecret(
  token: string,
  walletId: string,
  webhookId: string,
): Promise<{ secret: string }> {
  const data = await apiFetch<{ secret: string }>(
    path`/v1/wallets/${walletId}/webhooks/${webhookId}/rotate`,
    { method: "POST", token },
  );
  return { secret: data.secret };
}

/**
 * Ask the backend to send a test event to one endpoint. Returns the delivery
 * attempt (including status/statusCode) so the dashboard can show it inline.
 */
export async function sendWebhookTestEvent(
  token: string,
  walletId: string,
  webhookId: string,
): Promise<WebhookDelivery> {
  const data = await apiFetch<WebhookDelivery | { delivery?: WebhookDelivery }>(
    path`/v1/wallets/${walletId}/webhooks/${webhookId}/test`,
    { method: "POST", token },
  );
  const delivery =
    data && typeof data === "object" && "delivery" in data && data.delivery
      ? data.delivery
      : (data as WebhookDelivery);
  if (!delivery || !delivery.id) {
    throw new ApiError("Unexpected response from server (missing delivery).", 0);
  }
  return delivery;
}

/** Update an endpoint's description and/or active flag. */
export async function updateWebhook(
  token: string,
  walletId: string,
  webhookId: string,
  patch: { description?: string; active?: boolean },
): Promise<Partial<WebhookEndpoint>> {
  const data = await apiFetch<
    | WebhookEndpoint
    | { webhook?: WebhookEndpoint; endpoint?: WebhookEndpoint }
    | undefined
  >(path`/v1/wallets/${walletId}/webhooks/${webhookId}`, {
    method: "PATCH",
    token,
    body: JSON.stringify(patch),
  });
  if (!data) return patch;
  if ("webhook" in data && data.webhook) return data.webhook;
  if ("endpoint" in data && data.endpoint) return data.endpoint;
  return data as WebhookEndpoint;
}

/** Delete a webhook endpoint; the backend stops delivering to it. */
export async function deleteWebhook(
  token: string,
  walletId: string,
  webhookId: string,
): Promise<void> {
  await apiFetch<unknown>(path`/v1/wallets/${walletId}/webhooks/${webhookId}`, {
    method: "DELETE",
    token,
  });
}

/**
 * Fetch recent delivery attempts for a wallet's webhooks.
 *
 * Returns an empty list when the backend does not expose deliveries (404/501) so the
 * dashboard can degrade gracefully instead of showing an error.
 */
export async function listWebhookDeliveries(
  token: string,
  walletId: string,
  options: { endpointId?: string; limit?: number; offset?: number } = {},
): Promise<WebhookDelivery[]> {
  try {
    const query = new URLSearchParams();
    if (options.endpointId) query.set("endpointId", options.endpointId);
    if (typeof options.limit === "number") query.set("limit", String(options.limit));
    if (typeof options.offset === "number") query.set("offset", String(options.offset));
    const qs = query.toString();
    const data = await apiFetch<
      WebhookDelivery[] | { deliveries: WebhookDelivery[] }
    >(
      `${path`/v1/wallets/${walletId}/webhooks/deliveries`}${qs ? `?${qs}` : ""}`,
      { token },
    );
    return asList(data, "deliveries");
  } catch (err) {
    if (err instanceof ApiError && (err.status === 404 || err.status === 501)) {
      return [];
    }
    throw err;
  }
}

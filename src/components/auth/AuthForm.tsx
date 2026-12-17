"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { signup, login, verifyEmail, resendOtp, saveToken, verify2fa } from "@/lib/auth";
import { ApiError, errorMessage } from "@/lib/api";
import { safeNextPath } from "@/lib/safeNext";
import { assessPassword, preloadPasswordEstimator, PasswordStrengthMeter, MIN_PASSWORD_SCORE, type PasswordAssessment } from "@/lib/passwordStrength";
import { isValidEmail } from "@/lib/validation";
import { OtpInput } from "./OtpInput";

/** Tick the cooldown down once a second while `deadline > 0`; clears on unmount. */
function useCooldown(): [number, (seconds: number) => void] {
  const [deadline, setDeadline] = useState(0);
  const [remaining, setRemaining] = useState(0);
  useEffect(() => {
    if (deadline <= 0) return;
    const id = setInterval(() => {
      const next = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setRemaining(next);
      if (next <= 0) clearInterval(id);
    }, 500);
    return () => clearInterval(id);
  }, [deadline]);
  const start = (seconds: number) => {
    setDeadline(Date.now() + seconds * 1000);
    setRemaining(Math.max(0, Math.ceil(seconds)));
  };
  return [remaining, start];
}

type Mode = "signup" | "login";
type Step = "credentials" | "verify" | "twofactor";

const RESEND_COOLDOWN_SECS = 30;
const MIN_PASSWORD_LENGTH = 8;

export function AuthForm({
  mode,
  next,
  reason,
}: {
  mode: Mode;
  /** Same-origin path to redirect to after successful login. Already validated server-side. */
  next?: string;
  /** "expired" shows a banner explaining why the user was redirected. */
  reason?: string;
}) {
  const [step, setStep] = useState<Step>("credentials");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [confirmTouched, setConfirmTouched] = useState(false);
  const [pwStrength, setPwStrength] = useState<PasswordAssessment | null>(null);
  const [userId, setUserId] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [code, setCode] = useState("");
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Deadline-based cooldown: no interval leak, can't go negative (issue #680).
  const [resendCooldown, startResendCooldown] = useCooldown();
  // Rate-limit cooldown from 429 Retry-After (issue #825).
  const [rateLimitCooldown, startRateLimitCooldown] = useCooldown();
  const rateLimited = rateLimitCooldown > 0;

  /** If `err` is a 429 with Retry-After, start the countdown and return the message. */
  function handleRateLimit(err: unknown, fallback: string): string {
    if (err instanceof ApiError && err.retryAfterSeconds && err.retryAfterSeconds > 0) {
      startRateLimitCooldown(err.retryAfterSeconds);
      return `Too many attempts. Please try again in ${err.retryAfterSeconds}s.`;
    }
    return errorMessage(err, fallback);
  }

  const isSignup = mode === "signup";

  function finish(token: string) {
    saveToken(token);
    // Hard navigation so the dashboard mounts fresh with the token already in
    // localStorage (avoids a client-router race that can bounce back to /login).
    // Redirect to the page the user was on before session expiry, or the dashboard.
    window.location.assign(safeNextPath(next) ?? "/dashboard");
  }

  // Live strength estimate for signup; stale results from earlier keystrokes are discarded.
  useEffect(() => {
    if (!isSignup || !password) { setPwStrength(null); return; }
    let current = true;
    assessPassword(password, [email.trim()])
      .then((r) => { if (current) setPwStrength(r); })
      .catch(() => { if (current) setPwStrength(null); });
    return () => { current = false; };
  }, [isSignup, password, email]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const normalizedEmail = email.trim();
    if (!isValidEmail(normalizedEmail)) {
      setError("Please enter a valid email address.");
      return;
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }
    // Assess strength on submit; fail closed if the estimator can't load (issue #681).
    if (isSignup) {
      let assessment: PasswordAssessment;
      try {
        assessment = await assessPassword(password, [normalizedEmail]);
      } catch {
        setError("Couldn't check password strength. Check your connection and try again.");
        return;
      }
      setPwStrength(assessment);
      if (assessment.score < MIN_PASSWORD_SCORE) {
        setError("Please choose a stronger password.");
        return;
      }
      if (password !== confirmPassword) {
        setError("Passwords do not match.");
        return;
      }
    }

    setLoading(true);
    try {
      const result = isSignup ? await signup(normalizedEmail, password) : await login(normalizedEmail, password);
      startRateLimitCooldown(0);
      if ("two_factor_required" in result) {
        setChallengeId(result.challenge_id);
        setCode("");
        setStep("twofactor");
      } else if ("email_verification_required" in result) {
        setUserId(result.user_id);
        setStep("verify");
        startResendCooldown(RESEND_COOLDOWN_SECS);
      } else {
        finish(result.token);
      }
    } catch (err) {
      const message = handleRateLimit(err, "Something went wrong. Please try again.");
      setError(message);
      toast.error(message);
    } finally {
      setLoading(false);
    }
  }

  async function onVerify(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (code.length !== 6) {
      setError("Enter the 6-digit code from your email.");
      return;
    }
    setLoading(true);
    try {
      const result = await verifyEmail(userId, code);
      startRateLimitCooldown(0);
      finish(result.token);
    } catch (err) {
      const message = handleRateLimit(err, "Invalid or expired code.");
      setError(message);
      toast.error(message);
      setLoading(false);
    }
  }

  async function onTwoFactor(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const trimmed = code.trim();
    if (trimmed.length < 6) {
      setError("Enter the 6-digit code from your authenticator app or a recovery code.");
      return;
    }
    setLoading(true);
    try {
      const token = await verify2fa(challengeId, trimmed);
      startRateLimitCooldown(0);
      finish(token);
    } catch (err) {
      const message = handleRateLimit(err, "Invalid or expired code.");
      setError(message);
      toast.error(message);
      setLoading(false);
    }
  }

  async function onResend() {
    if (resendCooldown > 0 || resending) return;
    setError(null);
    setResending(true);
    try {
      await resendOtp(userId);
      startResendCooldown(RESEND_COOLDOWN_SECS);
      toast.success("A new code is on its way.");
    } catch (err) {
      const message = errorMessage(err, "Could not resend the code.");
      setError(message);
      toast.error(message);
    } finally {
      setResending(false);
    }
  }

  if (step === "twofactor") {
    return (
      <div>
        <h1 className="text-center text-3xl font-semibold text-foreground">Two-factor authentication</h1>
        <p className="mt-3 text-center text-sm text-muted">
          Enter the 6-digit code from your authenticator app, or one of your recovery codes.
        </p>

        <div className="my-7 h-px bg-border" />

        <form onSubmit={onTwoFactor} className="space-y-5">
          <label htmlFor="twofactor-input" className="text-sm font-medium text-foreground">
            Authentication code
          </label>
          <input
            id="twofactor-input"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="123456 or recovery code"
            aria-invalid={error ? "true" : "false"}
            aria-describedby={error ? "twofactor-error" : undefined}
            className="w-full rounded-xl border border-border bg-surface-raised px-4 py-3 text-sm text-foreground placeholder:text-muted/60 focus:border-burgundy-bright focus:outline-none"
          />

          {error && (
            <p id="twofactor-error" role="alert" className="rounded-lg border border-burgundy/40 bg-burgundy/10 px-3 py-2 text-sm text-burgundy-bright">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={loading || rateLimited}
            className="glass-btn-primary w-full rounded-xl py-3 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? "Verifying…" : rateLimited ? `Try again in ${rateLimitCooldown}s` : "Verify"}
          </button>
        </form>
      </div>
    );
  }

  if (step === "verify") {
    return (
      <div>
        <h1 className="text-center text-3xl font-semibold text-foreground">Check your email</h1>
        <p className="mt-3 text-center text-sm text-muted">
          Enter the 6-digit code we sent to <span className="text-foreground">{email}</span>
        </p>

        <div className="my-7 h-px bg-border" />

        <form onSubmit={onVerify} className="space-y-5">
          <OtpInput value={code} onChange={setCode} disabled={loading || rateLimited} label="Email verification code" aria-describedby={error ? "verify-error" : undefined} aria-invalid={error ? "true" : "false"} />

          {error && (
            <p id="verify-error" role="alert" className="rounded-lg border border-burgundy/40 bg-burgundy/10 px-3 py-2 text-sm text-burgundy-bright">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={loading || rateLimited}
            className="glass-btn-primary w-full rounded-xl py-3 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60"
          >
            {loading ? "Verifying…" : rateLimited ? `Try again in ${rateLimitCooldown}s` : "Verify"}
          </button>
        </form>

        <p className="mt-6 text-center text-sm text-muted">
          Didn&apos;t get a code?{" "}
          <button
            type="button"
            onClick={onResend}
            disabled={resendCooldown > 0}
            className="font-semibold text-foreground hover:text-burgundy-bright disabled:cursor-not-allowed disabled:opacity-50"
          >
            {resendCooldown > 0 ? `Resend in ${resendCooldown}s` : "Resend code"}
          </button>
        </p>
      </div>
    );
  }

  return (
    <div>
      <h1 className="text-center text-3xl font-semibold text-foreground">
        {isSignup ? "Create a new account" : "Welcome back"}
      </h1>
      <p className="mt-3 text-center text-sm text-muted">
        {isSignup
          ? "Set up your account to start processing stablecoin deposits and payments"
          : "Sign in to your Octo dashboard"}
      </p>

      <div className="my-7 h-px bg-border" />

      {reason === "expired" && (
        <p className="mb-5 rounded-lg border border-burgundy/40 bg-burgundy/10 px-3 py-2 text-sm text-burgundy-bright">
          Your session expired. Please sign in again to continue.
        </p>
      )}

      <form onSubmit={onSubmit} className="space-y-5">
        <div>
          <label htmlFor="email-input" className="text-sm font-medium text-foreground">
            Email Address
          </label>
          <div className="mt-2 flex items-center gap-2 rounded-xl border border-border bg-surface-raised px-4 py-3 focus-within:border-burgundy-bright">
            <span className="text-muted">✉</span>
            <input
              id="email-input"
              type="email"
              inputMode="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Enter personal email here"
              autoComplete="email"
              aria-invalid={error ? "true" : "false"}
              aria-describedby={error ? "auth-error" : undefined}
              className="w-full bg-transparent text-sm text-foreground placeholder:text-muted/60 focus:outline-none"
            />
          </div>
        </div>

        <div>
          <label htmlFor="password-input" className="text-sm font-medium text-foreground">Password</label>
          <div className="mt-2 flex items-center gap-2 rounded-xl border border-border bg-surface-raised px-4 py-3 focus-within:border-burgundy-bright">
            <span className="text-muted"></span>
            <input
              id="password-input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onFocus={isSignup ? preloadPasswordEstimator : undefined}
              placeholder={isSignup ? "Create a password (8+ chars)" : "Enter your password"}
              autoComplete={isSignup ? "new-password" : "current-password"}
              aria-invalid={error ? "true" : "false"}
              aria-describedby={error ? "auth-error" : isSignup ? "auth-pw-strength" : undefined}
              className="w-full bg-transparent text-sm text-foreground placeholder:text-muted/60 focus:outline-none"
            />
          </div>
          {isSignup && (
            <PasswordStrengthMeter id="auth-pw-strength" assessment={password ? pwStrength : null} />
          )}

          {!isSignup && <Link href="/forgot-password" className="mt-2 inline-block text-xs text-muted hover:text-foreground">Forgot password?</Link>}
        </div>

        {isSignup && (
          <div>
            <label htmlFor="confirm-password-input" className="text-sm font-medium text-foreground">Confirm password</label>
            <div className={`mt-2 flex items-center gap-2 rounded-xl border bg-surface-raised px-4 py-3 focus-within:border-burgundy-bright ${confirmTouched && confirmPassword !== password ? "border-danger" : "border-border"}`}>
              <span className="text-muted"></span>
              <input
                id="confirm-password-input"
                type="password"
                value={confirmPassword}
                onChange={(e) => { setConfirmPassword(e.target.value); setConfirmTouched(true); }}
                placeholder="Re-enter your password"
                autoComplete="new-password"
                aria-invalid={confirmTouched && confirmPassword !== password ? "true" : "false"}
                aria-describedby={confirmTouched && confirmPassword !== password ? "auth-confirm-mismatch" : (error ? "auth-error" : undefined)}
                className="w-full bg-transparent text-sm text-foreground placeholder:text-muted/60 focus:outline-none"
              />
            </div>
            {/* Inline mismatch shown as soon as confirm is non-empty and differs. */}
            {confirmTouched && confirmPassword !== password && (
              <p id="auth-confirm-mismatch" role="status" aria-live="polite" className="mt-1 text-xs text-danger">
                Passwords do not match.
              </p>
            )}
          </div>
        )}

        {error && (
          <p id="auth-error" role="alert" className="rounded-lg border border-burgundy/40 bg-burgundy/10 px-3 py-2 text-sm text-burgundy-bright">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={loading || rateLimited}
          className="glass-btn-primary w-full rounded-xl py-3 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-60"
        >
          {loading
            ? "Please wait…"
            : rateLimited
              ? `Try again in ${rateLimitCooldown}s`
              : isSignup
                ? "Continue"
                : "Sign in"}
        </button>
      </form>

      <div className="my-7 flex items-center gap-3">
        <div className="h-px flex-1 bg-border" />
        <span className="text-xs text-muted">OR</span>
        <div className="h-px flex-1 bg-border" />
      </div>

      <p className="text-center text-sm text-muted">
        {isSignup ? (
          <>
            Already have an account?{" "}
            <Link href="/login" className="font-semibold text-foreground hover:text-burgundy-bright">
              Login here
            </Link>
          </>
        ) : (
          <>
            Don&apos;t have an account?{" "}
            <Link href="/signup" className="font-semibold text-foreground hover:text-burgundy-bright">
              Sign up here
            </Link>
          </>
        )}
      </p>
    </div>
  );
}

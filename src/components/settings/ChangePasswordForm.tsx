"use client";

import { useState } from "react";
import { toast } from "sonner";
import { errorMessage } from "@/lib/api";
import { changePassword, MIN_ACCOUNT_PASSWORD_LENGTH } from "@/lib/passwordApi";
import { assessPassword, MIN_PASSWORD_SCORE } from "@/lib/passwordStrength";
import { useSecretField } from "@/lib/useSecretField";

const inputClass =
  "mt-2 w-full rounded-xl border border-border bg-surface-raised px-4 py-3 text-sm text-foreground placeholder:text-muted/60 focus:border-burgundy-bright focus:outline-none";

export function ChangePasswordForm({ token }: { token: string }) {
  const current = useSecretField();
  const next = useSecretField();
  const confirm = useSecretField();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function clearAll() {
    current.clear();
    next.clear();
    confirm.clear();
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (next.value.length < MIN_ACCOUNT_PASSWORD_LENGTH) {
      setError(`New password must be at least ${MIN_ACCOUNT_PASSWORD_LENGTH} characters.`);
      clearAll();
      return;
    }
    if ((await assessPassword(next.value)).score < MIN_PASSWORD_SCORE) {
      setError("New password is too weak. Choose a stronger password.");
      clearAll();
      return;
    }
    if (next.value !== confirm.value) {
      setError("New passwords do not match.");
      clearAll();
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await changePassword(token, current.value, next.value);
      clearAll();
      toast.success("Password changed.");
    } catch (err) {
      setError(errorMessage(err, "Failed to change password. Check your current password."));
      clearAll();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto mt-10 max-w-2xl">
      <h2 className="text-2xl font-semibold text-foreground">Password</h2>
      <p className="mt-1 text-sm text-muted">
        Change your account password. This does not affect your wallet encryption password. Other
        signed-in sessions may be signed out if the server supports it.
      </p>
      <form
        onSubmit={onSubmit}
        className="mt-6 space-y-5 rounded-2xl border border-border bg-burgundy-soft/30 p-6"
      >
        <label className="block text-sm font-medium text-foreground">
          Current password
          <input
            type="password"
            value={current.value}
            onChange={(e) => current.setValue(e.target.value)}
            autoComplete="current-password"
            className={inputClass}
          />
        </label>
        <label className="block text-sm font-medium text-foreground">
          New password
          <input
            type="password"
            value={next.value}
            onChange={(e) => next.setValue(e.target.value)}
            autoComplete="new-password"
            className={inputClass}
          />
          
        </label>
        <label className="block text-sm font-medium text-foreground">
          Confirm new password
          <input
            type="password"
            value={confirm.value}
            onChange={(e) => confirm.setValue(e.target.value)}
            autoComplete="new-password"
            className={inputClass}
          />
        </label>
        {error && (
          <p className="rounded-lg border border-burgundy/40 bg-burgundy/10 px-3 py-2 text-sm text-burgundy-bright">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={busy || !current.value || !next.value || !confirm.value}
          className="rounded-xl glass-btn-primary px-5 py-2.5 text-sm font-semibold disabled:opacity-60"
        >
          {busy ? "Saving…" : "Change password"}
        </button>
      </form>
    </div>
  );
}

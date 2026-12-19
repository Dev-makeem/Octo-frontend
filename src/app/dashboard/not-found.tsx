import Link from "next/link";

export default function DashboardNotFound() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-4 py-16 text-center">
      <div className="space-y-4">
        <h1 className="text-xl font-semibold text-foreground">Wallet not found</h1>
        <p className="text-sm text-muted">
          This page doesn&apos;t exist or you don&apos;t have access to it.
        </p>
        <Link
          href="/dashboard"
          className="inline-block rounded-lg glass-btn-primary px-4 py-2 text-sm font-semibold"
        >
          ← My Wallets
        </Link>
      </div>
    </main>
  );
}

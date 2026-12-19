import { Skeleton } from "@/components/Skeleton";

export default function WalletLoading() {
  return (
    <div className="min-h-screen bg-background p-6" role="status" aria-busy="true">
      <span className="sr-only">Loading wallet…</span>
      <Skeleton className="block" width="14rem" height="2rem" />
      <div className="mt-6 grid gap-4 sm:grid-cols-3">
        <Skeleton className="block" height="6rem" />
        <Skeleton className="block" height="6rem" />
        <Skeleton className="block" height="6rem" />
      </div>
      <Skeleton className="mt-6 block" height="16rem" />
    </div>
  );
}

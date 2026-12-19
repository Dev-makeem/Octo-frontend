import { Skeleton } from "@/components/Skeleton";

export default function DashboardLoading() {
  return (
    <div className="min-h-screen bg-background p-6" role="status" aria-busy="true">
      <span className="sr-only">Loading…</span>
      <Skeleton className="block" width="12rem" height="2rem" />
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Skeleton className="block" height="7rem" />
        <Skeleton className="block" height="7rem" />
        <Skeleton className="block" height="7rem" />
      </div>
    </div>
  );
}

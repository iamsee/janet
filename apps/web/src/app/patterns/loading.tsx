import { Skeleton } from '@/components/ui/skeleton';

/** 句式本骨架：标题行 + 主卡（切换/筛选）+ 句式条目 */
export default function PatternsLoading() {
  return (
    <main className="mx-auto w-full min-w-0 max-w-5xl space-y-4 px-4 py-6 sm:px-6" aria-busy="true">
      <span className="sr-only">加载句式本</span>

      {/* 标题 + 生词/句式互切 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <Skeleton className="h-5 w-20" />
          <Skeleton className="mt-2 h-3 w-64 max-w-full" />
        </div>
        <div className="flex items-center gap-2">
          <Skeleton className="h-7 w-28 rounded-lg" />
          <Skeleton className="h-7 w-20 rounded-lg" />
        </div>
      </div>

      {/* 主卡 */}
      <div className="space-y-3 rounded-2xl border border-line bg-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Skeleton className="h-7 w-24 rounded-lg" />
            <Skeleton className="h-7 w-24 rounded-lg" />
          </div>
          <Skeleton className="h-7 w-32 rounded-lg" />
        </div>

        <div className="space-y-2">
          {[0, 1, 2, 3, 4, 5, 6].map((i) => (
            <div key={i} className="rounded-xl border border-line bg-ink/[0.03] px-3 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Skeleton className="h-4 w-48 max-w-full" />
                <Skeleton className="h-3 w-16" />
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <Skeleton className="h-3 w-2/3" />
                <Skeleton className="h-3 w-12" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </main>
  );
}
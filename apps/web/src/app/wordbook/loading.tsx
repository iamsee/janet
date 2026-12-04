import { Skeleton } from '@/components/ui/skeleton';

/** 生词本骨架：顶栏 + 工具卡 + 搜索行 + 词条卡两列 */
export default function WordbookLoading() {
  return (
    <div className="min-h-screen bg-canvas" aria-busy="true">
      <span className="sr-only">加载生词本</span>

      <div className="safe-top border-b border-line bg-deep/95">
        <div className="mx-auto flex h-12 w-full max-w-6xl items-center justify-between gap-3 px-4 sm:px-6">
          <Skeleton className="h-4 w-24" />
          <div className="flex items-center gap-2">
            <Skeleton className="h-7 w-14" />
            <Skeleton className="h-7 w-14" />
          </div>
        </div>
      </div>

      <main className="mx-auto w-full min-w-0 max-w-6xl space-y-5 px-4 py-6 sm:px-6">
        {/* Header + Toolbar */}
        <div className="rounded-2xl border border-line bg-panel p-4 sm:p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <Skeleton className="h-5 w-40" />
              <Skeleton className="mt-2 h-3 w-64 max-w-full" />
              <Skeleton className="mt-3 h-7 w-32 rounded-lg" />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Skeleton className="h-8 w-20" />
              <Skeleton className="h-8 w-24" />
              <Skeleton className="h-8 w-20" />
            </div>
          </div>
        </div>

        {/* 搜索 / 筛选行 */}
        <div className="flex flex-wrap items-center gap-2">
          <Skeleton className="h-9 w-full max-w-xs rounded-lg" />
          <Skeleton className="h-9 w-24 rounded-lg" />
          <Skeleton className="h-9 w-24 rounded-lg" />
        </div>

        {/* 词条卡 */}
        <div className="grid min-w-0 gap-3 md:grid-cols-2">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="min-w-0 rounded-2xl border border-line bg-panel p-4">
              <div className="flex items-center justify-between gap-2">
                <Skeleton className="h-5 w-28" />
                <Skeleton className="h-5 w-12" />
              </div>
              <Skeleton className="mt-2 h-3 w-36" />
              <div className="mt-3 space-y-2">
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-4/5" />
              </div>
              <div className="mt-3 flex items-center justify-between gap-2">
                <Skeleton className="h-3 w-24" />
                <div className="flex items-center gap-1.5">
                  <Skeleton className="h-6 w-6" />
                  <Skeleton className="h-6 w-6" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </main>
    </div>
  );
}
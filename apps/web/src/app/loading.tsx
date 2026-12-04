import { Skeleton } from '@/components/ui/skeleton';

/**
 * 媒体库首屏骨架：只占位结构（顶栏 / Hero / 继续精读 / 分组卡片），
 * 不加渐变扫光、不加图标，避免「假界面」比真界面更花。
 */
export default function MediaLibraryLoading() {
  return (
    <div className="min-h-screen bg-canvas" aria-busy="true">
      <span className="sr-only">加载媒体库</span>

      {/* 顶栏占位：与 TopNav 同高，骨架切真实内容时不跳动 */}
      <div className="safe-top border-b border-line bg-deep/95">
        <div className="mx-auto flex h-12 w-full max-w-[1440px] items-center justify-between gap-3 px-4 sm:px-6">
          <Skeleton className="h-4 w-28" />
          <div className="flex items-center gap-2">
            <Skeleton className="h-7 w-16" />
            <Skeleton className="h-7 w-16" />
          </div>
        </div>
      </div>

      <main className="mx-auto w-full min-w-0 max-w-[1440px] space-y-4 px-4 py-4 sm:space-y-5 sm:px-6 sm:py-6">
        {/* Hero */}
        <div className="rounded-panel border border-line bg-deep px-5 py-5 sm:px-6">
          <div className="flex flex-col gap-5 md:flex-row md:items-end md:justify-between">
            <div className="min-w-0 max-w-2xl">
              <Skeleton className="h-3 w-16" />
              <Skeleton className="mt-2 h-6 w-64 max-w-full sm:h-7" />
              <Skeleton className="mt-3 h-4 w-full max-w-md" />
              <Skeleton className="mt-2 h-4 w-2/3 max-w-sm" />
            </div>
            <div className="flex shrink-0 flex-col items-start gap-3 md:items-end">
              <Skeleton className="h-3 w-40" />
              <div className="flex items-center gap-2">
                <Skeleton className="h-8 w-16" />
                <Skeleton className="h-8 w-20" />
              </div>
            </div>
          </div>
        </div>

        {/* 继续精读 */}
        <section className="space-y-2.5">
          <Skeleton className="h-4 w-20" />
          <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="min-w-0 rounded-panel border border-line bg-deep p-3">
                <div className="flex items-center justify-between gap-2">
                  <Skeleton className="h-3 w-24" />
                  <Skeleton className="h-3 w-10" />
                </div>
                <Skeleton className="mt-2 h-4 w-full" />
                <Skeleton className="mt-3 h-20 w-full rounded-lg" />
                <Skeleton className="mt-3 h-1.5 w-full rounded-full" />
              </div>
            ))}
          </div>
        </section>

        {/* 分组网格 */}
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-3 w-16" />
          </div>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="min-w-0 rounded-panel border border-line bg-deep p-3">
                <Skeleton className="h-32 w-full rounded-lg" />
                <Skeleton className="mt-3 h-4 w-5/6" />
                <div className="mt-2 flex items-center justify-between gap-2">
                  <Skeleton className="h-3 w-20" />
                  <Skeleton className="h-3 w-12" />
                </div>
              </div>
            ))}
          </div>
        </section>
      </main>
    </div>
  );
}
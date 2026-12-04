import { Skeleton } from '@/components/ui/skeleton';

/** 播放器外壳骨架：左侧视频黑场 + 顶部条 + 底部进度，右侧字幕行 */
export default function WatchLoading() {
  return (
    <div
      className="flex h-screen w-full flex-col overflow-hidden bg-canvas text-ink md:flex-row"
      aria-busy="true"
    >
      <span className="sr-only">加载视频</span>

      {/* LEFT STAGE */}
      <div className="relative flex min-h-0 shrink-0 flex-col bg-black md:h-full md:min-h-[260px] md:flex-1 md:shrink">
        {/* 顶部条：返回 / 标题 / 选集 */}
        <div className="safe-top flex items-center gap-2 border-b border-line bg-deep/95 px-3 py-2">
          <Skeleton className="h-7 w-7" />
          <div className="min-w-0 flex-1">
            <Skeleton className="h-4 w-40 max-w-[60%]" />
            <Skeleton className="mt-1 h-3 w-24 max-w-[40%]" />
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Skeleton className="h-6 w-14" />
            <Skeleton className="h-6 w-6" />
            <Skeleton className="h-6 w-6" />
          </div>
        </div>

        {/* 视频区本身是黑场，无需再叠占位块 */}
        <div className="min-h-0 flex-1" />

        {/* 底部控制坞 */}
        <div className="border-t border-line bg-deep/95 px-3 py-2.5">
          <div className="flex items-center gap-2">
            <Skeleton className="h-4 w-12" />
            <Skeleton className="h-1.5 flex-1 rounded-full" />
            <Skeleton className="h-4 w-12" />
          </div>
          <div className="mt-2.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Skeleton className="h-7 w-7" />
              <Skeleton className="h-7 w-7" />
              <Skeleton className="h-7 w-7" />
            </div>
            <div className="flex items-center gap-1.5">
              <Skeleton className="h-7 w-12" />
              <Skeleton className="h-7 w-7" />
            </div>
          </div>
        </div>
      </div>

      {/* RIGHT PANEL：字幕精读 */}
      <aside className="relative flex min-h-0 w-full flex-1 flex-col border-t border-line bg-panel md:h-full md:w-[372px] md:flex-none md:border-l md:border-t-0 lg:w-[420px] xl:w-[460px]">
        <div className="flex items-center justify-between gap-2 border-b border-line px-3.5 py-2.5">
          <div className="min-w-0">
            <Skeleton className="h-4 w-24" />
            <Skeleton className="mt-1 h-3 w-16" />
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Skeleton className="h-6 w-6" />
            <Skeleton className="h-6 w-6" />
            <Skeleton className="h-6 w-6" />
          </div>
        </div>

        <div className="flex-1 divide-y divide-line overflow-hidden bg-deep">
          {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
            <div key={i} className="px-3.5 py-3">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="mt-2 h-4 w-5/6" />
              <Skeleton className="mt-2 h-3 w-3/5" />
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
}
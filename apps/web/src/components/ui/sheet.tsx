'use client';

import * as React from 'react';
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog';
import { cva, type VariantProps } from 'class-variance-authority';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

/**
 * Sheet（抽屉）：由 Dialog 原语派生，四边可停靠。
 * 用于设置面板、导出/导入等「不离开当前页」的次级流程。
 */
const Sheet = DialogPrimitive.Root;
const SheetTrigger = DialogPrimitive.Trigger;
const SheetClose = DialogPrimitive.Close;

const sheetVariants = cva(
  [
    'fixed z-50 flex flex-col border-line-strong bg-panel text-ink outline-none',
    'transition-transform duration-200',
  ].join(' '),
  {
    variants: {
      side: {
        right:
          'inset-y-0 right-0 h-full w-[min(420px,92vw)] border-l data-starting-style:translate-x-full data-ending-style:translate-x-full',
        left: 'inset-y-0 left-0 h-full w-[min(420px,92vw)] border-r data-starting-style:-translate-x-full data-ending-style:-translate-x-full',
        bottom:
          'inset-x-0 bottom-0 max-h-[85dvh] rounded-t-sheet border-t data-starting-style:translate-y-full data-ending-style:translate-y-full',
      },
    },
    defaultVariants: { side: 'right' },
  }
);

export type SheetContentProps = React.ComponentProps<typeof DialogPrimitive.Popup> &
  VariantProps<typeof sheetVariants> & {
    showClose?: boolean;
  };

/**
 * 覆盖层必须「吃掉」自己的点击。
 *
 * 抽屉是 Portal 渲染的，但 React 事件仍沿组件树冒泡：当 Sheet 放在 <Link>（媒体卡片）里时，
 * 点遮罩关闭 / 点关闭按钮都会冒泡到 Link → 直接跳进播放页（线上真实 bug）。
 * 在遮罩和面板上截断即可，不影响 base-ui 自身的 close / 焦点逻辑（同元素上的处理器照常执行）。
 */
function stopLayerEvent(e: React.SyntheticEvent) {
  e.stopPropagation();
}

export function SheetContent({
  className,
  children,
  side = 'right',
  showClose = true,
  ...props
}: SheetContentProps) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Backdrop
        onClick={stopLayerEvent}
        onPointerDown={stopLayerEvent}
        className={cn(
          'fixed inset-0 z-50 bg-black/60',
          'transition-opacity duration-200',
          'data-starting-style:opacity-0 data-ending-style:opacity-0'
        )}
      />
      <DialogPrimitive.Popup
        onClick={stopLayerEvent}
        onPointerDown={stopLayerEvent}
        className={cn(sheetVariants({ side }), className)}
        {...props}
      >
        {children}
        {showClose && (
          <DialogPrimitive.Close
            aria-label="关闭"
            className={cn(
              'absolute right-3 top-3 inline-flex size-8 items-center justify-center rounded-control',
              'text-ink-3 transition-colors outline-none',
              'hover:bg-surface hover:text-ink',
              'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent/60'
            )}
          >
            <X className="size-4" strokeWidth={1.75} />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    </DialogPrimitive.Portal>
  );
}

export function SheetHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      className={cn('flex flex-col gap-1 border-b border-line px-4 py-3.5 pr-12', className)}
      {...props}
    />
  );
}

export function SheetFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        'mt-auto flex flex-col-reverse gap-2 border-t border-line px-4 py-3 sm:flex-row sm:justify-end',
        className
      )}
      {...props}
    />
  );
}

export function SheetTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      className={cn('text-[14px] font-medium leading-snug text-ink', className)}
      {...props}
    />
  );
}

export function SheetDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      className={cn('text-xs leading-5 text-ink-2', className)}
      {...props}
    />
  );
}

export { Sheet, SheetTrigger, SheetClose };

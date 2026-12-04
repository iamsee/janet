'use client';

import * as React from 'react';
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

const Dialog = DialogPrimitive.Root;
const DialogTrigger = DialogPrimitive.Trigger;
const DialogClose = DialogPrimitive.Close;

export type DialogContentProps = React.ComponentProps<typeof DialogPrimitive.Popup> & {
  /** 右上角关闭按钮，默认显示 */
  showClose?: boolean;
};

export function DialogContent({
  className,
  children,
  showClose = true,
  ...props
}: DialogContentProps) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Backdrop
        className={cn(
          'fixed inset-0 z-50 bg-black/60',
          'transition-opacity duration-150',
          'data-starting-style:opacity-0 data-ending-style:opacity-0'
        )}
      />
      <DialogPrimitive.Viewport className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto p-4 sm:items-center">
        <DialogPrimitive.Popup
          className={cn(
            'relative w-full max-w-md rounded-panel border border-line-strong bg-panel text-ink',
            'shadow-[0_16px_40px_-16px_rgba(0,0,0,0.8)] outline-none',
            'transition-[opacity,transform] duration-150',
            'data-starting-style:translate-y-1 data-starting-style:opacity-0',
            'data-ending-style:translate-y-1 data-ending-style:opacity-0',
            className
          )}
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
      </DialogPrimitive.Viewport>
    </DialogPrimitive.Portal>
  );
}

export function DialogHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div className={cn('flex flex-col gap-1 px-5 pt-5 pr-12', className)} {...props} />;
}

export function DialogFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      className={cn(
        'flex flex-col-reverse gap-2 border-t border-line px-5 py-3 sm:flex-row sm:justify-end',
        className
      )}
      {...props}
    />
  );
}

export function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      className={cn('text-[14px] font-medium leading-snug text-ink', className)}
      {...props}
    />
  );
}

export function DialogDescription({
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

export { Dialog, DialogTrigger, DialogClose };

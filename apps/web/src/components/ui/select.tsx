'use client';

import * as React from 'react';
import { Select as SelectPrimitive } from '@base-ui/react/select';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

const Select = SelectPrimitive.Root;
const SelectGroup = SelectPrimitive.Group;

export function SelectValue({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.Value>) {
  return (
    <SelectPrimitive.Value
      className={cn('truncate text-left data-placeholder:text-ink-3', className)}
      {...props}
    />
  );
}

export function SelectTrigger({
  className,
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Trigger>) {
  return (
    <SelectPrimitive.Trigger
      className={cn(
        'flex h-8 w-full select-none items-center justify-between gap-2 rounded-control border border-line bg-deep px-2.5 text-xs text-ink',
        'outline-none transition-colors hover:border-line-strong',
        'focus-visible:border-accent/50 focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-accent/30',
        'data-disabled:cursor-not-allowed data-disabled:opacity-45',
        className
      )}
      {...props}
    >
      {children}
      <SelectPrimitive.Icon className="shrink-0 text-ink-3">
        <ChevronDown className="size-4" strokeWidth={1.75} />
      </SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
  );
}

export function SelectContent({
  className,
  children,
  sideOffset = 4,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Popup> & { sideOffset?: number }) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Positioner
        sideOffset={sideOffset}
        alignItemWithTrigger={false}
        className="z-50 outline-none"
      >
        <SelectPrimitive.Popup
          className={cn(
            'min-w-[var(--anchor-width)] origin-[var(--transform-origin)] rounded-panel border border-line-strong bg-panel text-ink',
            'shadow-[0_12px_28px_-12px_rgba(0,0,0,0.8)] outline-none',
            'transition-[opacity,transform] duration-100',
            'data-starting-style:scale-[0.98] data-starting-style:opacity-0',
            'data-ending-style:scale-[0.98] data-ending-style:opacity-0',
            className
          )}
          {...props}
        >
          <SelectPrimitive.List className="max-h-[min(320px,var(--available-height))] overflow-y-auto p-1">
            {children}
          </SelectPrimitive.List>
        </SelectPrimitive.Popup>
      </SelectPrimitive.Positioner>
    </SelectPrimitive.Portal>
  );
}

export function SelectItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      className={cn(
        'grid cursor-default select-none grid-cols-[16px_1fr] items-center gap-2 rounded-control py-1.5 pl-2 pr-2.5 text-[13px] leading-5 text-ink-2',
        'outline-none data-highlighted:bg-surface data-highlighted:text-ink',
        'data-selected:text-ink',
        'data-disabled:pointer-events-none data-disabled:opacity-45',
        className
      )}
      {...props}
    >
      <SelectPrimitive.ItemIndicator className="col-start-1 inline-flex text-accent">
        <Check className="size-4" strokeWidth={1.75} />
      </SelectPrimitive.ItemIndicator>
      <SelectPrimitive.ItemText className="col-start-2">{children}</SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  );
}

export function SelectLabel({ className, ...props }: React.ComponentProps<typeof SelectPrimitive.GroupLabel>) {
  return (
    <SelectPrimitive.GroupLabel
      className={cn('px-2 py-1.5 text-[11px] font-medium text-ink-3', className)}
      {...props}
    />
  );
}

export function SelectSeparator({
  className,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Separator>) {
  return <SelectPrimitive.Separator className={cn('mx-1 my-1 h-px bg-line', className)} {...props} />;
}

export { Select, SelectGroup };

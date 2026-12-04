'use client';

import * as React from 'react';
import { Menu as MenuPrimitive } from '@base-ui/react/menu';
import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';

const DropdownMenu = MenuPrimitive.Root;
const DropdownMenuTrigger = MenuPrimitive.Trigger;
const DropdownMenuGroup = MenuPrimitive.Group;

export type DropdownMenuContentProps = React.ComponentProps<typeof MenuPrimitive.Popup> & {
  sideOffset?: number;
  align?: React.ComponentProps<typeof MenuPrimitive.Positioner>['align'];
  side?: React.ComponentProps<typeof MenuPrimitive.Positioner>['side'];
};

export function DropdownMenuContent({
  className,
  children,
  sideOffset = 6,
  align = 'end',
  side = 'bottom',
  ...props
}: DropdownMenuContentProps) {
  return (
    <MenuPrimitive.Portal>
      <MenuPrimitive.Positioner
        sideOffset={sideOffset}
        align={align}
        side={side}
        className="z-50 outline-none"
      >
        <MenuPrimitive.Popup
          className={cn(
            'min-w-44 origin-[var(--transform-origin)] rounded-panel border border-line-strong bg-panel p-1 text-ink',
            'shadow-[0_12px_28px_-12px_rgba(0,0,0,0.8)] outline-none',
            'transition-[opacity,transform] duration-100',
            'data-starting-style:scale-[0.98] data-starting-style:opacity-0',
            'data-ending-style:scale-[0.98] data-ending-style:opacity-0',
            className
          )}
          {...props}
        >
          {children}
        </MenuPrimitive.Popup>
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

export type DropdownMenuItemProps = React.ComponentProps<typeof MenuPrimitive.Item> & {
  inset?: boolean;
};

export function DropdownMenuItem({ className, inset, ...props }: DropdownMenuItemProps) {
  return (
    <MenuPrimitive.Item
      className={cn(
        'flex cursor-default select-none items-center gap-2 rounded-control px-2 py-1.5 text-[13px] leading-5 text-ink-2',
        'outline-none data-highlighted:bg-surface data-highlighted:text-ink',
        'data-disabled:pointer-events-none data-disabled:opacity-45',
        '[&_svg]:size-4 [&_svg]:shrink-0',
        inset && 'pl-8',
        className
      )}
      {...props}
    />
  );
}

export function DropdownMenuCheckboxItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof MenuPrimitive.CheckboxItem>) {
  return (
    <MenuPrimitive.CheckboxItem
      className={cn(
        'relative flex cursor-default select-none items-center gap-2 rounded-control py-1.5 pl-8 pr-2 text-[13px] leading-5 text-ink-2',
        'outline-none data-highlighted:bg-surface data-highlighted:text-ink',
        'data-disabled:pointer-events-none data-disabled:opacity-45',
        className
      )}
      {...props}
    >
      <MenuPrimitive.CheckboxItemIndicator className="absolute left-2 inline-flex text-accent">
        <Check className="size-4" strokeWidth={1.75} />
      </MenuPrimitive.CheckboxItemIndicator>
      <span className="relative">{children}</span>
    </MenuPrimitive.CheckboxItem>
  );
}

export function DropdownMenuLabel({
  className,
  ...props
}: React.ComponentProps<typeof MenuPrimitive.GroupLabel>) {
  return (
    <MenuPrimitive.GroupLabel
      className={cn('px-2 py-1.5 text-[11px] font-medium text-ink-3', className)}
      {...props}
    />
  );
}

export function DropdownMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof MenuPrimitive.Separator>) {
  return (
    <MenuPrimitive.Separator
      className={cn('mx-1 my-1 h-px bg-line', className)}
      {...props}
    />
  );
}

export function DropdownMenuShortcut({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      className={cn('ml-auto font-mono text-[11px] tabular-nums tracking-wide text-ink-3', className)}
      {...props}
    />
  );
}

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuGroup,
};

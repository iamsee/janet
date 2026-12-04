'use client';

import * as React from 'react';
import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip';
import { cn } from '@/lib/utils';

const TooltipProvider = TooltipPrimitive.Provider;
const Tooltip = TooltipPrimitive.Root;
const TooltipTrigger = TooltipPrimitive.Trigger;

export type TooltipContentProps = React.ComponentProps<typeof TooltipPrimitive.Popup> & {
  sideOffset?: number;
  side?: React.ComponentProps<typeof TooltipPrimitive.Positioner>['side'];
};

export function TooltipContent({
  className,
  children,
  sideOffset = 6,
  side = 'top',
  ...props
}: TooltipContentProps) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Positioner sideOffset={sideOffset} side={side} className="z-50">
        <TooltipPrimitive.Popup
          className={cn(
            'rounded-[6px] border border-line-strong bg-panel px-2 py-1 text-[11px] leading-4 text-ink-2',
            'shadow-none outline-none',
            className
          )}
          {...props}
        >
          {children}
        </TooltipPrimitive.Popup>
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  );
}

export { Tooltip, TooltipTrigger, TooltipProvider };

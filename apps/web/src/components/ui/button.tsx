'use client';

import * as React from 'react';
import { Button as ButtonPrimitive } from '@base-ui/react/button';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

/**
 * 按钮原语：两种高度（32 / 40），一档强调色，无渐变无发光。
 * variant 语义：
 *  - primary   实心强调色，一屏最多一个
 *  - secondary 有底有色，默认动作
 *  - outline   只有描边，次要动作
 *  - ghost     无底无边，图标/行内动作
 *  - danger    危险动作（仍用同一强调色，不做红色第二套色）
 */
export const buttonVariants = cva(
  [
    'inline-flex shrink-0 select-none items-center justify-center gap-1.5 whitespace-nowrap',
    'rounded-control border text-[13px] font-medium leading-none',
    'transition-colors outline-none',
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent/60',
    'disabled:pointer-events-none disabled:opacity-45 data-disabled:pointer-events-none data-disabled:opacity-45',
    '[&_svg]:shrink-0',
  ].join(' '),
  {
    variants: {
      variant: {
        primary: 'border-transparent bg-accent text-white hover:bg-accent/90 active:bg-accent/80',
        secondary:
          'border-line-strong bg-surface text-ink hover:border-ink-3/50 hover:bg-panel',
        outline:
          'border-line bg-transparent text-ink-2 hover:border-line-strong hover:text-ink',
        ghost:
          'border-transparent bg-transparent text-ink-2 hover:bg-surface hover:text-ink',
        danger:
          'border-line bg-transparent text-accent-ink hover:border-accent/40 hover:bg-accent/10 hover:text-ink',
      },
      size: {
        sm: 'h-8 px-2.5 [&_svg]:size-4',
        md: 'h-10 px-3.5 [&_svg]:size-4',
        iconSm: 'size-8 p-0 [&_svg]:size-4',
        iconMd: 'size-10 p-0 [&_svg]:size-4',
      },
    },
    defaultVariants: {
      variant: 'secondary',
      size: 'sm',
    },
  }
);

export type ButtonProps = React.ComponentProps<typeof ButtonPrimitive> &
  VariantProps<typeof buttonVariants>;

export function Button({ className, variant, size, ...props }: ButtonProps) {
  return (
    <ButtonPrimitive className={cn(buttonVariants({ variant, size }), className)} {...props} />
  );
}

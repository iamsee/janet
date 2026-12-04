import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

export const badgeVariants = cva(
  'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[6px] border font-mono leading-none tabular-nums',
  {
    variants: {
      variant: {
        default: 'border-line bg-surface text-ink-2',
        accent: 'border-accent/30 bg-accent/10 text-accent-ink',
        ok: 'border-ok/25 bg-ok/10 text-ok',
        outline: 'border-line bg-transparent text-ink-3',
      },
      size: {
        sm: 'h-5 px-1.5 text-[10px]',
        md: 'h-6 px-2 text-[11px]',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'sm',
    },
  }
);

export type BadgeProps = React.ComponentProps<'span'> & VariantProps<typeof badgeVariants>;

export function Badge({ className, variant, size, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant, size }), className)} {...props} />;
}

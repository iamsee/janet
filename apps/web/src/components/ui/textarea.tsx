import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

export const textareaVariants = cva(
  [
    'w-full resize-y rounded-control border border-line bg-deep px-2.5 py-2 text-[13px] leading-relaxed text-ink',
    'placeholder:text-ink-3',
    'transition-colors outline-none',
    'hover:border-line-strong',
    'focus-visible:border-accent/50 focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-accent/30',
    'disabled:cursor-not-allowed disabled:opacity-50',
  ].join(' '),
  {
    variants: {
      textareaSize: {
        sm: 'min-h-16',
        md: 'min-h-24',
      },
    },
    defaultVariants: {
      textareaSize: 'sm',
    },
  }
);

export type TextareaProps = React.ComponentProps<'textarea'> &
  VariantProps<typeof textareaVariants>;

export function Textarea({ className, textareaSize, ...props }: TextareaProps) {
  return <textarea className={cn(textareaVariants({ textareaSize }), className)} {...props} />;
}

import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

export const inputVariants = cva(
  [
    'w-full rounded-control border border-line bg-deep text-ink',
    'placeholder:text-ink-3',
    'transition-colors outline-none',
    'hover:border-line-strong',
    'focus-visible:border-accent/50 focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-accent/30',
    'disabled:cursor-not-allowed disabled:opacity-50',
  ].join(' '),
  {
    variants: {
      inputSize: {
        sm: 'h-8 px-2.5 text-xs',
        md: 'h-10 px-3 text-[13px]',
      },
    },
    defaultVariants: {
      inputSize: 'sm',
    },
  }
);

export type InputProps = Omit<React.ComponentProps<'input'>, 'size'> &
  VariantProps<typeof inputVariants>;

export function Input({ className, inputSize, type = 'text', ...props }: InputProps) {
  return <input type={type} className={cn(inputVariants({ inputSize }), className)} {...props} />;
}

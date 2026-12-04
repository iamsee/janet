import * as React from 'react';
import { cn } from '@/lib/utils';

/** 骨架屏：只用底色微光，不做渐变扫光 */
export function Skeleton({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      aria-hidden
      className={cn('animate-pulse rounded-control bg-line', className)}
      {...props}
    />
  );
}

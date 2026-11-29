import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** 条件合并 className，避免 Tailwind 冲突 class 叠加。 */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

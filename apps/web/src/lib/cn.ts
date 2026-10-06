import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

/** Join class names, the later of two conflicting utilities winning. */
export const cn = (...classes: ClassValue[]): string => twMerge(clsx(classes));

import type { ReactNode } from 'react';

export type PreviewSize = 'computer' | 'phone';

/** Frame widths in CSS pixels; the screen is drawn in an iframe of this width so its media queries answer. */
export const SIZE_WIDTH: Record<PreviewSize, number> = { computer: 1280, phone: 390 };

export interface PreviewMoment {
  id: string;
  label: string;
  /** Draws the moment from invented values; it reads no API and sends nothing. */
  render: (size: PreviewSize) => ReactNode;
}

/** What a `*.preview.tsx` file under apps/web/src/r15 exports as default. */
export interface ScreenPreview {
  id: string;
  title: string;
  /** Orders screens in the picker; ties break by title. */
  order?: number;
  moments: PreviewMoment[];
}

export type PreviewProblem = { file: string; problem: string };

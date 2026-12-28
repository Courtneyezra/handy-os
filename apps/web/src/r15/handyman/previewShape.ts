import type { ReactNode } from 'react';

/** The shape tools/preview finds by glob; kept structural because apps/web may not import tools. */
export interface ScreenPreview {
  id: string;
  title: string;
  order?: number;
  moments: { id: string; label: string; render: (size: 'computer' | 'phone') => ReactNode }[];
}

import defaults from '../../electron/services/export/defaultStyle.json';

type Alignment = 'left' | 'center' | 'right' | 'both';
export interface ParagraphStyle {
  font: string; size: number; bold: boolean; align: Alignment; before: number; after: number;
}
export interface ExportStylePreset {
  id: string;
  name: string;
  builtin?: boolean;
  /** Page dimensions in mm; font sizes and paragraph spacing in pt. */
  page: Omit<typeof defaults.page, 'paper'> & { paper: 'A4' | 'A3' | 'Letter' };
  body: ParagraphStyle & { indent: number; line: number; lineRule: 'multiple' | 'exact' };
  headings: (ParagraphStyle & { indent?: number })[];
  numbering: 'original' | 'none' | 'decimal' | 'chinese' | 'blind_dunhao';
  toc: boolean;
  tocDepth: number;
  table: typeof defaults.table;
  header: string;
  footer: string;
  pageNumber: 'none' | 'page' | 'pageTotal';
  pageAlign: Exclude<Alignment, 'both'>;
  watermark: string;
  blind: boolean;
  strictBlind: boolean;
  cover: typeof defaults.cover;
}

export function newStylePreset(): ExportStylePreset {
  return { ...structuredClone(defaults), id: crypto.randomUUID(), name: '个人模板' } as ExportStylePreset;
}

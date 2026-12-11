export interface PdfRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface RedactRegion {
  /** 1-based page number. */
  page: number;
  rects: PdfRect[];
}

export interface RedactOptions {
  drawBoxes: boolean;
  processImages: boolean;
  removeAnnotations: boolean;
  hitMode: 'overlap' | 'center';
  boxColor: [number, number, number];
}

export interface RedactReport {
  glyphsRemoved: number;
  imagesEdited: number;
  imagesRemoved: number;
  annotationsRemoved: number;
  formsRewritten: number;
}

export interface RecoveryEntry {
  id: string;
  name: string;
  kind: 'pdf' | 'docx';
  originalPath: string | null;
  savedAt: number;
}

export const REDACTION_OPTIONS: RedactOptions = {
  drawBoxes: true,
  processImages: true,
  removeAnnotations: true,
  hitMode: 'overlap',
  boxColor: [0, 0, 0],
};

export const ERASE_TEXT_OPTIONS: RedactOptions = {
  drawBoxes: false,
  processImages: false,
  removeAnnotations: false,
  hitMode: 'center',
  boxColor: [0, 0, 0],
};

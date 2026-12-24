export type RawRow = Record<string, unknown>;

export interface IngestState {
  backfillRowId: string | null;
  backfillDone: boolean;
  /** Latest source date seen, in source local format (YYYY-MM-DDTHH:MM:SS). */
  watermark: string | null;
}

export interface RunStats {
  pages: number;
  rowsExtracted: number;
  rowsAccepted: number;
  rowsRejected: number;
  duplicatesRemoved: number;
  addedRows: number;
  rejectionReasons: Record<string, number>;
  /** Counts keyed by target field name (e.g. closed_at, zip, latitude). */
  repairs: Record<string, number>;
}

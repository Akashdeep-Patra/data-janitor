export type RawRow = Record<string, unknown>;

export const NYC311_SOURCE_URL =
  "https://data.cityofnewyork.us/resource/erm2-nwe9.json";

export const NYC311_FIELDS = [
  ":id",
  "unique_key",
  "created_date",
  "closed_date",
  "agency",
  "agency_name",
  "complaint_type",
  "descriptor",
  "status",
  "borough",
  "incident_zip",
  "latitude",
  "longitude",
] as const;

export interface IngestState {
  backfillRowId: string | null;
  backfillDone: boolean;
  /** Latest source created_date seen, in Socrata local format (YYYY-MM-DDTHH:MM:SS). */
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
  repairs: {
    invalidClosedAt: number;
    invalidZip: number;
    invalidCoords: number;
  };
}

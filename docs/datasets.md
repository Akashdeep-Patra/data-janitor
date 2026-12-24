# Dataset plan and cleaning rules

## 1. Selection criteria

1. Free and public, with clear reuse terms.
2. No API key and no credit card needed.
3. Dirty in realistic ways ("a customer's bad export").
4. Fits the free storage budget.
5. Stable record ID and a date column, so reloads and trends work.
6. Easy to explain in one sentence.

## 2. Candidates considered

| Dataset | Source / format | License / terms | Messiness | Size and access | Fit |
| --- | --- | --- | --- | --- | --- |
| **NYC 311 Service Requests (2020–present)** | NYC Open Data, Socrata id `erm2-nwe9`; JSON API | NYC Open Data Terms of Use (public data) | Placeholder values, mixed case, missing closure dates, bad ZIP codes and coordinates, duplicate keys in re-fetches | 23,585,326 rows at source (checked 2026-12-23); `$limit=50000`, `$order`, `$where`, `:id` cursor; no app token needed | **Chosen** |
| CFPB Consumer Complaints | consumerfinance.gov API and CSV | US government public data | Date formats, product spelling variants, missing responses, narrative noise | API without key; monthly CSVs | Good backup; narrative text adds privacy work |
| Chicago 311 Service Requests | Chicago Open Data, Socrata | City terms | Duplicate requests, missing coordinates, category drift | Same API shape as NYC | Good backup |
| Inside Airbnb listings | Gzipped CSV + GeoJSON | CC BY 4.0 per source list (check terms) | Currency prices, percent fields, joins, missing values | City files 10–100 MB | Strong join exercise |
| MoMA collection | GitHub CSV/JSON | CC0 | Incomplete records, free text, date ranges | Tens of MB | Clean license; less dashboard story |
| Open Food Facts | CSV/JSONL/Parquet | ODbL + DbCL | Crowd units, missing nutrition, many languages | Multi-GB full dump | Share-alike obligations |
| UCI Online Retail | UCI `.xlsx` | CC BY 4.0 | Cancellations, negative quantities, duplicates | About 541k rows | Small backup; one snapshot |
| Clean Me If You Can | GitHub CSV | Research benchmark | Dirty addresses with ground truth | Millions of rows | Accuracy benchmark, not a dashboard |

## 3. Chosen dataset: NYC 311 Service Requests

**Story:** New York City publishes 311 service requests from many agencies. The raw feed is useful but messy.
Data Janitor turns it into clean, typed rows and a small dashboard.

**Why it wins:** free and keyless, refreshed daily, one stable ID (`unique_key`), a clean time axis
(`created_date`), categorical axes (`agency`, `complaint_type`, `borough`), and real messiness.

### Fields read from the API

The API names the complaint field `complaint_type`; the dashboard calls it "problem".

| API field | Stored column | Rule |
| --- | --- | --- |
| `:id` | cursor only | Used for the resumable backfill cursor; kept in rejected payloads |
| `unique_key` | `unique_key` (bigint PK) | Required, must parse as an integer |
| `created_date` | `created_at` (timestamptz) | Required; Socrata local timestamp in `America/New_York` |
| `closed_date` | `closed_at` (timestamptz) | Same timezone; set to `NULL` if earlier than `created_at` |
| `agency` | `agency` | Trim, collapse spaces, uppercase |
| `agency_name` | `agency_name` | Trim, collapse spaces; placeholder becomes `NULL` |
| `complaint_type` | `problem` | Required after normalization; uppercase |
| `descriptor` | `descriptor` | Trim, collapse spaces; placeholder becomes `NULL` |
| `status` | `status` | Title case (`in progress` → `In Progress`) |
| `borough` | `borough` | Uppercase and whitelist; other values become `NULL` |
| `incident_zip` | `zip` | First 5 digits from `12345`, `12345-6789`, or 9 digits; else `NULL` |
| `latitude`, `longitude` | `latitude`, `longitude` | Valid only inside NYC bounds (lat 40.4–41.0, lon -74.3 to -73.6); else `NULL` |

Not stored: address, intersection, city, police precinct, resolution text, and narrative fields. This keeps the
public page safe and small.

### Extraction modes

| Mode | Query shape | Notes |
| --- | --- | --- |
| Backfill | `$where=:id > '<cursor>'`, `$order=:id ASC`, `$limit=50000` | Walks the whole history; cursor saved per committed page |
| Incremental | `created_date >= '<watermark - lookback days>'`, ordered by `created_date, unique_key`, paged by offset | Default lookback 3 days; picks up new rows and recent updates |
| Dry-run live | `$order=created_date DESC`, `$limit=N` | Prints a cleaning summary; no database writes |
| File | Local JSON array | Used for the 40-row sample and offline tests |

Optional `SODA_APP_TOKEN` raises Socrata rate limits. `--limit N` caps a run for tests. `--page-size` is capped
at 50,000.

### Cleaning outcomes

| Case | Action | Counted as |
| --- | --- | --- |
| Missing or non-numeric `unique_key` | Reject with `invalid_unique_key` | Reject |
| Missing or unparseable `created_date` | Reject with `invalid_created_date` | Reject |
| Missing or placeholder `complaint_type` | Reject with `missing_complaint_type` | Reject |
| Placeholder strings (`N/A`, `Unknown`, `Unspecified`, `-`, `#`, `None`, `Null`, `Not Applicable`) | Set to `NULL` | Repair by normalization |
| Invalid ZIP | Set `zip = NULL`, keep row | `repairs.invalidZip` |
| Invalid or out-of-bounds coordinates | Set coordinate to `NULL`, keep row | `repairs.invalidCoords` |
| `closed_date` before `created_date` | Set `closed_at = NULL`, keep row | `repairs.invalidClosedAt` |
| Duplicate `unique_key` inside one page | Keep the last row | `duplicatesRemoved` |
| Unknown borough | Set `borough = NULL`; gold uses `Unknown` | — |

Rejected rows are written to `silver.rejects` with the original source fields, dataset id, and reason array. A
unique index on dataset id, payload hash, and reasons stops duplicate quarantines when the same page is fetched
again.

## 4. Observed results on real data

These are measured observations, not assumptions:

| Run | Result |
| --- | --- |
| 40-row live sample (`data/samples/nyc311-sample.json`) | 40/40 accepted, 0 rejected, 0 duplicates, 0 repairs |
| Live dry-run, 50,000 latest rows | 50,000 accepted, 0 rejected, 0 duplicates; 53 rows repaired because `closed_date < created_date` |
| Two bounded backfill pages of 250 rows | 250 + 250 accepted; cursor moved and resumed; 0 rejects |
| Fixture load twice | First load added 40 rows; second load added 0 (idempotent) |
| Full NYC 311 backfill | 23,585,326 rows by source count; loaded rows, progress, and run notes are visible in the dashboard and `meta.pipeline_runs` |

Final counts for repairs, duplicates, and rejects are recorded in `meta.pipeline_runs.notes` and the
dashboard. Rejects are rare in the public feed. Impossible closure dates and out-of-bounds values are repaired
and counted.

## 5. Add or swap a dataset with a manifest

**Supported dataset shape:** one flat record table. Each row has a key field, an optional date field, typed
fields, and one or more dimensions to count. The generic engine does not assume a dataset name, column names,
or a time column. It supports:

- sources: `socrata` (paged API), `rest` (paginated JSON with page or offset parameters, fixed `params`, and a
  dot-path `rowsPath`), `csv`, `json` (array or NDJSON), and `parquet`, each file source from a local `path` or
  an HTTP(S) `url`;
- field types: `text`, `integer`, `number`, `timestamp`, `boolean`;
- rules: `required`, `case` (`upper`, `lower`, `title`), placeholders, `format: zip5`, regex `pattern`,
  `valueMap`, `allowed`, `min`/`max`, `notBefore` another timestamp, and `split` on a text field to count each
  token of a multi-value dimension;
- optional date: when no field has `date: true`, the load time is used as the record time and the dataset
  still gets daily counts, dimension counts, API, and dashboard;
- incremental mode for every dated source: Socrata and REST use source-side filters or paging; CSV, JSON, and
  Parquet filter rows by the date field at or after `watermark - lookback days`;
- zero or more dimensions, a JSON record payload per row, and dashboard labels from the manifest, with
  `bar`/`ranking` for single panels or `bars`/`rankings` arrays for multiple panels.

Not covered yet: multi-sheet files, nested/relational data, and derived columns. Those are listed in
`TODO.md`.


The pipeline, schema, API, and dashboard are dataset-agnostic. A new dataset needs a manifest file, not code:

1. Copy `datasets/nyc311.json` or `datasets/example-events.json` to `datasets/<id>.json`.
2. Set `source.type` to `socrata` (endpoint, fields, cursor field, date field) or `csv` (local path or URL
   under `source.path` / `sourceUrl`).
3. Map fields with rules: `type` (`text`, `integer`, `number`, `timestamp`), `required`, `key`, `date`,
   optional `case` (`upper`, `title`), `format` (`zip5`), `allowed`, `min`/`max`, `notBefore` another field.
4. List aggregate dimensions (`dimensions`) and fill `dashboard` (headline, KPI dimensions, bar dimension,
   ranking dimension and labels).
5. Run the checks:

```bash
npx --yes pnpm@10 pipeline -- --dataset <id> --file <path> --dry-run
npx --yes pnpm@10 pipeline -- --dataset <id> --file <path> --reset   # load into Neon
npx --yes pnpm@10 test
```

6. Reload the dashboard. The dataset picker lists all rows in `meta.datasets`.

Rules and limits: source fields and target names must be simple identifiers; exactly one `key` and one
`date` field; every dimension must be a target field; unsafe or incomplete manifests fail at load time.
Socrata sources support resumable backfill and incremental mode. CSV sources support `--file` loads.

Working proofs:

- `example-events` (`datasets/example-events.json`, `data/samples/events.csv`): a 6-row CSV with a timestamp,
  uppercase/title rules, allowed values, and numeric bounds.
- `example-inventory` (`datasets/example-inventory.json`, `data/samples/inventory.csv`): a 5-row snapshot
  with **no date column**, boolean field, lowercase case, regex key rule, `valueMap`, and min bound.
- `chicago311` (`datasets/chicago311.json`): a second real Socrata dataset (`data.cityofchicago.org` resource
  `v6vf-nfxy`, 15,169,454 rows at source on 2026-12-24). Fields were verified against the API: `sr_number`
  key, `created_date` / `closed_date` in `America/Chicago`, request type, status, department, ZIP, ward,
  community area, and Chicago coordinate bounds. Dashboard uses two bar charts (`status`, `department`) and
  two rankings (`request_type`, `ward`).
- Chicago live checks on 2026-12-24: `--dry-run --limit 250` read 250 rows with 250 accepted and 0 rejects;
  `--backfill --limit 2000` loaded 2,000 rows with 0 rejects and 0 repairs.

All four manifests load through the same engine into the same tables under their own dataset ids and render
on the same dashboard.

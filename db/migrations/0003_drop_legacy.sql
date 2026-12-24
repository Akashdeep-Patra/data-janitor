-- 0003_drop_legacy.sql — retire the NYC-specific tables from the first proof.
-- The generic tables in 0002_generic_datasets.sql serve every dataset now.
-- Data in these tables was test data loaded before the generic rollout.

DROP TABLE IF EXISTS silver.service_requests;
DROP TABLE IF EXISTS silver.rejected_rows;
DROP TABLE IF EXISTS silver.agencies;
DROP TABLE IF EXISTS silver.problems;
DROP TABLE IF EXISTS gold.daily_requests;
DROP TABLE IF EXISTS gold.daily_totals;
DROP TABLE IF EXISTS gold.borough_requests;
DROP TABLE IF EXISTS gold.problem_totals;

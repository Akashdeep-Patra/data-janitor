import assert from "node:assert/strict";
import { test } from "node:test";
import { apiErrorMessage, chooseDataset } from "../src/api.ts";

test("dataset picker keeps a valid choice, else picks default, fallback, or first", () => {
  const list = [
    { id: "a" },
    { id: "b", isDefault: true },
    { id: "c" },
  ];
  assert.equal(chooseDataset(list, "c", ""), "c");
  assert.equal(chooseDataset(list, "missing", ""), "b");
  assert.equal(chooseDataset(list, "", ""), "b");
  assert.equal(chooseDataset([{ id: "a" }, { id: "c" }], "", "c"), "c");
  assert.equal(chooseDataset([{ id: "a" }, { id: "c" }], "missing", "missing"), "a");
  assert.equal(chooseDataset([], "x", "x"), "x");
});

test("API error messages show the error field or the HTTP status", () => {
  assert.equal(apiErrorMessage(404, { error: "dataset_not_found" }), "dataset_not_found");
  assert.equal(apiErrorMessage(500, { detail: "boom" }), "API returned 500");
  assert.equal(apiErrorMessage(503, null), "API returned 503");
  assert.equal(apiErrorMessage(400, "text"), "API returned 400");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { korean } from "../src/lib/ko.ts";
import { vietnamese } from "../src/lib/vi.ts";

test("vi and ko have identical key sets", () => {
  const ko = Object.keys(korean);
  const vi = new Set(Object.keys(vietnamese));
  assert.deepEqual(
    ko.filter((k) => !vi.has(k)),
    [],
  );
  assert.deepEqual(
    [...vi].filter((k) => !(k in korean)),
    [],
  );
});

test("every placeholder in a key survives in its vi translation", () => {
  for (const [key, value] of Object.entries(vietnamese)) {
    for (const p of key.match(/\{[^}]+\}|%[sd]|<[^>]+>|\$\d/g) ?? [])
      assert.ok(value.includes(p), `${key} lost ${p}`);
    assert.ok(value.trim(), `${key} is empty`);
  }
});

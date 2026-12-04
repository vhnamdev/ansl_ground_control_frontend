import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { toast, useToastStore } from "../src/lib/toast.ts";

afterEach(() => useToastStore.getState().clear());

test("toast.promise replaces one loading toast with success", async () => {
  let resolve;
  const pending = new Promise((done) => {
    resolve = done;
  });
  const result = toast.promise(pending, {
    loading: "Loading",
    success: (result) => `Saved ${result}`,
    error: "Failed",
  });
  await new Promise((done) => setTimeout(done, 320));
  assert.deepEqual(
    useToastStore.getState().items.map(({ kind, title }) => ({ kind, title })),
    [{ kind: "loading", title: "Loading" }],
  );
  resolve(42);
  const value = await result;
  assert.equal(value, 42);
  assert.deepEqual(
    useToastStore.getState().items.map(({ kind, title }) => ({ kind, title })),
    [{ kind: "success", title: "Saved 42" }],
  );
});

test("toast.promise keeps the rejection and replaces loading with error", async () => {
  const failure = new Error("backend rejected ARM");
  await assert.rejects(
    toast.promise(Promise.reject(failure), {
      loading: "Arming",
      success: "Armed",
      error: (error) => ({
        title: "Arm rejected",
        detail: error.message,
      }),
    }),
    failure,
  );
  assert.deepEqual(useToastStore.getState().items[0], {
    id: useToastStore.getState().items[0].id,
    kind: "error",
    title: "Arm rejected",
    detail: "backend rejected ARM",
  });
});

test("toasts stack newest first, cap at four, and dismiss by id", () => {
  for (let index = 1; index <= 5; index += 1) toast.info(`Notice ${index}`);
  const items = useToastStore.getState().items;
  assert.deepEqual(
    items.map((item) => item.title),
    ["Notice 5", "Notice 4", "Notice 3", "Notice 2"],
  );
  toast.dismiss(items[1].id);
  assert.deepEqual(
    useToastStore.getState().items.map((item) => item.title),
    ["Notice 5", "Notice 3", "Notice 2"],
  );
});

test("repeated stream errors update one toast per robot", () => {
  toast.error("first failure", "teleop-robot-a");
  toast.error("second failure", "teleop-robot-a");
  toast.error("other robot", "teleop-robot-b");
  assert.equal(useToastStore.getState().items.length, 2);
  assert.equal(
    useToastStore.getState().items.find((item) => item.id === "teleop-robot-a")
      .title,
    "second failure",
  );
});

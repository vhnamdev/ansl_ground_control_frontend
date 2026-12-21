import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import ts from "typescript";

const root = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(import.meta.url);
const cache = new Map();
function load(name, from = resolve(root, "src/lib/backend/store.ts")) {
  if (!name.startsWith(".") && !name.startsWith("@/") && !name.startsWith("/"))
    return require(name);
  let path = name.startsWith("@/")
    ? resolve(root, "src", name.slice(2))
    : resolve(dirname(from), name);
  for (const ext of ["", ".ts", ".tsx"])
    if (existsSync(path + ext) && /\.tsx?$/.test(path + ext)) {
      path += ext;
      break;
    }
  if (cache.has(path)) return cache.get(path).exports;
  const loaded = { exports: {} };
  cache.set(path, loaded);
  const code = ts.transpileModule(readFileSync(path, "utf8"), {
    fileName: path,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  new Function("require", "module", "exports", code)(
    (id) => load(id, path),
    loaded,
    loaded.exports,
  );
  return loaded.exports;
}
const { useBackend, putSnapshot, dismissRuns } = load("@/lib/backend/store");
const { useGcs } = load("@/lib/store");
const { useTeam } = load("@/lib/team-store");
const S = { UPLOADED: 2, ACTIVE: 3, COMPLETED: 5 };
let seq = 0;
const snap = (state, missionId = "m-1") =>
  putSnapshot({
    robotId: "r1",
    state: {
      header: { robotId: "r1", sessionId: "s", sequence: BigInt(++seq) },
      mission: { missionId, version: 1, state, currentIndex: 0 },
    },
  });
function reset() {
  useBackend.setState({
    snapshots: {},
    dismissedRuns: {},
    sentDrafts: {},
    missionEditors: {},
  });
  useGcs.setState({
    selectedId: "r1",
    waypoints: [{ id: "w", lat: 1, lng: 2 }],
  });
}

test("stale COMPLETED snapshot of the same version does not wipe a fresh upload", () => {
  reset();
  snap(S.COMPLETED);
  useBackend.setState({ sentDrafts: { r1: { key: "m-1@1", live: false } } });
  snap(S.COMPLETED); // stale
  assert.equal(useGcs.getState().waypoints.length, 1);
  snap(S.UPLOADED);
  assert.equal(useGcs.getState().waypoints.length, 1);
  snap(S.ACTIVE);
  snap(S.COMPLETED);
  assert.equal(useGcs.getState().waypoints.length, 0);
  assert.equal(useBackend.getState().sentDrafts.r1, undefined);
});

test("a stop of the sent run clears the draft once it was live; an unsent draft stays", () => {
  reset();
  snap(S.ACTIVE);
  dismissRuns(["r1"]);
  assert.equal(useGcs.getState().waypoints.length, 1); // nothing was sent
  useBackend.setState({ sentDrafts: { r1: { key: "m-1@1", live: false } } });
  snap(S.ACTIVE);
  dismissRuns(["r1"]);
  assert.equal(useGcs.getState().waypoints.length, 0);
});

test("a team card's route disappears when its robot's run ends, not on a repeated terminal snapshot", () => {
  reset();
  const card = (id, state) => ({
    id,
    tool: "go_to",
    robotId: "r1",
    args: {},
    text: "x",
    sendable: true,
    state,
    route: [
      [1, 2],
      [3, 4],
    ],
  });
  useTeam
    .getState()
    .patch({ proposals: [card("a", "done"), card("b", "pending")] });
  snap(S.ACTIVE);
  assert.ok(useTeam.getState().proposals.every((p) => p.route));
  snap(S.COMPLETED);
  const [a, b] = useTeam.getState().proposals;
  assert.equal(a.route, undefined);
  assert.ok(b.route); // pending card keeps its route
  useTeam.getState().patch({ proposals: [card("c", "done")] });
  snap(S.COMPLETED); // stale repeat
  assert.ok(useTeam.getState().proposals[0].route);
});

test("STOP on an uploaded run stays hidden through repeated UPLOADED snapshots; a new upload shows it", () => {
  reset();
  snap(S.UPLOADED);
  dismissRuns(["r1"]);
  assert.equal(useBackend.getState().dismissedRuns.r1, "m-1@1");
  snap(S.UPLOADED);
  snap(S.UPLOADED);
  assert.equal(useBackend.getState().dismissedRuns.r1, "m-1@1");
  // A new upload of the same version: the editor's ACK clears the stop.
  useBackend.setState({ dismissedRuns: {} });
  assert.equal(useBackend.getState().dismissedRuns.r1, undefined);
  // A stopped run later re-reported UPLOADED after another state is a new upload.
  dismissRuns(["r1"]);
  snap(S.COMPLETED);
  snap(S.UPLOADED);
  assert.equal(useBackend.getState().dismissedRuns.r1, undefined);
});

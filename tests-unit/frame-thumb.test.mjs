import { test } from "node:test";
import assert from "node:assert/strict";
import { frameDataUrl } from "../src/lib/frame-thumb.ts";
import { geofenceFeatures } from "../src/lib/plan-geofence.ts";
import {
  DEFAULT_LAYERS,
  LAYER_IDS,
  LAYER_KEYS,
} from "../src/lib/map-layers.ts";

const fakeCanvas = () => {
  const calls = [];
  return {
    calls,
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: (...a) => calls.push(a) }),
    toDataURL: (type) => `data:${type};base64,AAAA`,
  };
};

test("frameDataUrl scales to at most 320 px wide and returns a JPEG", () => {
  const c = fakeCanvas();
  const url = frameDataUrl(
    { videoWidth: 1280, videoHeight: 720, readyState: 4 },
    () => c,
  );
  assert.equal(url, "data:image/jpeg;base64,AAAA");
  assert.equal(c.width, 320);
  assert.equal(c.height, 180);
  assert.equal(c.calls.length, 1);
});

test("frameDataUrl keeps small frames and refuses a video without a frame", () => {
  const c = fakeCanvas();
  frameDataUrl({ videoWidth: 160, videoHeight: 90, readyState: 4 }, () => c);
  assert.equal(c.width, 160);
  assert.equal(
    frameDataUrl({ videoWidth: 0, videoHeight: 0, readyState: 0 }, fakeCanvas),
    undefined,
  );
  assert.equal(
    frameDataUrl(
      { videoWidth: 640, videoHeight: 480, readyState: 1 },
      fakeCanvas,
    ),
    undefined,
  );
});

test("frameDataUrl swallows a tainted canvas", () => {
  const c = fakeCanvas();
  c.toDataURL = () => {
    throw new Error("tainted");
  };
  assert.equal(
    frameDataUrl({ videoWidth: 640, videoHeight: 480, readyState: 4 }, () => c),
    undefined,
  );
});

test("geofenceFeatures closes rings and tells inclusion from exclusion", () => {
  const v = (a, b) => ({ latitudeDeg: a, longitudeDeg: b });
  const f = geofenceFeatures(
    {
      inclusion: [{ vertices: [v(1, 2), v(1, 3), v(2, 3)] }],
      exclusion: [
        { vertices: [v(1, 2), v(1, 3)] },
        { vertices: [v(0, 0), v(0, 1), v(1, 1)] },
      ],
    },
    "#abc",
  );
  assert.deepEqual(
    f.map((x) => x.properties.kind),
    ["include", "exclude"],
  );
  assert.deepEqual(f[0].geometry.coordinates[0].at(-1), [2, 1]);
  assert.equal(f[0].geometry.coordinates[0].length, 4);
  assert.deepEqual(geofenceFeatures(undefined, "#abc"), []);
});

test("Geofence is a map layer, on by default", () => {
  assert.ok(LAYER_KEYS.includes("geofence"));
  assert.equal(DEFAULT_LAYERS.geofence, true);
  assert.ok(LAYER_IDS.geofence.length >= 3);
});

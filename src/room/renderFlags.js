// Shared between the room, the water and the renderer.

// World height below which the room is visible (the scan-line "print").
// Shared by every room material and by the depth pre-pass.
export const REVEAL = { value: -100 }; // nothing printed until the room sets it

// The scene under the water, for the water's refraction: colour and depth of
// everything drawn before the water (set by the room renderer while it draws
// the water; `on` is 0 whenever they aren't available).
export const SCENE_UNDER = { color: { value: null }, depth: { value: null }, on: { value: 0 } };

export const renderFlags = {
  // true while the depth-only pre-pass is drawing (the water skips its
  // reflection render then)
  prepass: false,
  // true while the scan-line reveal runs
  revealing: false,
  // transparent things that must not write depth in the pre-pass:
  // fn(object) -> true when it should be hidden right now
  hideInPrepass: new Map(),
  // drawn after everything else, on top of the finished scene: the water
  // (which looks at what's under it) and the fireflies above it, in order
  afterWater: [],
  // what the camera / room is doing right now (the renderer only changes
  // resolution or frame rate while it is "idle" or "focused")
  phase: "idle",
  // CPU time spent submitting the last frame's draw calls
  cpuMs: 0,
  // set by the room renderer: GPU time per frame (ms, averaged), the frame
  // rate it paces to, and the interval of every frame it actually drew
  // (drained by the perf readout)
  paced: false,
  gpuMs: null,
  capFps: 0,
  rendered: [],
};

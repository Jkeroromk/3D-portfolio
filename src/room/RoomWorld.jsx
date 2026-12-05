import { useFrame, useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import {
  BackSide,
  Color,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  PerspectiveCamera,
  Plane,
  ShaderMaterial,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderTarget,
} from "three";
import { live } from "./lighting.js";
import { MOBILE } from "./device.js";
import { renderFlags, REVEAL, SCENE_UNDER } from "./renderFlags.js";

/*
 * The world around the room: a sky dome that follows the lighting preset
 * (stars at night) and calm water with ripples and a real-time reflection of
 * the terrace, the outer walls and the sky. Looking down, the water is clear:
 * white sand with moving caustics, shelving away from the terrace, tinted
 * turquoise in the shallows and deeper blue further out. The reflection only renders the
 * meshes on REFLECT_LAYER, at reduced resolution; phones skip it and reflect
 * the sky colour only.
 *
 * Refraction: the water is drawn after everything else (see RoomRenderer), so
 * it can look up the colour and depth of what is really under it - the
 * terrace walls and steps going down into the water, the floats, the ducks'
 * undersides - along the bent view ray. Where the ray meets nothing but sea
 * floor, the sand is computed here.
 */

export const REFLECT_LAYER = 1;
export const WATER_Y = -1.7; // 0.4 m below the room floor, as in the Blender concept
// The terrace the room stands on, in world space: centre (x, z) and half size.
// The room sets the real numbers from the manifest once it has loaded; these
// are the same values, so the water looks right from the first frame.
export const terrace = {
  rect: new Vector4(0.02, 0.9, 2.97, 2.62),
  steps: new Vector4(-0.14, 1.86, 3.52, 4.9),
  floats: [], // { x, z, r } of things floating on the water, world space
};
// half size kept for the ducks' path round the terrace
export const PLINTH_HALF = new Vector2(2.97, 2.62);

// Ripples anyone can drop into the water (clicks, ducks surfacing, koi
// splashing): x, z, start time, strength. Oldest one is recycled.
const MAX_RIPPLES = 8;
const ripples = Array.from({ length: MAX_RIPPLES }, () => new Vector4(0, 0, -100, 0));
let rippleNext = 0;
let clockNow = 0;
export function addRipple(x, z, strength = 1) {
  ripples[rippleNext].set(x, z, clockNow, strength);
  rippleNext = (rippleNext + 1) % MAX_RIPPLES;
}


const skyVertex = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    vec4 p = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * p;
  }
`;

const skyFragment = /* glsl */ `
  uniform vec3 uTop;
  uniform vec3 uHorizon;
  uniform float uNight;
  uniform float uTime;
  varying vec3 vDir;
  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  void main() {
    vec3 d = normalize(vDir);
    float t = clamp(d.y * 1.4 + 0.05, 0.0, 1.0);
    vec3 col = mix(uHorizon, uTop, pow(t, 0.55));
    // stars at night, fading out towards the horizon
    if (uNight > 0.01 && d.y > 0.0) {
      vec3 g = d * 260.0;
      vec3 cell = floor(g);
      float h = hash(cell);
      if (h > 0.9965) {
        vec3 c = cell + 0.5 + 0.35 * (vec3(hash(cell + 1.3), hash(cell + 2.7), hash(cell + 4.1)) - 0.5);
        float r = length(g - c);
        float tw = 0.65 + 0.35 * sin(uTime * (1.5 + h * 3.0) + h * 60.0);
        col += vec3(0.9, 0.92, 1.0) * smoothstep(0.32, 0.0, r) * tw * uNight * smoothstep(0.0, 0.35, d.y);
      }
    }
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

const waterVertex = /* glsl */ `
  uniform mat4 uTexMat;
  varying vec3 vWorld;
  varying vec4 vReflect;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xyz;
    vReflect = uTexMat * w;
    gl_Position = projectionMatrix * (modelViewMatrix * vec4(position, 1.0));
  }
`;

const waterFragment = /* glsl */ `
  uniform sampler2D uReflect;
  uniform float uHasReflect;
  uniform float uTime;
  uniform float uDay;     // 1 by day, 0 at night
  uniform vec3 uDeep;     // the preset's water colour (night scatter)
  uniform vec3 uTop;
  uniform vec3 uHorizon;
  uniform vec3 uGlow;     // room light spilling out at night
  uniform vec3 uLed;      // the terrace's LED strip at night
  uniform vec4 uTerrace;  // centre xz, half size xz of the terrace body
  uniform vec4 uSteps;    // x0, x1, z0, z1 of the steps going into the water
  uniform vec4 uRipples[${MAX_RIPPLES}];
  uniform sampler2D uScene;      // what was drawn before the water
  uniform sampler2D uSceneDepth;
  uniform float uHasScene;
  uniform float uReveal;         // print-out height: the submerged walls grow with it
  uniform mat4 uProj;
  uniform mat4 uProjInv;
  uniform mat4 uViewInv;
  varying vec3 vWorld;
  varying vec4 vReflect;

  float rectDist(vec2 p, vec2 c, vec2 h) {
    vec2 q = abs(p - c) - h;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
  }

  // height of the water surface: a few slow swells, small wind ripples and
  // rings travelling out from the terrace. Returns (height, d/dx, d/dz).
  vec3 wave(vec2 p, vec2 dir, float freq, float speed, float amp) {
    float ph = dot(p, dir) * freq + uTime * speed;
    return vec3(sin(ph) * amp, cos(ph) * amp * freq * dir);
  }
  vec3 surface(vec2 p) {
    vec3 h = vec3(0.0);
    h += wave(p, normalize(vec2(1.0, 0.35)), 0.9, 0.55, 0.022);
    h += wave(p, normalize(vec2(-0.45, 1.0)), 1.6, 0.85, 0.012);
    h += wave(p, normalize(vec2(0.8, -0.6)), 3.1, 1.40, 0.006);
    h += wave(p, normalize(vec2(-1.0, -0.2)), 5.3, 2.10, 0.003);
    h += wave(p, normalize(vec2(0.2, 1.0)), 8.7, 2.90, 0.0016);
    // rings from the terrace edges
    vec2 rel = p - uTerrace.xy;
    vec2 q = abs(rel) - uTerrace.zw;
    float dist = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
    if (dist > 0.0) {
      vec2 grad = q.x > q.y ? vec2(sign(rel.x), 0.0) : vec2(0.0, sign(rel.y));
      if (q.x > 0.0 && q.y > 0.0) grad = normalize(max(q, 0.0)) * sign(rel);
      float k = 9.0;
      float env = exp(-dist * 0.55) * smoothstep(0.0, 0.25, dist);
      float ph = dist * k - uTime * 1.9;
      h.x += sin(ph) * 0.010 * env;
      h.yz += grad * cos(ph) * 0.010 * k * env;
    }
    // ripples dropped in by clicks, ducks and fish
    for (int i = 0; i < ${MAX_RIPPLES}; i++) {
      vec4 rp = uRipples[i];
      float age = uTime - rp.z;
      if (age < 0.0 || age > 4.0 || rp.w <= 0.0) continue;
      vec2 dv = p - rp.xy;
      float d = length(dv) + 1e-4;
      float front = age * 1.15;
      float x = d - front;
      float env = exp(-x * x * 10.0) * exp(-age * 0.9) * smoothstep(0.0, 0.15, age) * rp.w;
      float k = 16.0;
      h.x += sin(x * k) * 0.02 * env;
      h.yz += (dv / d) * cos(x * k) * 0.02 * k * env;
    }
    return h;
  }

  /* ---- the sea floor seen through the water ---- */

  // white sand, shallow by the terrace and shelving away from it
  float bedDepth(vec2 p) {
    float d = max(rectDist(p, uTerrace.xy, uTerrace.zw), 0.0);
    return 0.36 + 0.16 * d + 0.01 * d * d;
  }
  vec2 hash2(vec2 p) {
    p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
    return fract(sin(p) * 43758.5453);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash2(i).x, b = hash2(i + vec2(1.0, 0.0)).x;
    float c = hash2(i + vec2(0.0, 1.0)).x, d = hash2(i + vec2(1.0, 1.0)).x;
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }
  // distance to the nearest cell edge of a slowly moving cell pattern
  float cellEdge(vec2 x, float t) {
    vec2 n = floor(x);
    vec2 f = fract(x);
    float d1 = 8.0;
    float d2 = 8.0;
    for (int j = -1; j <= 1; j++) {
      for (int i = -1; i <= 1; i++) {
        vec2 g = vec2(float(i), float(j));
        vec2 o = 0.5 + 0.42 * sin(t + 6.2831 * hash2(n + g));
        float d = length(g + o - f);
        if (d < d1) {
          d2 = d1;
          d1 = d;
        } else if (d < d2) {
          d2 = d;
        }
      }
    }
    return d2 - d1;
  }
  // sunlight focused by the waves into thin bright lines on the sand
  float caustics(vec2 p) {
    vec2 w = vec2(noise(p * 0.9 + uTime * 0.12), noise(p * 0.9 - uTime * 0.1 + 7.3)) * 0.8;
    float e = min(cellEdge(p * 0.6 + w, uTime * 0.6), cellEdge(p * 0.85 + vec2(3.7, 1.3) - w, uTime * 0.75 + 2.0));
    return smoothstep(0.11, 0.0, e) * (0.55 + 0.45 * noise(p * 0.5 + 3.1));
  }
  vec3 sand(vec2 p) {
    float n = noise(p * 0.35) * 0.6 + noise(p * 1.7) * 0.4;
    float ripple = 0.5 + 0.5 * sin(dot(p, vec2(0.6, 1.9)) * 2.6 + noise(p * 0.8) * 5.0);
    return mix(vec3(0.84, 0.82, 0.74), vec3(0.97, 0.95, 0.88), n) * (0.95 + 0.05 * ripple);
  }

  // where the view ray, bent by the surface, meets the sand or the terrace's
  // submerged sides. Returns the lit colour there; s = path length in water.
  vec3 underwater(vec3 p, vec3 r, out float s, out float depth) {
    float down = max(-r.y, 0.12);
    // march to the sloping bed (two refinements are plenty)
    s = bedDepth(p.xz) / down;
    s = bedDepth(p.xz + r.xz * s) / down;
    s = bedDepth(p.xz + r.xz * s) / down;
    vec3 col;
    bool wall = false;
    // the terrace body and the steps reach down to the bed
    for (int k = 0; k < 2; k++) {
      vec2 lo = k == 0 ? uTerrace.xy - uTerrace.zw : uSteps.xz;
      vec2 hi = k == 0 ? uTerrace.xy + uTerrace.zw : uSteps.yw;
      vec2 inv = 1.0 / (r.xz + vec2(1e-5));
      vec2 t0 = (lo - p.xz) * inv;
      vec2 t1 = (hi - p.xz) * inv;
      vec2 tn = min(t0, t1);
      vec2 tf = max(t0, t1);
      float enter = max(tn.x, tn.y);
      float leave = min(tf.x, tf.y);
      // (only the part the print has reached)
      if (enter > 0.0 && enter < leave && enter < s && p.y + r.y * enter < uReveal) {
        s = enter;
        wall = true;
      }
    }
    vec3 hit = p + r * s;
    depth = -r.y * s;
    float sd = rectDist(hit.xz, uTerrace.xy, uTerrace.zw);
    float d = max(sd, 0.0);
    // under the terrace itself (only ever seen while it prints) no light reaches
    float lit = smoothstep(-0.06, 0.02, sd);
    vec3 base = wall ? vec3(0.80, 0.77, 0.70) : sand(hit.xz);
    // daylight, with caustics; at night the LED strip washes the nearby sand
    float c = wall ? 0.35 * caustics(hit.xz + hit.y * 1.3) : caustics(hit.xz);
    vec3 sun = vec3(1.0, 0.98, 0.92) * (0.85 + 0.32 * c * exp(-depth * 0.35));
    vec3 moon = vec3(0.04, 0.055, 0.09);
    vec3 led = uLed * (wall ? exp(-depth * 3.5) * 1.2 : exp(-d * 3.0) * 0.35 * lit);
    vec3 glow = uGlow * exp(-d * 1.1) * 0.6 * lit;
    col = base * (sun * uDay + (moon + led + glow) * (1.0 - uDay));
    return col;
  }

  // March the bent ray through the scene drawn so far: the first submerged
  // surface it passes behind. Returns false if it only finds open water.
  bool sceneUnder(vec3 p, vec3 r, float reach, out vec3 col, out vec3 hit) {
    for (int i = 1; i <= 6; i++) {
      vec3 q = p + r * (reach * float(i) / 6.0);
      vec4 vq = viewMatrix * vec4(q, 1.0);
      vec4 c = uProj * vq;
      vec2 ndc = c.xy / c.w;
      vec2 uv = ndc * 0.5 + 0.5;
      if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return false;
      float z = texture2D(uSceneDepth, uv).r;
      if (z >= 0.99999) continue; // sky
      vec4 g = uProjInv * vec4(ndc, z * 2.0 - 1.0, 1.0);
      g.xyz /= g.w;
      float behind = g.z - vq.z; // > 0: the ray point is behind what's drawn there
      if (behind > -0.015) {
        hit = (uViewInv * vec4(g.xyz, 1.0)).xyz;
        // only things under the surface, and not something far in front of the ray
        if (hit.y > ${WATER_Y.toFixed(3)} - 0.005 || behind > 0.7) return false;
        // inside the solid terrace there are only its hidden inner faces
        // (seen while it prints): show the sand there instead
        vec2 inT = abs(hit.xz - uTerrace.xy) - uTerrace.zw;
        if (max(inT.x, inT.y) < -0.05) return false;
        col = texture2D(uScene, uv).rgb;
        return true;
      }
    }
    return false;
  }

  void main() {
    vec3 s = surface(vWorld.xz);
    vec3 n = normalize(vec3(-s.y, 1.0, -s.z));
    vec3 v = normalize(cameraPosition - vWorld);
    float cosv = max(dot(n, v), 0.0);
    float fres = 0.02 + 0.98 * pow(1.0 - cosv, 5.0);

    // sky (and the room) seen in the water
    vec3 r = reflect(-v, n);
    float t = clamp(r.y * 1.4 + 0.05, 0.0, 1.0);
    vec3 sky = mix(uHorizon, uTop, pow(t, 0.55));
    vec3 refl = sky;
    if (uHasReflect > 0.5) {
      vec2 uv = vReflect.xy / vReflect.w + n.xz * 0.045;
      vec4 rc = texture2D(uReflect, uv);
      refl = mix(sky, rc.rgb, rc.a);
    }

    // looking down through clear water: the bed, tinted by the water on the way
    vec3 rd = refract(-v, n, 1.0 / 1.33);
    float path;
    float depth;
    vec3 bed = underwater(vWorld, rd, path, depth);
    if (uHasScene > 0.5) {
      vec3 sc;
      vec3 hit;
      if (sceneUnder(vWorld, rd, min(path, 3.0), sc, hit)) {
        path = distance(vWorld, hit);
        depth = ${WATER_Y.toFixed(3)} - hit.y;
        // the baked surfaces already carry their light; add the moving caustics by day
        bed = sc * (0.9 + 0.45 * caustics(hit.xz + hit.y * 1.3) * exp(-depth * 0.5) * uDay);
      }
    }
    float L = path + depth; // light goes down to the bed and back up to the eye
    vec3 sigma = mix(vec3(0.9, 0.5, 0.35), vec3(0.36, 0.09, 0.065), uDay);
    vec3 T = exp(-sigma * L);
    vec3 scatter = mix(uDeep * 0.8, vec3(0.03, 0.30, 0.40), uDay);
    vec3 under = bed * T + scatter * (1.0 - T);

    vec3 col = mix(under, refl, fres);
    // the sun's glint on the waves
    vec3 sunDir = normalize(vec3(-0.45, 0.62, 0.64));
    col += vec3(1.0, 0.95, 0.85) * pow(max(dot(r, sunDir), 0.0), 420.0) * 2.2 * uDay;
    // the room's lights spill onto the water close to the terrace
    float psd = rectDist(vWorld.xz, uTerrace.xy, uTerrace.zw);
    float pd = max(psd, 0.0);
    float pout = smoothstep(-0.06, 0.02, psd); // none inside the terrace's footprint
    col += uGlow * exp(-pd * 1.6) * 0.35 * pout;
    col += uLed * exp(-pd * 4.0) * 0.08 * pout;
    // haze into the horizon
    float dist = length(vWorld.xz - uTerrace.xy);
    col = mix(col, uHorizon, smoothstep(12.0, 50.0, dist));
    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

export default function RoomWorld() {
  const { gl, scene, camera, size } = useThree();
  const water = useRef();
  const sky = useRef();

  const skyMat = useMemo(
    () =>
      new ShaderMaterial({
        uniforms: {
          uTop: { value: new Color() },
          uHorizon: { value: new Color() },
          uNight: { value: 0 },
          uTime: { value: 0 },
        },
        vertexShader: skyVertex,
        fragmentShader: skyFragment,
        side: BackSide,
        depthWrite: false,
      }),
    []
  );

  const reflect = useMemo(() => {
    if (MOBILE) return null;
    const rt = new WebGLRenderTarget(512, 256, { type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter });
    const cam = new PerspectiveCamera();
    cam.layers.set(REFLECT_LAYER);
    return { rt, cam, texMat: new Matrix4() };
  }, []);

  const waterMat = useMemo(
    () =>
      new ShaderMaterial({
        uniforms: {
          uReflect: { value: reflect ? reflect.rt.texture : null },
          uHasReflect: { value: reflect ? 1 : 0 },
          uTexMat: { value: reflect ? reflect.texMat : new Matrix4() },
          uTime: { value: 0 },
          uDay: { value: 1 },
          uDeep: { value: new Color() },
          uTop: { value: new Color() },
          uHorizon: { value: new Color() },
          uGlow: { value: new Vector3() },
          uLed: { value: new Vector3() },
          uTerrace: { value: terrace.rect },
          uSteps: { value: terrace.steps },
          uRipples: { value: ripples },
          uScene: SCENE_UNDER.color,
          uSceneDepth: SCENE_UNDER.depth,
          uHasScene: SCENE_UNDER.on,
          uReveal: REVEAL,
          uProj: { value: new Matrix4() },
          uProjInv: { value: new Matrix4() },
          uViewInv: { value: new Matrix4() },
        },
        vertexShader: waterVertex,
        fragmentShader: waterFragment,
      }),
    [reflect]
  );

  // reflection resolution follows the canvas (half size, capped)
  useEffect(() => {
    if (!reflect) return;
    const dpr = gl.getPixelRatio();
    const w = Math.min(1024, Math.round(size.width * dpr * 0.5));
    reflect.rt.setSize(w, Math.round((w * size.height) / size.width));
  }, [size, reflect, gl]);

  useEffect(
    () => () => {
      if (reflect) reflect.rt.dispose();
      skyMat.dispose();
      waterMat.dispose();
    },
    []
  );

  // scratch objects for the mirror camera
  const tmp = useMemo(
    () => ({
      normal: new Vector3(0, 1, 0),
      point: new Vector3(0, WATER_Y, 0),
      view: new Vector3(),
      target: new Vector3(),
      look: new Vector3(),
      rot: new Matrix4(),
      plane: new Plane(),
      clip: new Vector4(),
      q: new Vector4(),
    }),
    []
  );

  useFrame((state) => {
    const time = state.clock.elapsedTime;
    clockNow = time;
    const night = live.night;
    const I = live.intro;

    skyMat.uniforms.uTop.value.copy(live.skyTop);
    skyMat.uniforms.uHorizon.value.copy(live.skyHorizon);
    skyMat.uniforms.uNight.value = night;
    skyMat.uniforms.uTime.value = time;
    if (sky.current) sky.current.position.copy(camera.position);

    const u = waterMat.uniforms;
    u.uTime.value = time;
    u.uDay.value = 1 - night;
    u.uDeep.value.copy(live.water);
    // light from the terrace and the room only once the print has reached it
    const smooth = (a, b, x) => {
      const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
      return t * t * (3 - 2 * t);
    };
    const ledOn = smooth(WATER_Y + 0.15, WATER_Y + 0.4, REVEAL.value);
    const roomOn = smooth(WATER_Y + 0.4, WATER_Y + 1.6, REVEAL.value);
    // the LED strip under the terrace edge: warm white, on at night
    u.uLed.value.set(1.0, 0.62, 0.3).multiplyScalar(night * I.base * 0.9 * ledOn);
    u.uTop.value.copy(live.skyTop);
    u.uHorizon.value.copy(live.skyHorizon);
    const L = live.layers;
    u.uGlow.value
      .set(
        L[5][0] * 0.7 + L[0][0] * 0.25 + L[1][0] * 0.2,
        L[5][1] * 0.7 + L[0][1] * 0.25 + L[1][1] * 0.2,
        L[5][2] * 0.7 + L[0][2] * 0.25 + L[1][2] * 0.2
      )
      .multiplyScalar(night * Math.max(I.layers[5], I.layers[0]) * 0.35 * roomOn);
  });

  // Render the mirror view right before the water is drawn, i.e. after every
  // useFrame has moved the camera, so the reflection never lags a frame.
  useEffect(() => {
    if (!water.current) return;
    const w = water.current;
    // drawn last, on top of the finished scene (when the renderer can)
    renderFlags.afterWater.unshift(w);
    w.onBeforeRender = (renderer, _scene, camera) => {
      if (renderFlags.prepass) return; // depth pre-pass: no reflection needed
      const gl = renderer;
      const u = waterMat.uniforms;
      u.uProj.value.copy(camera.projectionMatrix);
      u.uProjInv.value.copy(camera.projectionMatrixInverse);
      u.uViewInv.value.copy(camera.matrixWorld);
      if (!reflect) return;

      // mirror the camera in the water plane (as three's Reflector does)
      const { normal, point, view, target, look, rot, plane, clip, q } = tmp;
      const cam = reflect.cam;
      view.subVectors(point, camera.position);
      if (view.dot(normal) > 0) return; // camera under water
      view.reflect(normal).negate().add(point);
      rot.extractRotation(camera.matrixWorld);
      look.set(0, 0, -1).applyMatrix4(rot).add(camera.position);
      target.subVectors(point, look).reflect(normal).negate().add(point);
      cam.position.copy(view);
      cam.up.set(0, 1, 0).applyMatrix4(rot).reflect(normal);
      cam.lookAt(target);
      cam.near = camera.near;
      cam.far = camera.far;
      cam.updateMatrixWorld();
      cam.projectionMatrix.copy(camera.projectionMatrix);

      reflect.texMat.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
      reflect.texMat.multiply(cam.projectionMatrix).multiply(cam.matrixWorldInverse);

      // oblique near plane: nothing below the water ends up in the reflection
      plane.setFromNormalAndCoplanarPoint(normal, point).applyMatrix4(cam.matrixWorldInverse);
      clip.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
      const pm = cam.projectionMatrix.elements;
      q.set((Math.sign(clip.x) + pm[8]) / pm[0], (Math.sign(clip.y) + pm[9]) / pm[5], -1, (1 + pm[10]) / pm[14]);
      clip.multiplyScalar(2 / clip.dot(q));
      pm[2] = clip.x;
      pm[6] = clip.y;
      pm[10] = clip.z + 1 - 0.003;
      pm[14] = clip.w;
      cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();

      const prevTarget = gl.getRenderTarget();
      const prevClear = gl.getClearAlpha();
      gl.setRenderTarget(reflect.rt);
      gl.setClearAlpha(0);
      gl.clear();
      gl.render(scene, cam);
      gl.setRenderTarget(prevTarget);
      gl.setClearAlpha(prevClear);
    };
    return () => {
      const i = renderFlags.afterWater.indexOf(w);
      if (i >= 0) renderFlags.afterWater.splice(i, 1);
      w.onBeforeRender = () => {};
    };
  }, [reflect, scene, tmp, waterMat]);

  return (
    <>
      <mesh ref={sky} material={skyMat} frustumCulled={false} renderOrder={-10} onUpdate={(m) => m.layers.enable(REFLECT_LAYER)}>
        <sphereGeometry args={[150, 48, 24]} />
      </mesh>
      <mesh
        ref={water}
        material={waterMat}
        rotation={[-Math.PI / 2, 0, 0]}
        position={[0, WATER_Y, 0]}
        onClick={(e) => {
          // ignore the end of a drag (orbiting)
          if (e.delta > 6) return;
          e.stopPropagation();
          addRipple(e.point.x, e.point.z, 1);
        }}
      >
        <planeGeometry args={[400, 400, 1, 1]} />
      </mesh>
    </>
  );
}

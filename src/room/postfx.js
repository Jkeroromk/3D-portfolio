import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DepthFormat,
  DepthTexture,
  HalfFloatType,
  LinearFilter,
  Mesh,
  NearestFilter,
  NoBlending,
  OrthographicCamera,
  ShaderMaterial,
  UnsignedByteType,
  UnsignedIntType,
  Vector2,
  WebGLRenderTarget,
} from "three";

/*
 * Post-processing for the room: the scene is drawn into an off-screen,
 * multisampled HDR target instead of straight to the canvas, which gives
 *
 *  - the water a copy of everything under it (colour + depth), so it can
 *    show the real terrace walls, steps, floats and ducks bent by the surface
 *    (see RoomWorld), and
 *  - bloom: bright things (LED strips, the lantern, Nanoleaf, screens, the
 *    sun's glint on the water) bleed a soft glow, like the Glare node in the
 *    Blender renders. Dual-filter blur over a mip chain, cheap at any size.
 *
 * The final pass writes to the canvas with a little dither so the dark night
 * gradients don't band when the HDR image is squeezed into 8 bits.
 *
 * Built-in three materials (the ducks, koi, plants) are only tone-mapped by
 * three when drawn to the canvas; `matchToneMapping` gives them the same ACES
 * curve when they are drawn into the target, so they look exactly as before.
 */

const FS_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = position.xy * 0.5 + 0.5;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

// bright pass + first 2x reduction (4 bilinear taps = a 4x4 box), with
// Karis weighting so single hot pixels don't flicker
const PREFILTER = /* glsl */ `
  uniform sampler2D uSrc;
  uniform vec2 uTexel;
  uniform float uThreshold;
  uniform float uKnee;
  varying vec2 vUv;
  vec3 pick(vec2 uv) {
    vec3 c = min(texture2D(uSrc, uv).rgb, vec3(16.0));
    float l = max(c.r, max(c.g, c.b));
    float soft = clamp(l - uThreshold + uKnee, 0.0, 2.0 * uKnee);
    soft = soft * soft / (4.0 * uKnee + 1e-5);
    return c * (max(soft, l - uThreshold) / max(l, 1e-5));
  }
  float w(vec3 c) { return 1.0 / (1.0 + dot(c, vec3(0.2126, 0.7152, 0.0722))); }
  void main() {
    vec3 a = pick(vUv + uTexel * vec2(-1.0, -1.0));
    vec3 b = pick(vUv + uTexel * vec2(1.0, -1.0));
    vec3 c = pick(vUv + uTexel * vec2(-1.0, 1.0));
    vec3 d = pick(vUv + uTexel * vec2(1.0, 1.0));
    float wa = w(a), wb = w(b), wc = w(c), wd = w(d);
    gl_FragColor = vec4((a * wa + b * wb + c * wc + d * wd) / (wa + wb + wc + wd), 1.0);
  }
`;

// dual-filter (Kawase) down / up
const DOWN = /* glsl */ `
  uniform sampler2D uSrc;
  uniform vec2 uTexel; // of the source
  varying vec2 vUv;
  void main() {
    vec2 h = uTexel;
    vec3 s = texture2D(uSrc, vUv).rgb * 4.0;
    s += texture2D(uSrc, vUv - h).rgb;
    s += texture2D(uSrc, vUv + h).rgb;
    s += texture2D(uSrc, vUv + vec2(h.x, -h.y)).rgb;
    s += texture2D(uSrc, vUv - vec2(h.x, -h.y)).rgb;
    gl_FragColor = vec4(s / 8.0, 1.0);
  }
`;
const UP = /* glsl */ `
  uniform sampler2D uSrc;
  uniform vec2 uTexel; // of the source
  varying vec2 vUv;
  void main() {
    vec2 h = uTexel;
    vec3 s = texture2D(uSrc, vUv + vec2(-2.0 * h.x, 0.0)).rgb;
    s += texture2D(uSrc, vUv + vec2(2.0 * h.x, 0.0)).rgb;
    s += texture2D(uSrc, vUv + vec2(0.0, -2.0 * h.y)).rgb;
    s += texture2D(uSrc, vUv + vec2(0.0, 2.0 * h.y)).rgb;
    s += texture2D(uSrc, vUv + vec2(-h.x, h.y)).rgb * 2.0;
    s += texture2D(uSrc, vUv + vec2(h.x, h.y)).rgb * 2.0;
    s += texture2D(uSrc, vUv + vec2(-h.x, -h.y)).rgb * 2.0;
    s += texture2D(uSrc, vUv + vec2(h.x, -h.y)).rgb * 2.0;
    gl_FragColor = vec4(s / 12.0, 1.0);
  }
`;

const COMPOSITE = /* glsl */ `
  uniform sampler2D uScene;
  uniform sampler2D uBloom;
  uniform float uStrength;
  varying vec2 vUv;
  void main() {
    vec3 c = texture2D(uScene, vUv).rgb;
    if (uStrength > 0.0) c += texture2D(uBloom, vUv).rgb * uStrength;
    gl_FragColor = vec4(c, 1.0);
    #include <colorspace_fragment>
    // half an 8-bit step of noise: no banding in the dark gradients
    float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
    gl_FragColor.rgb += (n - 0.5) / 255.0;
  }
`;

// three's ACES Filmic (exposure 1), for built-in materials drawn off-screen
const ACES = /* glsl */ `
  vec3 fxRRT(vec3 v) {
    vec3 a = v * (v + 0.0245786) - 0.000090537;
    vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
    return a / b;
  }
  vec3 fxAces(vec3 color) {
    const mat3 inM = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
    const mat3 outM = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
    color = inM * (color / 0.6);
    color = fxRRT(color);
    return clamp(outM * color, 0.0, 1.0);
  }
`;

export function matchToneMapping(scene) {
  scene.traverse((o) => {
    const list = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of list) {
      if (m.userData.fxAces || !m.toneMapped || m.isShaderMaterial || m.isRawShaderMaterial) continue;
      m.userData.fxAces = true;
      const prevCompile = m.onBeforeCompile;
      const ownKey = Object.prototype.hasOwnProperty.call(m, "customProgramCacheKey") ? m.customProgramCacheKey : null;
      const prevText = prevCompile.toString();
      m.onBeforeCompile = function (sh, r) {
        prevCompile.call(this, sh, r);
        sh.fragmentShader = sh.fragmentShader
          .replace("void main() {", `${ACES}\nvoid main() {`)
          .replace(
            "#include <tonemapping_fragment>",
            "#include <tonemapping_fragment>\n#ifndef TONE_MAPPING\n  gl_FragColor.rgb = fxAces(gl_FragColor.rgb);\n#endif"
          );
      };
      m.customProgramCacheKey = function () {
        return (ownKey ? ownKey.call(this) : prevText) + "|fxaces";
      };
      m.needsUpdate = true;
    }
  });
}

function pass(fragmentShader, uniforms, blending = NoBlending) {
  return new ShaderMaterial({
    vertexShader: FS_VERT,
    fragmentShader,
    uniforms,
    depthTest: false,
    depthWrite: false,
    blending,
  });
}

export function createPostFx(gl, { levels }) {
  const ctx = gl.getContext();
  const hdr = !!(ctx.getExtension("EXT_color_buffer_float") || ctx.getExtension("EXT_color_buffer_half_float"));
  const type = hdr ? HalfFloatType : UnsignedByteType;

  const depthTexture = new DepthTexture(4, 4, UnsignedIntType);
  depthTexture.format = DepthFormat;
  depthTexture.minFilter = depthTexture.magFilter = NearestFilter;
  const rt = new WebGLRenderTarget(4, 4, {
    type,
    samples: 4,
    depthBuffer: true,
    depthTexture,
    minFilter: LinearFilter,
    magFilter: LinearFilter,
  });
  // the water samples this target's texture while drawing into it, which is
  // only safe when the drawing goes to separate multisample buffers
  gl.properties.get(rt).__useRenderToTexture = false;

  const mips = [];
  for (let i = 0; i < levels; i++) {
    mips.push(new WebGLRenderTarget(2, 2, { type, depthBuffer: false, minFilter: LinearFilter, magFilter: LinearFilter }));
  }

  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const quad = new Mesh(geo);
  quad.frustumCulled = false;
  const cam = new OrthographicCamera();

  const pre = pass(PREFILTER, { uSrc: { value: null }, uTexel: { value: new Vector2() }, uThreshold: { value: 1 }, uKnee: { value: 0.2 } });
  const down = pass(DOWN, { uSrc: { value: null }, uTexel: { value: new Vector2() } });
  const up = pass(UP, { uSrc: { value: null }, uTexel: { value: new Vector2() } }, AdditiveBlending);
  const comp = pass(COMPOSITE, { uScene: { value: rt.texture }, uBloom: { value: mips[0].texture }, uStrength: { value: 0 } });

  const size = new Vector2();
  let checked = false;

  function draw(mat, target) {
    quad.material = mat;
    gl.setRenderTarget(target);
    gl.render(quad, cam);
  }

  return {
    hdr,
    rt,
    ok: true,
    // start a frame: size the targets to the canvas and clear
    begin() {
      gl.getDrawingBufferSize(size);
      const w = Math.max(1, size.x | 0);
      const h = Math.max(1, size.y | 0);
      if (rt.width !== w || rt.height !== h) {
        rt.setSize(w, h);
        let mw = w, mh = h;
        for (const m of mips) {
          mw = Math.max(1, mw >> 1);
          mh = Math.max(1, mh >> 1);
          m.setSize(mw, mh);
        }
      }
      gl.setRenderTarget(rt);
      if (!checked) {
        checked = true;
        const status = ctx.checkFramebufferStatus(ctx.FRAMEBUFFER);
        if (status !== ctx.FRAMEBUFFER_COMPLETE) {
          this.ok = false;
          gl.setRenderTarget(null);
          return false;
        }
      }
      gl.clear(true, true, false);
      return true;
    },
    // bloom + final image to the canvas
    end(strength, threshold, knee) {
      const on = strength > 0.001;
      if (on) {
        pre.uniforms.uSrc.value = rt.texture;
        pre.uniforms.uTexel.value.set(1 / rt.width, 1 / rt.height);
        pre.uniforms.uThreshold.value = threshold;
        pre.uniforms.uKnee.value = knee;
        draw(pre, mips[0]);
        for (let i = 1; i < mips.length; i++) {
          down.uniforms.uSrc.value = mips[i - 1].texture;
          down.uniforms.uTexel.value.set(1 / mips[i - 1].width, 1 / mips[i - 1].height);
          draw(down, mips[i]);
        }
        // back up the chain, adding each level onto the next larger one
        for (let i = mips.length - 1; i > 0; i--) {
          up.uniforms.uSrc.value = mips[i].texture;
          up.uniforms.uTexel.value.set(0.5 / mips[i].width, 0.5 / mips[i].height);
          draw(up, mips[i - 1]);
        }
      }
      comp.uniforms.uStrength.value = on ? strength / mips.length : 0;
      draw(comp, null);
    },
    dispose() {
      rt.dispose();
      depthTexture.dispose();
      mips.forEach((m) => m.dispose());
      geo.dispose();
      [pre, down, up, comp].forEach((m) => m.dispose());
    },
  };
}

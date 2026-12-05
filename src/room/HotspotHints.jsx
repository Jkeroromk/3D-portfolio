import { useFrame } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import { CanvasTexture, Sprite, SpriteMaterial, Vector3 } from "three";
import { HOTSPOTS } from "./roomConfig.js";
import { live } from "./lighting.js";
import { renderFlags } from "./renderFlags.js";
import { getRoomState } from "./roomStore.js";

/*
 * Soft pulsing dots on everything you can click, so a visitor doesn't have to
 * find the hotspots by luck. Each dot sits on the side of the hotspot's box
 * that faces the camera, keeps a fixed size on screen, is hidden while you
 * hover that thing (the name shows instead), and all of them hide while a card
 * is open, during the tour, and before the intro has finished.
 */

let dotTexture = null;
function getDot() {
  if (dotTexture) return dotTexture;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d");
  // soft glow
  const glow = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  glow.addColorStop(0, "rgba(255,255,255,0.55)");
  glow.addColorStop(0.45, "rgba(255,255,255,0.18)");
  glow.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = glow;
  g.fillRect(0, 0, 64, 64);
  // ring
  g.strokeStyle = "rgba(255,255,255,0.95)";
  g.lineWidth = 3;
  g.beginPath();
  g.arc(32, 32, 13, 0, Math.PI * 2);
  g.stroke();
  // centre
  g.fillStyle = "#fff";
  g.beginPath();
  g.arc(32, 32, 5, 0, Math.PI * 2);
  g.fill();
  dotTexture = new CanvasTexture(c);
  return dotTexture;
}

const SIZE = 0.028; // share of the screen height
export default function HotspotHints({ hotspots, offset }) {
  const dots = useMemo(
    () =>
      hotspots
        .filter((h) => HOTSPOTS[h.key])
        .map((h, i) => {
          const s = new Sprite(
            new SpriteMaterial({ map: getDot(), transparent: true, depthWrite: false, sizeAttenuation: false, toneMapped: false })
          );
          s.scale.setScalar(SIZE);
          s.renderOrder = 10;
          s.raycast = () => {}; // never blocks a click on the thing itself
          s.visible = false;
          s.name = "HotspotHint";
          return { h, s, phase: i * 0.7, fade: 0 };
        }),
    [hotspots]
  );

  useEffect(() => {
    dots.forEach((d) => renderFlags.hideInPrepass.set(d.s, () => true));
    return () =>
      dots.forEach((d) => {
        renderFlags.hideInPrepass.delete(d.s);
        d.s.material.dispose();
      });
  }, [dots]);

  const tmp = useMemo(() => ({ cam: new Vector3(), dir: new Vector3() }), []);

  useFrame((state, delta) => {
    const st = getRoomState();
    const show = st.started && st.introPlayed && !st.focus && !st.pending && !st.tour;
    const t = state.clock.elapsedTime;
    const k = 1 - Math.exp(-Math.min(delta, 0.05) * 6);
    // camera in the room group's space
    tmp.cam.copy(state.camera.position).sub(offset);
    for (const d of dots) {
      const want = show && st.hover !== d.h.key ? 1 : 0;
      d.fade += (want - d.fade) * k;
      d.s.visible = d.fade > 0.01;
      if (!d.s.visible) continue;
      const { center, half } = d.h;
      // on the face of the box that looks at the camera: still right over the
      // object's centre on screen, but in front of it
      tmp.dir.copy(tmp.cam).sub(center).normalize();
      const reach = Math.abs(tmp.dir.x) * half.x + Math.abs(tmp.dir.y) * half.y + Math.abs(tmp.dir.z) * half.z;
      d.s.position.copy(center).addScaledVector(tmp.dir, reach + 0.01);
      const pulse = 0.5 + 0.5 * Math.sin(t * 2.2 + d.phase);
      d.s.material.opacity = d.fade * (0.45 + 0.4 * pulse);
      d.s.material.color.copy(live.accent).lerp(WHITE, 0.35);
      d.s.scale.setScalar(SIZE * (0.9 + 0.2 * pulse));
    }
  });

  return (
    <group>
      {dots.map((d, i) => (
        <primitive key={i} object={d.s} />
      ))}
    </group>
  );
}

const WHITE = { r: 1, g: 1, b: 1 };

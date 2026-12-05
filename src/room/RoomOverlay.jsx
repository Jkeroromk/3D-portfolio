import { useProgress } from "@react-three/drei";
import { useEffect, useRef, useState } from "react";
import { CREDITS, HOTSPOTS, TOUR } from "./roomConfig.js";
import { MOBILE } from "./device.js";
import { next as nextTrack, startOnEnter, toggle as toggleMusic, trackInfo, useBgm } from "./bgm.js";
import { getRoomState, setRoomState, useRoomState } from "./roomStore.js";
import { live, PRESETS, PRESET_ORDER } from "./lighting.js";

// Keep the page backdrop and UI accent in step with the room's lighting, so the
// whole page changes mood with the room, not just the 3D part.
function useAmbientCss() {
  useEffect(() => {
    let raf;
    let last = "";
    const root = document.documentElement;
    const tick = () => {
      const top = "#" + live.bgTop.getHexString();
      const bottom = "#" + live.bgBottom.getHexString();
      const accent = "#" + live.accent.getHexString();
      const key = top + bottom + accent;
      if (key !== last) {
        root.style.setProperty("--bg-top", top);
        root.style.setProperty("--bg-bottom", bottom);
        root.style.setProperty("--accent", accent);
        last = key;
      }
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, []);
}

function useSmoothProgress(target, done) {
  // Moves forward smoothly, and keeps creeping while a big file is still
  // downloading, so the bar never looks frozen. Never goes backwards.
  const [shown, setShown] = useState(0);
  const ref = useRef({ value: 0, target: 0, done: false });
  ref.current.target = target;
  ref.current.done = done;
  useEffect(() => {
    let raf;
    let last = performance.now();
    const tick = (now) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const r = ref.current;
      if (r.done) r.value += (100 - r.value) * Math.min(1, dt * 6);
      else {
        const goal = Math.max(r.target, r.value);
        if (r.value < goal) r.value += (goal - r.value) * Math.min(1, dt * 4);
        // slow creep towards the next milestone while waiting on a file
        const ceiling = Math.min(97, goal + (100 - goal) * 0.35);
        r.value += Math.max(0, ceiling - r.value) * dt * 0.08;
      }
      setShown(r.value);
      if (!(r.done && r.value > 99.9)) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);
  return shown;
}

function Landing() {
  const { ready, started, warming } = useRoomState();
  const { progress, loaded, total, active } = useProgress();
  const shown = useSmoothProgress(Math.min(95, progress), ready);
  const pct = ready ? 100 : Math.min(99, Math.floor(shown));
  let status = "Loading the room";
  if (warming) status = "Preparing the room";
  else if (total > 1) status = `Loading textures · ${loaded} / ${total}`;
  if (ready) status = "Ready";
  return (
    <div className={`room-landing ${started ? "room-landing--gone" : ""}`} aria-hidden={started}>
      <div className="room-landing__inner">
        <div className="room-landing__eyebrow">Jkeroro</div>
        <h1 className="room-landing__title">Welcome to my room</h1>
        <p className="room-landing__sub">Everything in here is something I use, build or love. Click around.</p>
        <div className={`room-landing__bar ${ready ? "" : "room-landing__bar--busy"}`}>
          <div className="room-landing__fill" style={{ width: `${Math.max(3, shown)}%` }} />
        </div>
        <div className="room-landing__status">
          <span>{status}</span>
          <span>{pct}%</span>
        </div>
        <button className="room-landing__enter" disabled={!ready} onClick={() => {
            setRoomState({ started: true });
            startOnEnter();
          }}
        >
          {ready ? "Enter" : "Loading…"}
        </button>
      </div>
    </div>
  );
}

function StreamDeck() {
  const { preset, loadingNight, deckPulse, cyclePreset } = useRoomState();
  const [pulse, setPulse] = useState(false);

  // Clicking the Stream Deck in the room makes this panel flash
  useEffect(() => {
    if (!deckPulse) return;
    setPulse(true);
    const id = setTimeout(() => setPulse(false), 900);
    return () => clearTimeout(id);
  }, [deckPulse]);

  // Clicking the Nanoleaf panel steps through the night moods
  useEffect(() => {
    if (!cyclePreset) return;
    const cur = getRoomState().preset;
    const moods = PRESET_ORDER.filter((k) => k !== "day");
    const next = moods[(moods.indexOf(cur) + 1) % moods.length];
    setRoomState({ preset: next });
  }, [cyclePreset]);

  return (
    <div className={`deck ${pulse ? "deck--pulse" : ""}`} aria-label="Lighting presets">
      <div className="deck__title">
        Lighting {loadingNight && <span className="deck__spinner" aria-label="Loading" />}
      </div>
      <div className="deck__grid">
        {PRESET_ORDER.map((key) => {
          const p = PRESETS[key];
          return (
            <button
              key={key}
              className={`deck__key ${preset === key ? "deck__key--on" : ""}`}
              style={{ "--key": p.accent }}
              onClick={() => setRoomState({ preset: key })}
              title={p.label}
            >
              <span className="deck__icon">{p.icon}</span>
              <span className="deck__label">{p.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// Follows the pointer: the hotspot name on hover, and on phones a
// "loading details" spinner while the full-res textures come in before the zoom.
function HoverLabel() {
  const { hover, focus, pending } = useRoomState();
  const ref = useRef();
  useEffect(() => {
    const move = (e) => {
      if (ref.current) ref.current.style.transform = `translate(${e.clientX + 16}px, ${e.clientY + 14}px)`;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerdown", move);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerdown", move);
    };
  }, []);
  const label = pending ? HOTSPOTS[pending]?.label : hover && !focus ? HOTSPOTS[hover]?.label : null;
  return (
    <div ref={ref} className={`room-hover ${label ? "room-hover--on" : ""} ${pending ? "room-hover--pending" : ""}`}>
      {pending && <span className="room-hover__spinner" />}
      {pending ? `Loading ${label}` : label}
    </div>
  );
}

/* ---------- guided tour ---------- */

const TOUR_DWELL = 7000; // ms on each stop after the camera arrives (+ the 1.3 s flight)

// focus a hotspot the same way a click does (phones load its detail first)
function goTo(key) {
  const cfg = HOTSPOTS[key];
  return MOBILE && cfg.groups ? { pending: key } : { focus: key };
}

export function startTour() {
  const st = getRoomState();
  if (!st.started || st.pending) return;
  setRoomState({ tour: { i: 0 }, tourHold: false, hover: null, ...goTo(TOUR[0]) });
}

function nextStop() {
  const { tour } = getRoomState();
  if (!tour) return;
  const i = tour.i + 1;
  if (i < TOUR.length) setRoomState({ tour: { i }, tourHold: false, ...goTo(TOUR[i]) });
  else endTour(true);
}

function endTour(finished) {
  setRoomState({ tour: null, tourHold: false, focus: null, pending: null });
  if (finished) setRoomState({ toast: { text: "Click the MacBook on the desk to enter my website", t: Date.now() } });
}

function TourController() {
  const { tour, focus, pending, tourHold } = useRoomState();
  // advance after the dwell time, once the camera is at the current stop
  useEffect(() => {
    if (!tour || tourHold || focus !== TOUR[tour.i]) return;
    const id = setTimeout(nextStop, TOUR_DWELL + 1300);
    return () => clearTimeout(id);
  }, [tour, focus, tourHold]);
  // Back, Escape or anything else that closes the card ends the tour
  useEffect(() => {
    if (tour && !focus && !pending) setRoomState({ tour: null, tourHold: false });
  }, [tour, focus, pending]);
  return null;
}

function Toast() {
  const { toast } = useRoomState();
  const [shown, setShown] = useState(null);
  useEffect(() => {
    if (!toast) return;
    setShown(toast);
    const id = setTimeout(() => setShown(null), 5200);
    return () => clearTimeout(id);
  }, [toast]);
  return <div className={`room-note ${shown ? "room-note--on" : ""}`}>{shown?.text}</div>;
}

function FocusCard() {
  const { focus, tour, tourHold: hold } = useRoomState();
  const cfg = focus ? HOTSPOTS[focus] : null;
  const [shown, setShown] = useState(null);
  // keep the last card's content while it fades out
  useEffect(() => {
    if (cfg && cfg.title) setShown(cfg);
  }, [focus]);
  const open = !!(cfg && cfg.title);
  // the new text renders right away (the camera measures the bar), the old
  // text stays while it fades out
  const content = open ? cfg : shown;
  const onTour = !!tour;
  return (
    <div
      className={`room-card ${open ? "room-card--open" : ""} ${onTour ? "room-card--tour" : ""}`}
      aria-hidden={!open}
      onPointerEnter={() => onTour && setRoomState({ tourHold: true })}
      onPointerLeave={() => onTour && setRoomState({ tourHold: false })}
    >
      {content && (
        <>
          <h2>{content.title}</h2>
          <p>{content.body}</p>
          <div className="room-card__actions">
            {content.link && (
              <a className="room-card__link" href={content.link.url} target="_blank" rel="noopener noreferrer">
                {content.link.text} ↗
              </a>
            )}
            {onTour ? (
              <>
                <span className="room-card__step">
                  {tour.i + 1} / {TOUR.length}
                </span>
                <button className="room-card__back" onClick={nextStop}>
                  {tour.i + 1 < TOUR.length ? "Next →" : "Finish"}
                </button>
                <button className="room-card__back room-card__back--quiet" onClick={() => endTour(false)}>
                  End tour
                </button>
              </>
            ) : (
              <button className="room-card__back" onClick={() => setRoomState({ focus: null })}>
                ← Back
              </button>
            )}
          </div>
          {onTour && !hold && (
            <div key={`${tour.i}-${focus}`} className="room-card__timer" style={{ animationDuration: `${TOUR_DWELL + 1300}ms` }} />
          )}
        </>
      )}
    </div>
  );
}

// previews show the music button even before any tracks are added
const IS_PREVIEW = /-projects\.vercel\.app$|^localhost$/.test(window.location.hostname);

function MusicButton() {
  const { playing, index, count } = useBgm();
  if (!count && !IS_PREVIEW) return null;
  const t = trackInfo(index);
  return (
    <div className={`bgm ${playing ? "bgm--on" : ""}`}>
      <button
        className="bgm__play"
        onClick={toggleMusic}
        disabled={!count}
        aria-label={playing ? "Pause music" : "Play music"}
        title={playing ? "Pause music" : "Play music"}
      >
        {playing ? (
          <span className="bgm__bars" aria-hidden>
            <i />
            <i />
            <i />
            <i />
          </span>
        ) : (
          <span aria-hidden>♪</span>
        )}
      </button>
      <div className="bgm__info">
        {t ? (
          <>
            <span className="bgm__title">{t.title}</span>
            {t.artist && <span className="bgm__artist">{t.artist}</span>}
          </>
        ) : (
          <span className="bgm__title">No tracks yet</span>
        )}
      </div>
      {count > 1 && (
        <button className="bgm__next" onClick={() => nextTrack()} aria-label="Next song" title="Next song">
          ⏭
        </button>
      )}
    </div>
  );
}

function Credits() {
  const { credits } = useRoomState();
  if (!credits) return null;
  return (
    <div className="room-credits" onClick={() => setRoomState({ credits: false })}>
      <div className="room-credits__panel" onClick={(e) => e.stopPropagation()}>
        <button className="room-credits__close" onClick={() => setRoomState({ credits: false })} aria-label="Close credits">
          ×
        </button>
        <div className="room-credits__eyebrow">The room</div>
        <h2>Credits</h2>
        <p className="room-credits__lead">
          My room, rebuilt and lit in Blender. A lot of what's in it came from these generous Sketchfab artists,
          used under <strong>CC BY 4.0</strong>, and from Poly Haven (CC0).
        </p>
        {CREDITS.map((section) => (
          <section key={section.group} className="room-credits__section">
            <h3>{section.group}</h3>
            <ul>
              {section.items.map((c) => {
                const body = (
                  <>
                    <span className="room-credits__what">{c.what}</span>
                    <span className="room-credits__by">by {c.author}</span>
                  </>
                );
                return (
                  <li key={c.what}>
                    {c.url ? (
                      <a className="room-credits__item" href={c.url} target="_blank" rel="noopener noreferrer">
                        {body}
                        <span className="room-credits__arrow">↗</span>
                      </a>
                    ) : (
                      <div className="room-credits__item">{body}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        <div className="room-credits__foot">Room, layout, lighting and bake: Jkeroro · Blender 5.2</div>
      </div>
    </div>
  );
}

export default function RoomOverlay() {
  useAmbientCss();
  const { started, focus } = useRoomState();
  return (
    <>
      <div className="room-vignette" />
      <Landing />
      <div className={`room-ui ${started ? "room-ui--on" : ""} ${focus ? "room-ui--focus" : ""}`}>
        <div className="room-hint">Drag to look around · click things to explore</div>
        <StreamDeck />
        <div className="room-corner">
          <button className="room-tour-link" onClick={startTour}>
            ▶ Take a tour
          </button>
          <button className="room-credits-link" onClick={() => setRoomState({ credits: true })}>
            Credits
          </button>
          <MusicButton />
        </div>
      </div>
      <HoverLabel />
      <FocusCard />
      <TourController />
      <Toast />
      <Credits />
    </>
  );
}

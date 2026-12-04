// Builds the plain-HTML version of the room that ships inside index.html:
// a picture and the list of things you can click in the 3D room.
// - Screen readers and search engines always read it (it is visually hidden).
// - Visitors without WebGL (or with a software-only GPU) see it instead of the
//   3D room; so do visitors with JavaScript turned off. ?static shows it too.
import { HOTSPOTS, TOUR } from "./src/room/roomConfig.js";

const esc = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export function staticRoomHtml() {
  // the tour's order first, then anything else with a card (no placeholder cards)
  const keys = [...TOUR, ...Object.keys(HOTSPOTS).filter((k) => !TOUR.includes(k))];
  const items = keys
    .map((k) => HOTSPOTS[k])
    .filter((h) => h && h.title && h.body && !/coming soon/i.test(h.body))
    .map(
      (h) => `
        <li class="static-room__item">
          <h2>${esc(h.title)}</h2>
          <p>${esc(h.body)}</p>${
            h.link ? `\n          <a href="${esc(h.link.url)}" rel="noopener">${esc(h.link.text)} ↗</a>` : ""
          }
        </li>`
    )
    .join("");
  return `<section id="static-room" class="static-room" aria-label="My room, as a list">
      <img class="static-room__img" src="/room-still.jpg" width="1600" height="1000"
        alt="Jkeroro's room, rendered in 3D on a stone terrace in a clear turquoise sea: a sofa with plush toys, a desk with a curved Samsung G9 monitor, a white PC build and Nanoleaf lights, with a palm tree and two sun loungers outside." />
      <div class="static-room__body">
        <p class="static-room__eyebrow">Jkeroro</p>
        <h1>Welcome to my room</h1>
        <p class="static-room__sub">Everything in here is something I use, build or love.</p>
        <p class="static-room__note">This page is a 3D room you can walk around in. Your browser can't show it, so here is a picture and what's in it. <a href="/?3d">Try the 3D room anyway</a></p>
        <ul class="static-room__list">${items}
        </ul>
      </div>
    </section>`;
}

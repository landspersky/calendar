// Messages are not in this file. They are encrypted in messages.enc.json
// (created by `node encrypt.mjs`) and decrypted here with the login and
// password the visitor types into the popup. Nothing is ever saved.
//
// Everything is wrapped in a function so none of it (the decrypted messages,
// the key, the decrypt helpers) can be reached from the browser console.
// This makes peeking harder, not impossible: someone with the password can
// still decrypt any day themselves from messages.enc.json.
(() => {
"use strict";

// ---------- settings ----------

const UNLOCK_HOUR = 7;               // a day's message opens at 7:00 …
const TIME_ZONE = "Europe/Prague";   // … Prague time, wherever the visitor is

// Development mode lets you add ?day=N to the address to pretend it's December N.
//   "auto" → on when the page runs on your computer (localhost / 127.0.0.1),
//            off everywhere else, e.g. on GitHub Pages. Leave it like this.
//   false  → always off, also locally.
//   true   → always on, also online. Never deploy with this: anyone could
//            open any day with ?day=N.
const DEV_MODE = "auto";

const IS_LOCAL = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
const devMode = DEV_MODE === "auto" ? IS_LOCAL : DEV_MODE === true;

// ---------- which day is "today" ----------

// Day N opens at 7:00 Prague time on December N and stays open until 7:00 the
// next day. Returns null outside December 1–24.
// `now` is the server's time (see loadMessagesFile), not the visitor's clock.
function currentDay(now) {
  if (devMode) {
    const override = new URLSearchParams(location.search).get("day");
    if (override) return Number(override);
  }
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: TIME_ZONE, month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23",
    }).formatToParts(now).map((p) => [p.type, Number(p.value)]),
  );
  if (parts.month !== 12) return null;
  const day = parts.hour >= UNLOCK_HOUR ? parts.day : parts.day - 1;
  return day >= 1 && day <= 24 ? day : null;
}

// Downloads messages.enc.json and takes the current time from the server's
// Date header (GitHub Pages sends one with every response), so changing the
// device clock does nothing. Falls back to the device clock only if the
// header is missing.
async function loadMessagesFile() {
  const response = await fetch("messages.enc.json", { cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const serverTime = Date.parse(response.headers.get("Date") ?? "");
  return {
    file: await response.json(),
    now: Number.isNaN(serverTime) ? new Date() : new Date(serverTime),
  };
}

// ---------- decryption (same parameters as encrypt.mjs) ----------

const fromBase64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function deriveKey(file, login, password) {
  return crypto.subtle
    .importKey("raw", new TextEncoder().encode(`${login.trim()}\n${password}`), "PBKDF2", false, ["deriveKey"])
    .then((baseKey) => crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: fromBase64(file.salt), iterations: file.iterations, hash: "SHA-256" },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["decrypt"],
    ));
}

// AES-GCM throws if the key is wrong, so a wrong login/password never "half works".
async function decryptEntry(key, entry) {
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(entry.iv) }, key, fromBase64(entry.data));
  return new TextDecoder().decode(plain);
}

let file = null;       // the encrypted messages file
let today = null;      // today's day number (1–24) or null
let messages = null;   // Map: day number → message. Only days 1 … today are ever
                       // decrypted; future days stay encrypted. Memory only.

async function decryptOpenDays(login, password) {
  const key = await deriveKey(file, login, password);
  await decryptEntry(key, file.check);                 // throws on a wrong login/password
  const opened = new Map();
  for (let day = 1; day <= (today ?? 0); day++) opened.set(day, await decryptEntry(key, file.days[day - 1]));
  return opened;
}

// Asks for login and password with the browser's plain popup until they unlock
// the messages, or the visitor cancels. Returns true when unlocked.
async function unlock() {
  if (messages) return true;
  if (!file) {
    alert("Could not load the messages. Please try again later.");
    return false;
  }
  for (;;) {
    const login = prompt("Login");
    if (login === null) return false;
    const password = prompt("Password");
    if (password === null) return false;
    try {
      messages = await decryptOpenDays(login, password);
      return true;
    } catch {
      alert("Wrong login or password.");
    }
  }
}

// ---------- calendar ----------

const calendar = document.getElementById("calendar");
const modal = document.getElementById("modal");
const scroll = document.getElementById("scroll");
const paper = document.getElementById("paper");
const paperInner = document.getElementById("paper-inner");
const scrollDay = document.getElementById("scroll-day");
const scrollMessage = document.getElementById("scroll-message");
const tiles = [];
let lastFocused = null;
let closeTimer = null;

// Four sparkles for day 24, each a four-pointed star.
const SPARKLE_SVG = `<svg viewBox="0 0 100 100" aria-hidden="true"><path d="M50 0C54 36 64 46 100 50C64 54 54 64 50 100C46 64 36 54 0 50C36 46 46 36 50 0Z"/></svg>`;
const SPARKLES = [1, 2, 3, 4].map((n) => `<i class="sparkle s${n}">${SPARKLE_SVG}</i>`).join("");

// All tiles start inactive; today's is marked once the server time is known.
for (let day = 1; day <= 24; day++) {
  const tile = document.createElement("button");
  tile.type = "button";
  tile.className = "tile";
  tile.innerHTML = `<span>${day}</span>`;
  if (day === 24) {
    // the goal: sparkles twinkle around the last tile (styled as .goal in styles.css)
    tile.classList.add("goal");
    tile.insertAdjacentHTML("beforeend", SPARKLES);
  }
  tile.setAttribute("aria-label", `December ${day}`);
  tile.setAttribute("aria-disabled", "true");
  calendar.appendChild(tile);
  tiles.push(tile);
}

function markToday(day) {
  const tile = tiles[day - 1];
  tile.classList.add("today");
  tile.removeAttribute("aria-disabled");
  tile.setAttribute("aria-label", `December ${day} — open today's message`);
  // If the login popup was cancelled on load, clicking today's tile asks again.
  tile.addEventListener("click", async () => {
    if (await unlock()) openMessage(day, tile);
  });
}

// Past days stay dimmed like the days still to come, but carry a small seal
// with a tick and can be opened again (their messages are already decrypted).
function markPast(day) {
  const tile = tiles[day - 1];
  tile.classList.add("past");
  tile.insertAdjacentHTML("beforeend", `<i class="seal" aria-hidden="true"></i>`);
  tile.removeAttribute("aria-disabled");
  tile.setAttribute("aria-label", `December ${day} — open this day's message again`);
  tile.addEventListener("click", async () => {
    if (await unlock()) openMessage(day, tile);
  });
}

(async () => {
  try {
    const loaded = await loadMessagesFile();
    file = loaded.file;
    today = currentDay(loaded.now);
  } catch {
    today = currentDay(new Date());   // still show today's tile; unlock() reports the error
  }
  if (today) {
    markToday(today);
    for (let day = 1; day < today; day++) markPast(day);
  }
  // Ask for the login once the calendar has been painted behind the popup.
  requestAnimationFrame(() => setTimeout(unlock, 50));
})();

// ---------- the papyrus scroll ----------

// A message is text with optional images written as ![description](url)
// (encrypt.mjs turns local files into data: URLs). Whitespace around an image
// is dropped; the image's own margins space it from the text.
const IMAGE = /\s*!\[([^\]]*)\]\(((?:data:image\/|https:)[^)\s]+)\)\s*/g;

function parseMessage(text) {
  const parts = [];
  let last = 0;
  for (const m of text.matchAll(IMAGE)) {
    if (m.index > last) parts.push({ text: text.slice(last, m.index) });
    parts.push({ alt: m[1], src: m[2] });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

// Each letter is its own span so the message can be "written" letter by letter
// once the scroll has unrolled. The text takes at most ~1.6 s to write; an image
// fades in once the text before it has been written.
// Returns the images, so the caller can wait for them before measuring.
function inkText(el, message) {
  el.textContent = "";
  const parts = parseMessage(message);
  el.setAttribute("aria-label", parts.map((p) => p.text ?? p.alt).join(" "));
  const letters = parts.reduce((n, p) => n + (p.text?.length ?? 0), 0);
  const step = Math.min(45, 1600 / Math.max(letters, 1));
  let delay = 0;
  const images = [];
  for (const part of parts) {
    if (part.src) {
      const img = document.createElement("img");
      img.className = "scroll-image";
      img.src = part.src;
      img.alt = "";
      img.setAttribute("aria-hidden", "true");
      img.style.setProperty("--d", `${Math.round(delay)}ms`);
      el.appendChild(img);
      images.push(img);
      delay += 300;
      continue;
    }
    for (const ch of part.text) {
      const span = document.createElement("span");
      span.textContent = ch;
      span.setAttribute("aria-hidden", "true");
      span.style.setProperty("--d", `${Math.round(delay)}ms`);
      el.appendChild(span);
      delay += step;
    }
  }
  return images;
}

// Ragged left/right papyrus edges: a clip-path with small random bites.
function raggedEdges(el, bite = 2.2, steps = 30) {
  const left = [], right = [];
  for (let i = 0; i <= steps; i++) {
    const y = (i * 100) / steps;
    left.push(`${(Math.random() * bite).toFixed(2)}% ${(100 - y).toFixed(2)}%`);
    right.push(`${(100 - Math.random() * bite).toFixed(2)}% ${y.toFixed(2)}%`);
  }
  el.style.clipPath = `polygon(${[...left, ...right].join(",")})`;
}
raggedEdges(paper);

// Reserve the fully unrolled height up front, so the top curl stays in place
// and only the bottom curl travels down while unrolling.
function reserveHeight() {
  const curl = parseFloat(getComputedStyle(scroll).getPropertyValue("--curl")) || 32;
  const tuck = 16; // .paper-wrap tucks 8px under each curl
  scroll.style.setProperty("--full", `${curl * 2 + paperInner.offsetHeight - tuck}px`);
}

async function openMessage(day, tile) {
  clearTimeout(closeTimer);
  lastFocused = tile;
  scrollDay.textContent = `December ${day}`;
  const images = inkText(scrollMessage, messages.get(day));
  // Images must have their size before the unrolled height is measured.
  await Promise.all(images.map((img) => img.decode().catch(() => {})));
  modal.hidden = false;            // visible but transparent, so it can be measured
  reserveHeight();
  void modal.offsetWidth;          // let the closed state render before animating
  modal.classList.add("open");
  modal.focus();
}

function closeMessage() {
  if (modal.hidden || !modal.classList.contains("open")) return;
  modal.classList.remove("open");  // the scroll rolls back up, then the overlay fades
  closeTimer = setTimeout(() => { modal.hidden = true; }, 1050);
  lastFocused?.focus();
}

// Re-measure when the window size changes or the handwriting font finishes loading.
const remeasure = () => { if (!modal.hidden) reserveHeight(); };
window.addEventListener("resize", remeasure);
document.fonts?.ready.then(remeasure);

modal.tabIndex = -1;
// Click outside the papyrus (or press Esc) to close; clicks on the sheet are
// ignored so a long message can be scrolled and read.
modal.addEventListener("click", (e) => {
  if (!paper.contains(e.target)) closeMessage();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeMessage();
});

})();

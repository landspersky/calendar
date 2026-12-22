// Messages are not in this file. They are encrypted in messages.enc.json
// (created by `node encrypt.mjs`) and decrypted here with the login and
// password the visitor types into the login card. Nothing is ever saved.
//
// Everything is wrapped in a function so none of it (the decrypted messages,
// the key, the decrypt helpers) can be reached from the browser console.
// This makes peeking harder, not impossible: someone with the password can
// still decrypt any day themselves from messages.enc.json.
(() => {
"use strict";

// ---------- settings ----------

const TIME_ZONE = "Europe/Prague";   // all times are Prague time, wherever the visitor is
const DEFAULT_OPENS = "07:00";       // a day opens at 7:00 on its date …
const OPENS = {                      // … unless it's listed here (day: "HH:MM", 24-hour)
  7: "00:00",
  16: "13:00",
};
const CALENDAR_ENDS = "07:00";       // day 24 stays today until this time on December 25

// Development mode lets you pretend it's another time, with the picker in the
// top-right corner or in the address:
//   ?day=8&hour=6  → December 8 at 6:00 Prague time (opening times apply, so
//                    that is still day 7)
//   ?day=8         → simply makes day 8 today
//   "auto" → on when the page runs on your computer (localhost / 127.0.0.1),
//            off everywhere else, e.g. on GitHub Pages. Leave it like this.
//   false  → always off, also locally.
//   true   → always on, also online. Never deploy with this: anyone could
//            open any day with ?day=N.
const DEV_MODE = "auto";

const IS_LOCAL = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
const devMode = DEV_MODE === "auto" ? IS_LOCAL : DEV_MODE === true;

// ---------- which day is "today" ----------

// The month, day, hour and minute of a moment on a Prague wall clock.
function pragueTime(date) {
  return Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: TIME_ZONE, month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23",
    }).formatToParts(date).map((x) => [x.type, Number(x.value)]),
  );
}

// The pretend time from ?day= and ?hour= in development mode, or null.
function devTime() {
  if (!devMode) return null;
  const params = new URLSearchParams(location.search);
  const day = Number(params.get("day"));
  if (!Number.isInteger(day) || day < 1 || day > 24) return null;
  const hourParam = params.get("hour");
  const hour = Number(hourParam);
  return { day, hour: hourParam !== null && Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : null };
}

// Day N opens at its opening time (Prague time) on December N and stays today
// until the next day opens; day 24 until CALENDAR_ENDS on December 25.
// Returns null before day 1 opens and after the calendar ends.
// `now` is the server's time (see loadMessagesFile), not the visitor's clock.
function currentDay(now) {
  let p = pragueTime(now);
  const pretend = devTime();
  if (pretend && pretend.hour === null) return pretend.day;     // ?day=N alone
  if (pretend) p = { month: 12, day: pretend.day, hour: pretend.hour, minute: 0 };
  // Compare Prague wall-clock times as numbers like 12_07_0000 (Dec 7, 00:00),
  // so no time-zone arithmetic is needed.
  const nowKey = ((p.month * 100 + p.day) * 100 + p.hour) * 100 + p.minute;
  const moment = (day, time) => {
    const [h, m] = time.split(":").map(Number);
    return ((12 * 100 + day) * 100 + h) * 100 + m;
  };
  if (nowKey >= moment(25, CALENDAR_ENDS)) return null;
  let today = null;
  for (let day = 1; day <= 24; day++) {
    if (nowKey >= moment(day, OPENS[day] ?? DEFAULT_OPENS)) today = day;
  }
  return today;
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
let key = null;        // the AES key, kept for decrypting attachments

async function decryptOpenDays(login, password) {
  const k = await deriveKey(file, login, password);
  await decryptEntry(k, file.check);                   // throws on a wrong login/password
  const opened = new Map();
  for (let day = 1; day <= (today ?? 0); day++) opened.set(day, await decryptEntry(k, file.days[day - 1]));
  key = k;
  return opened;
}

// ---------- attachments (voice notes, videos … see encrypt.mjs) ----------

// encrypt.mjs puts each file a message uses into attachments/<id>.bin
// (12-byte IV, then the AES-GCM ciphertext) and writes src="attachment:<id>:<type>"
// in the message. The name is random-looking and only appears inside the
// encrypted message, so nobody can tell which file belongs to which day.
const ATTACHMENT = /attachment:([0-9a-f]{32}):([\w.+-]+\/[\w.+-]+)/g;
const attachments = new Map();   // id → Promise of a blob: URL with the decrypted file

function parseAttachment(value) {
  const m = /^attachment:([0-9a-f]{32}):([\w.+-]+\/[\w.+-]+)$/.exec(value ?? "");
  return m && { id: m[1], type: m[2] };
}

function loadAttachment({ id, type }) {
  if (!attachments.has(id)) {
    const url = fetch(`attachments/${id}.bin`)
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.arrayBuffer();
      })
      .then((buffer) => crypto.subtle.decrypt(
        { name: "AES-GCM", iv: new Uint8Array(buffer, 0, 12) }, key, new Uint8Array(buffer, 12),
      ))
      .then((plain) => URL.createObjectURL(new Blob([plain], { type })));
    url.catch(() => attachments.delete(id));           // try again next time
    attachments.set(id, url);
  }
  return attachments.get(id);
}

// Right after login, today's attachments start downloading in the background,
// so a voice note is usually ready by the time the scroll is opened. Past days'
// attachments are only downloaded when their scroll is opened.
function prefetchAttachments(day) {
  for (const m of messages.get(day)?.matchAll(ATTACHMENT) ?? []) {
    loadAttachment({ id: m[1], type: m[2] }).catch(() => {});
  }
}

// ---------- login card ----------

const loginDialog = document.getElementById("login");
const loginForm = document.getElementById("login-form");
const loginError = document.getElementById("login-error");
const loginButton = loginForm.querySelector("button");
const { login: loginInput, password: passwordInput } = loginForm.elements;
let loginPending = null;   // the open login card's promise, so it's never shown twice

// The tallest the visible area has been — anything less means a phone
// keyboard is (still) covering part of the screen.
let fullHeight = window.visualViewport?.height ?? 0;
window.visualViewport?.addEventListener("resize", () => {
  fullHeight = Math.max(fullHeight, window.visualViewport.height);
});
window.addEventListener("orientationchange", () => { fullHeight = 0; });

// After login: take focus out of the fields so the phone closes its keyboard,
// and wait (at most 0.7 s) until it has, so the scroll opens on a clear screen.
function keyboardClosed() {
  document.activeElement?.blur();
  const vv = window.visualViewport;
  if (!vv || vv.height >= fullHeight - 60) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      vv.removeEventListener("resize", check);
      resolve();
    };
    const check = () => { if (vv.height >= fullHeight - 60) setTimeout(done, 50); };
    const timer = setTimeout(done, 700);
    vv.addEventListener("resize", check);
  });
}

// Shows the login card until the login and password unlock the messages
// (→ true) or the visitor closes it with Esc or a tap outside (→ false).
function askLogin() {
  loginError.textContent = "";
  loginButton.disabled = false;
  loginButton.textContent = "OK";
  loginDialog.showModal();
  (loginInput.value ? passwordInput : loginInput).focus();
  return new Promise((resolve) => {
    const finish = (ok) => {
      loginForm.removeEventListener("submit", submit);
      loginDialog.removeEventListener("close", cancel);
      loginDialog.removeEventListener("click", outside);
      if (loginDialog.open) loginDialog.close();
      resolve(ok);
    };
    const cancel = () => finish(false);
    // A tap on the dimmed backdrop targets the dialog itself, as does one on the
    // card's padding — so check that it really was outside the card.
    const outside = (e) => {
      if (e.target !== loginDialog) return;
      const r = loginDialog.getBoundingClientRect();
      const inCard = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
      if (!inCard) loginDialog.close();
    };
    const submit = async (e) => {
      e.preventDefault();
      if (loginButton.disabled) return;
      loginButton.disabled = true;
      loginButton.textContent = "Opening…";     // deriving the key takes a moment
      loginError.textContent = "";
      try {
        messages = await decryptOpenDays(loginInput.value, passwordInput.value);
        passwordInput.value = "";
        if (today) prefetchAttachments(today);
        finish(true);
      } catch {
        loginButton.disabled = false;
        loginButton.textContent = "OK";
        loginError.textContent = "Wrong login or password.";
        passwordInput.value = "";
        passwordInput.focus();
        loginDialog.classList.remove("shake");
        void loginDialog.offsetWidth;            // restart the shake
        loginDialog.classList.add("shake");
      }
    };
    loginForm.addEventListener("submit", submit);
    loginDialog.addEventListener("close", cancel);   // Esc closes the dialog too
    loginDialog.addEventListener("click", outside);
  });
}

// Asks for the login once; returns true when the messages are unlocked.
async function unlock() {
  if (messages) return true;
  if (!file) {
    alert("Could not load the messages. Please try again later.");
    return false;
  }
  loginPending ??= askLogin().finally(() => { loginPending = null; });
  const ok = await loginPending;
  if (ok) await keyboardClosed();
  return ok;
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

// Development only: a small day/hour picker in the top-right corner. Picking
// reloads the page with ?day= and ?hour= (see devTime).
function addDevPicker() {
  const pretend = devTime();
  const option = (value, label, selected) =>
    `<option value="${value}"${selected ? " selected" : ""}>${label}</option>`;
  const panel = document.createElement("div");
  panel.className = "dev-picker";
  panel.innerHTML = `
    <span>Dev</span>
    <select aria-label="Pretend day">
      ${option("", "Real time", !pretend)}
      ${Array.from({ length: 24 }, (_, i) => option(i + 1, `Dec ${i + 1}`, pretend?.day === i + 1)).join("")}
    </select>
    <select aria-label="Pretend hour"${pretend ? "" : " disabled"}>
      ${option("", "any hour", pretend?.hour === null)}
      ${Array.from({ length: 24 }, (_, h) => option(h, `${String(h).padStart(2, "0")}:00`, pretend?.hour === h)).join("")}
    </select>`;
  const [daySelect, hourSelect] = panel.querySelectorAll("select");
  const apply = () => {
    const params = new URLSearchParams(location.search);
    params.delete("day");
    params.delete("hour");
    if (daySelect.value) {
      params.set("day", daySelect.value);
      if (hourSelect.value !== "") params.set("hour", hourSelect.value);
    }
    const query = params.toString();
    location.href = location.pathname + (query ? `?${query}` : "");
  };
  daySelect.addEventListener("change", apply);
  hourSelect.addEventListener("change", apply);
  document.body.appendChild(panel);
}

if (devMode) addDevPicker();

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

// A message is text with a little Markdown-style formatting:
//   ![description](url)   an image (encrypt.mjs turns local files into data: URLs)
//   # Heading             a heading line;  ## Smaller heading  a subheading
//   **bold**  *italic*  ***both***
//   \*  \#  \\            a literal *, # or \
//   ```html               a block of HTML, e.g. <voice-note src="audio/x.mp3"></voice-note>
//   …                     (components such as voice-note are defined in components.js)
//   ```
// A * with a space after it (as in "2 * 3") stays a plain asterisk.
//
// parseMessage turns it into a list of parts:
//   { src, alt }                  an image
//   { html }                      an HTML block
//   { runs }                      text: runs are { text, b, i } with the same style
//   { runs, heading: 1 | 2 }      a heading line
// Images, HTML blocks and headings are lines of their own, so line breaks around
// them work like in plain text: the one ending the line before is just that
// line's end, the one right after them is dropped, and every extra one is a
// blank line (3 line breaks → 2 empty lines).
const BLOCK = /[ \t]*(?:!\[([^\]]*)\]\(((?:data:image\/|https:)[^)\s]+)\)|```html[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```)[ \t]*(?:\r?\n)?/g;
const HEADING = /(^|\n)(#{1,2})[ \t]+([^\n]*)/g;
const INLINE = /\\([\\*#])|\*\*\*(?=\S)([\s\S]+?)(?<=\S)\*\*\*|\*\*(?=\S)([\s\S]+?)(?<=\S)\*\*|\*(?=\S)([\s\S]+?)(?<=\S)\*/g;

function parseInline(text, b = false, i = false) {
  const runs = [];
  const add = (t, rb, ri) => {
    const prev = runs[runs.length - 1];
    if (prev && prev.b === rb && prev.i === ri) prev.text += t;
    else if (t) runs.push({ text: t, b: rb, i: ri });
  };
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    add(text.slice(last, m.index), b, i);
    if (m[1]) add(m[1], b, i);                                          // \* → *
    else if (m[2]) parseInline(m[2], true, true).forEach((r) => add(r.text, r.b, r.i));
    else if (m[3]) parseInline(m[3], true, i).forEach((r) => add(r.text, r.b, r.i));
    else parseInline(m[4], b, true).forEach((r) => add(r.text, r.b, r.i));
    last = m.index + m[0].length;
  }
  add(text.slice(last), b, i);
  return runs;
}

function parseText(text, parts) {
  let last = 0;
  HEADING.lastIndex = 0;
  for (let m; (m = HEADING.exec(text)); ) {
    const start = m.index + m[1].length;          // keep the line break before it
    if (start > last) parts.push({ runs: parseInline(text.slice(last, start)) });
    parts.push({ runs: parseInline(m[3]), heading: m[2].length });
    const end = m.index + m[0].length;
    last = text[end] === "\n" ? end + 1 : end;
    HEADING.lastIndex = end;          // the line break after it may start the next heading
  }
  if (last < text.length) parts.push({ runs: parseInline(text.slice(last)) });
}

function parseMessage(text) {
  const parts = [];
  let last = 0;
  for (const m of text.matchAll(BLOCK)) {
    if (m.index > last) parseText(text.slice(last, m.index), parts);
    parts.push(m[3] !== undefined ? { html: m[3] } : { alt: m[1], src: m[2] });
    last = m.index + m[0].length;
  }
  if (last < text.length) parseText(text.slice(last), parts);
  return parts;
}

const plainText = (part) => part.alt ?? part.runs?.map((r) => r.text).join("") ?? "";

// An HTML block, ready to insert. Attachments (src="attachment:…", written by
// encrypt.mjs) are fetched and decrypted in the background; until then the
// element has no src, and components such as voice-note show a loading state.
function htmlBlock(html) {
  const template = document.createElement("template");
  template.innerHTML = html;                // inert: nothing loads or runs yet
  for (const node of template.content.querySelectorAll("[src], [poster]")) {
    for (const attr of ["src", "poster"]) {
      const ref = parseAttachment(node.getAttribute(attr));
      if (!ref) continue;
      node.removeAttribute(attr);
      loadAttachment(ref).then(
        (url) => node.setAttribute(attr, url),
        () => node.setAttribute("data-error", ""),
      );
    }
  }
  const box = document.createElement("div");
  box.className = "scroll-html";
  box.append(template.content);
  return box;
}

// Each letter is its own span so the message can be "written" letter by letter
// once the scroll has unrolled. Bold and italic letters get the classes b / i,
// a heading's letters sit in a line of their own (class h1 / h2), all styled in
// styles.css. Letters are always inserted as plain text; only ```html blocks
// are inserted as HTML.
// The text takes at most ~1.6 s to write; an image or HTML block fades in once
// the text before it has been written.
// Returns the images, so the caller can wait for them before measuring.
function inkText(el, message) {
  el.textContent = "";
  const parts = parseMessage(message);
  el.setAttribute("aria-label", parts.map(plainText).join(" "));
  const letters = parts.reduce((n, p) => n + (p.runs ? plainText(p).length : 0), 0);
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
    if (part.html !== undefined) {
      const box = htmlBlock(part.html);
      box.style.setProperty("--d", `${Math.round(delay)}ms`);
      el.appendChild(box);
      delay += 300;
      continue;
    }
    let target = el;
    if (part.heading) {
      target = document.createElement("span");
      target.className = `h${part.heading}`;
      target.setAttribute("aria-hidden", "true");
      el.appendChild(target);
    }
    for (const run of part.runs) {
      const style = [run.b && "b", run.i && "i"].filter(Boolean).join(" ");
      for (const ch of run.text) {
        const span = document.createElement("span");
        span.textContent = ch;
        if (style) span.className = style;
        span.setAttribute("aria-hidden", "true");
        span.style.setProperty("--d", `${Math.round(delay)}ms`);
        target.appendChild(span);
        delay += step;
      }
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
  // Stop anything still playing: plain audio/video, and components such as
  // voice-note, which listen for this event.
  for (const media of scrollMessage.querySelectorAll("audio, video")) media.pause();
  document.dispatchEvent(new Event("scroll-closed"));
  closeTimer = setTimeout(() => { modal.hidden = true; }, 1050);
  lastFocused?.focus();
}

// Re-measure when the window size changes or the handwriting font finishes loading.
const remeasure = () => { if (!modal.hidden) reserveHeight(); };
window.addEventListener("resize", remeasure);
// … and when the message itself changes size, e.g. a video takes its real shape.
new ResizeObserver(remeasure).observe(scrollMessage);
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

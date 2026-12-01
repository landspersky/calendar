// Sample data: day i gets the first 50 * i characters of Lorem ipsum
// (day 24 = 1200 characters). Replace MESSAGES with your own 24 messages
// (index 0 is December 1st).
const LOREM = [
  "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor",
  "incididunt ut labore et dolore magna aliqua. Ut enim ad minim veniam, quis nostrud",
  "exercitation ullamco laboris nisi ut aliquip ex ea commodo consequat. Duis aute irure",
  "dolor in reprehenderit in voluptate velit esse cillum dolore eu fugiat nulla pariatur.",
  "Excepteur sint occaecat cupidatat non proident, sunt in culpa qui officia deserunt",
  "mollit anim id est laborum. Sed ut perspiciatis unde omnis iste natus error sit",
  "voluptatem accusantium doloremque laudantium, totam rem aperiam, eaque ipsa quae ab",
  "illo inventore veritatis et quasi architecto beatae vitae dicta sunt explicabo. Nemo",
  "enim ipsam voluptatem quia voluptas sit aspernatur aut odit aut fugit, sed quia",
  "consequuntur magni dolores eos qui ratione voluptatem sequi nesciunt. Neque porro",
  "quisquam est, qui dolorem ipsum quia dolor sit amet, consectetur, adipisci velit, sed",
  "quia non numquam eius modi tempora incidunt ut labore et dolore magnam aliquam quaerat",
  "voluptatem. Ut enim ad minima veniam, quis nostrum exercitationem ullam corporis",
  "suscipit laboriosam, nisi ut aliquid ex ea commodi consequatur? Quis autem vel eum",
  "iure reprehenderit qui in ea voluptate velit esse quam nihil molestiae consequatur,",
  "vel illum qui dolorem eum fugiat quo voluptas nulla pariatur? At vero eos et accusamus",
  "et iusto odio dignissimos ducimus qui blanditiis praesentium voluptatum deleniti atque",
  "corrupti quos dolores et quas molestias excepturi sint occaecati cupiditate non",
  "provident, similique sunt in culpa qui officia deserunt mollitia animi, id est laborum",
  "et dolorum fuga. Et harum quidem rerum facilis est et expedita distinctio.",
].join(" ");
const MESSAGES = Array.from({ length: 24 }, (_, i) => LOREM.slice(0, 50 * (i + 1)));

// The current day of December, or null outside December.
// For testing, open the page with ?day=8 to pretend it's December 8th.
function currentDay() {
  const override = new URLSearchParams(location.search).get("day");
  if (override) return Number(override);
  const now = new Date();
  return now.getMonth() === 11 ? now.getDate() : null;
}

const calendar = document.getElementById("calendar");
const modal = document.getElementById("modal");
const scroll = document.getElementById("scroll");
const paper = document.getElementById("paper");
const paperInner = document.getElementById("paper-inner");
const scrollDay = document.getElementById("scroll-day");
const scrollMessage = document.getElementById("scroll-message");
const today = currentDay();
let lastFocused = null;
let closeTimer = null;

for (let day = 1; day <= 24; day++) {
  const tile = document.createElement("button");
  tile.type = "button";
  tile.className = "tile";
  tile.innerHTML = `<span>${day}</span>`;

  if (day === today) {
    tile.classList.add("today");
    tile.setAttribute("aria-label", `December ${day} — open today's message`);
    tile.addEventListener("click", () => openMessage(day, tile));
  } else {
    tile.setAttribute("aria-label", `December ${day}`);
    tile.setAttribute("aria-disabled", "true");
  }

  calendar.appendChild(tile);
}

// Each letter is its own span so the message can be "written" letter by letter
// once the scroll has unrolled. The whole message takes at most ~1.6 s to write.
function inkText(el, text) {
  el.textContent = "";
  el.setAttribute("aria-label", text);
  const step = Math.min(45, 1600 / Math.max(text.length, 1));
  [...text].forEach((ch, i) => {
    const span = document.createElement("span");
    span.textContent = ch;
    span.setAttribute("aria-hidden", "true");
    span.style.setProperty("--d", `${Math.round(i * step)}ms`);
    el.appendChild(span);
  });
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

function openMessage(day, tile) {
  clearTimeout(closeTimer);
  lastFocused = tile;
  scrollDay.textContent = `December ${day}`;
  inkText(scrollMessage, MESSAGES[day - 1]);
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

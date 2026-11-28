// One message per day — index 0 is December 1st. Replace with your own.
const MESSAGES = [
  "The countdown begins. Welcome to December!",
  "Make yourself a hot chocolate today.",
  "Send someone a message just to say hi.",
  "Put on your favourite Christmas song.",
  "Take a slow walk and look at the lights.",
  "Happy St. Nicholas Day! Check your shoes.",
  "Write down one thing you're grateful for.",
  "Bake something — even if it's just toast.",
  "Watch a Christmas movie tonight.",
  "Tidy one small corner. Future you says thanks.",
  "Light a candle and enjoy the quiet.",
  "Halfway to Christmas Eve. Keep going!",
  "Wrap one present today.",
  "Call someone you haven't talked to in a while.",
  "Treat yourself to something sweet.",
  "Make a wish list — dream big.",
  "Leave a kind note for someone.",
  "Go outside and breathe the cold air.",
  "Decorate one more thing.",
  "Play a board game with someone.",
  "The longest night — stay cosy.",
  "Three days to go. Almost there!",
  "Prepare something nice for tomorrow.",
  "Merry Christmas Eve! ✨",
];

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
const modalDay = document.getElementById("modal-day");
const modalMessage = document.getElementById("modal-message");
const today = currentDay();
let lastFocused = null;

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

function openMessage(day, tile) {
  lastFocused = tile;
  modalDay.textContent = `December ${day}`;
  modalMessage.textContent = MESSAGES[day - 1];
  modal.hidden = false;
  requestAnimationFrame(() => modal.classList.add("open"));
  modal.focus();
}

function closeMessage() {
  if (modal.hidden) return;
  modal.classList.remove("open");
  setTimeout(() => { modal.hidden = true; }, 250);
  lastFocused?.focus();
}

modal.tabIndex = -1;
modal.addEventListener("click", closeMessage);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeMessage();
});

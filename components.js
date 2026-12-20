// Components for messages. Use them inside a ```html block in messages.json:
//
//   ```html
//   <voice-note src="audio/day17.m4a" label="Listen to me"></voice-note>
//   <video-note src="video/day20.mp4"></video-note>
//   ```
//
// This file is public (anyone can see which components exist and how they
// look); what's in them — the recording itself — is encrypted with the message.
// Add a new component with another customElements.define(...) below.
(() => {
"use strict";

// ---------- <voice-note src="…" label="…"> ----------
//
// A small player drawn on the papyrus: a red seal-like play button and a thin
// line that fills in red as the recording plays (click or drag it to jump,
// or use the arrow keys). The label (shown above the line) is optional.
// script.js sets src once the encrypted file is downloaded and decrypted;
// until then the line gently pulses.

const PLAY_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>`;
const PAUSE_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z"/></svg>`;

// The red, seal-like play button, shared by voice-note and video-note.
const SEAL_BUTTON = `
  button {
    flex: none;
    width: 52px;
    height: 52px;
    border: 0;
    border-radius: 50%;
    display: grid;
    place-items: center;
    cursor: pointer;
    color: #fbe9c4;
    background: radial-gradient(circle at 35% 30%, #c23a4f, #8c1c2e 55%, #5e0f1d);
    box-shadow: 0 2px 5px rgba(70, 20, 5, .45), inset 0 -2px 4px rgba(0, 0, 0, .25);
    transition: transform .15s ease, filter .15s ease;
  }
  button:hover:not(:disabled) { transform: scale(1.06); }
  button:active:not(:disabled) { transform: scale(.96); }
  button:focus-visible { outline: 2px solid #8c1c2e; outline-offset: 4px; }
  button:disabled { cursor: default; filter: grayscale(.6) opacity(.55); }
  svg { width: 24px; height: 24px; fill: currentColor; }
`;

const STYLE = `
  :host {
    display: flex;
    align-items: center;
    gap: 16px;
    max-width: 360px;
    margin: 6px auto;
    font-family: Caveat, "Segoe Script", "Bradley Hand", cursive;
    color: #3a1f06;
    text-align: left;
  }
  ${SEAL_BUTTON}
  .line:focus-visible { outline: 2px solid #8c1c2e; outline-offset: 4px; }
  .body { flex: 1; min-width: 0; }
  .label {
    margin: 0 0 2px;
    font-size: 22px;
    font-weight: 700;
    line-height: 1;
    color: #7a1526;
  }
  .label:empty, .error { display: none; }
  .line {                       /* a tall, invisible hit area around the thin line */
    padding: 10px 0;
    cursor: pointer;
    touch-action: none;
    border-radius: 3px;
  }
  .track {
    height: 4px;
    border-radius: 2px;
    background: rgba(90, 55, 15, .25);
    overflow: hidden;
  }
  .fill {
    height: 100%;
    width: 0;
    border-radius: 2px;
    background: #8c1c2e;
  }
  :host(:not([src])) .track { animation: pulse 1.2s ease-in-out infinite alternate; }
  :host([data-error]) .line { display: none; }
  :host([data-error]) .error { display: block; font-size: 20px; opacity: .75; }
  @keyframes pulse { from { opacity: .4; } to { opacity: 1; } }
  @media (prefers-reduced-motion: reduce) {
    :host(:not([src])) .track { animation: none; }
  }
`;

// The length from the decoded recording, for files that don't report it
// (e.g. recorded in a phone's browser).
async function decodedDuration(url) {
  const data = await (await fetch(url)).arrayBuffer();
  return (await new OfflineAudioContext(1, 1, 44100).decodeAudioData(data)).duration;
}

class VoiceNote extends HTMLElement {
  static observedAttributes = ["src", "label", "data-error"];

  constructor() {
    super();
    const root = this.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>${STYLE}</style>
      <button type="button" disabled aria-label="Play voice note">${PLAY_ICON}</button>
      <div class="body">
        <p class="label"></p>
        <div class="line" role="slider" tabindex="0" aria-label="Position" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><div class="track"><div class="fill"></div></div></div>
        <p class="error">The voice note couldn't be loaded.</p>
      </div>
      <audio preload="auto"></audio>`;
    this.button = root.querySelector("button");
    this.labelEl = root.querySelector(".label");
    this.line = root.querySelector(".line");
    this.fill = root.querySelector(".fill");
    this.audio = root.querySelector("audio");
    this.duration = 0;
    this.frame = 0;

    this.button.addEventListener("click", () => (this.audio.paused ? this.audio.play() : this.audio.pause()));
    this.audio.addEventListener("play", () => { this.setPlaying(true); this.tick(); });
    this.audio.addEventListener("pause", () => { this.setPlaying(false); cancelAnimationFrame(this.frame); });
    this.audio.addEventListener("ended", () => { this.audio.currentTime = 0; this.update(); });
    this.audio.addEventListener("loadedmetadata", () => {
      if (Number.isFinite(this.audio.duration)) this.duration = this.audio.duration;
      else decodedDuration(this.audio.src).then((d) => { this.duration = d; }, () => {});
    });

    // Click or drag on the line to jump; arrow keys move by 5 seconds.
    const seek = (e) => {
      if (!this.duration) return;
      const box = this.line.getBoundingClientRect();
      const x = Math.min(Math.max((e.clientX - box.left) / box.width, 0), 1);
      this.audio.currentTime = x * this.duration;
      this.update();
    };
    this.line.addEventListener("pointerdown", (e) => {
      this.line.setPointerCapture(e.pointerId);
      seek(e);
    });
    this.line.addEventListener("pointermove", (e) => {
      if (this.line.hasPointerCapture(e.pointerId)) seek(e);
    });
    this.line.addEventListener("keydown", (e) => {
      const step = { ArrowLeft: -5, ArrowRight: 5 }[e.key];
      if (!step || !this.duration) return;
      e.preventDefault();
      this.audio.currentTime = Math.min(Math.max(this.audio.currentTime + step, 0), this.duration);
      this.update();
    });

    // script.js sends this when the scroll is closed.
    this.onScrollClosed = () => this.audio.pause();
  }

  connectedCallback() {
    document.addEventListener("scroll-closed", this.onScrollClosed);
  }

  disconnectedCallback() {
    document.removeEventListener("scroll-closed", this.onScrollClosed);
    this.audio.pause();
  }

  attributeChangedCallback(name, _old, value) {
    if (name === "label") {
      this.labelEl.textContent = value ?? "";
      this.setPlaying(!this.audio.paused);
    } else if (name === "src" && value) {
      this.audio.src = value;
      this.button.disabled = false;
    }
  }

  setPlaying(playing) {
    this.button.innerHTML = playing ? PAUSE_ICON : PLAY_ICON;
    const label = this.getAttribute("label");
    this.button.setAttribute("aria-label", `${playing ? "Pause" : "Play"} voice note${label ? `: ${label}` : ""}`);
  }

  // Smooth filling while playing (timeupdate alone only fires ~4× a second).
  tick() {
    this.update();
    if (!this.audio.paused) this.frame = requestAnimationFrame(() => this.tick());
  }

  update() {
    const progress = this.duration ? Math.min(this.audio.currentTime / this.duration, 1) : 0;
    this.fill.style.width = `${progress * 100}%`;
    this.line.setAttribute("aria-valuenow", String(Math.round(progress * 100)));
  }
}

customElements.define("voice-note", VoiceNote);


// ---------- <video-note src="…" poster="…"> ----------
//
// A video laid on the papyrus like a picture, with the same red play button in
// the middle. Click it to play; click the video to pause (the button comes
// back); double-click for full screen. The thumbnail is the poster image if
// given, otherwise the video's first frame. Its shape follows the video;
// a tall phone video is kept to 60 % of the screen height.
// script.js sets src (and poster) once the encrypted files are decrypted;
// until then a dark placeholder gently pulses.

const VIDEO_STYLE = `
  :host {
    display: block;
    margin: 6px auto;
    font-family: Caveat, "Segoe Script", "Bradley Hand", cursive;
    color: #3a1f06;
  }
  ${SEAL_BUTTON}
  .frame {
    position: relative;
    width: 100%;
    aspect-ratio: 16 / 9;
    margin: 0 auto;
    border-radius: 6px;
    overflow: hidden;
    background: #2b1a10;
    box-shadow: 0 2px 8px rgba(70, 38, 5, .35);
  }
  video {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
  button {
    position: absolute;
    inset: 0;
    margin: auto;
    transition: transform .15s ease, filter .15s ease, opacity .2s ease;
  }
  :host([playing]) button { opacity: 0; pointer-events: none; }
  :host([playing]) video { cursor: pointer; }
  :host(:not([src])) .frame { animation: pulse 1.2s ease-in-out infinite alternate; }
  .error { display: none; margin: 4px 0 0; font-size: 20px; opacity: .75; text-align: center; }
  :host([data-error]) .error { display: block; }
  :host([data-error]) .frame { animation: none; }
  @keyframes pulse { from { opacity: .45; } to { opacity: .8; } }
  @media (prefers-reduced-motion: reduce) {
    :host(:not([src])) .frame { animation: none; }
  }
`;

class VideoNote extends HTMLElement {
  static observedAttributes = ["src", "poster"];

  constructor() {
    super();
    const root = this.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>${VIDEO_STYLE}</style>
      <div class="frame">
        <video playsinline preload="auto"></video>
        <button type="button" disabled aria-label="Play video">${PLAY_ICON}</button>
      </div>
      <p class="error">The video couldn't be loaded.</p>`;
    this.frame = root.querySelector(".frame");
    this.video = root.querySelector("video");
    this.button = root.querySelector("button");

    this.button.addEventListener("click", () => this.video.play());
    this.video.addEventListener("click", () => this.video.pause());
    this.video.addEventListener("dblclick", () => this.video.requestFullscreen?.());
    this.video.addEventListener("play", () => this.toggleAttribute("playing", true));
    this.video.addEventListener("pause", () => this.toggleAttribute("playing", false));
    this.video.addEventListener("ended", () => this.toggleAttribute("playing", false));
    this.video.addEventListener("loadedmetadata", () => {
      // Take the video's own shape; tall videos get narrower instead of taller.
      const { videoWidth: w, videoHeight: h } = this.video;
      if (w && h) {
        this.frame.style.aspectRatio = `${w} / ${h}`;
        this.frame.style.width = `min(100%, calc(60svh * ${w / h}))`;
      }
      // Without a poster, show a frame from the very start as the thumbnail.
      if (!this.video.poster && this.video.currentTime === 0) {
        this.video.currentTime = Math.min(0.1, (this.video.duration || 1) / 2);
      }
    });
    this.video.addEventListener("error", () => this.setAttribute("data-error", ""));

    // script.js sends this when the scroll is closed.
    this.onScrollClosed = () => this.video.pause();
  }

  connectedCallback() {
    document.addEventListener("scroll-closed", this.onScrollClosed);
  }

  disconnectedCallback() {
    document.removeEventListener("scroll-closed", this.onScrollClosed);
    this.video.pause();
  }

  attributeChangedCallback(name, _old, value) {
    if (!value) return;
    if (name === "poster") this.video.poster = value;
    if (name === "src") {
      this.video.src = value;
      this.button.disabled = false;
    }
  }
}

customElements.define("video-note", VideoNote);

})();

// Encrypts messages.json → messages.enc.json with the login and password from .env.
//
//   node encrypt.mjs
//
// messages.json and .env stay on your computer (both are git-ignored);
// only messages.enc.json is committed and published.
//
// Key:        PBKDF2-SHA256 (600,000 iterations) over "login\npassword" with a random salt
// Encryption: AES-256-GCM, each day separately with its own random IV —
//             a wrong login/password fails to decrypt
// The page (script.js) uses the same Web Crypto calls to decrypt.

import { readFile, writeFile } from "node:fs/promises";

const ITERATIONS = 600_000;

function fail(message) {
  console.error(`✗ ${message}`);
  process.exit(1);
}

try {
  process.loadEnvFile(".env");
} catch {
  fail("No .env file found. Copy .env.example to .env and fill in the login and password.");
}

const login = (process.env.CALENDAR_LOGIN ?? "").trim();
const password = process.env.CALENDAR_PASSWORD ?? "";
if (!login || !password) fail("CALENDAR_LOGIN and CALENDAR_PASSWORD must both be set in .env.");
if (password.length < 12) console.warn("! The password is short — anyone can download the encrypted file and guess offline. Use a long passphrase.");

let messages;
try {
  messages = JSON.parse(await readFile("messages.json", "utf8"));
} catch (e) {
  fail(`Could not read messages.json: ${e.message}`);
}
if (!Array.isArray(messages) || messages.length !== 24 || !messages.every((m) => typeof m === "string")) {
  fail("messages.json must be a JSON array of exactly 24 strings (index 0 = December 1).");
}

// Images: write ![description](images/photo.jpg) in a message. The file is read
// from your computer (images/ is git-ignored) and put into the message itself as
// a data: URL, so it is encrypted with that day's text and never published
// readable. A full https:// address is left as a plain link instead.
const IMAGE = /!\[([^\]]*)\]\(([^)\s]+)\)/g;
const MIME = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif" };
const BIG_IMAGE = 400 * 1024;

async function inlineImages(text, day) {
  let out = "";
  let last = 0;
  for (const match of text.matchAll(IMAGE)) {
    const [whole, alt, src] = match;
    let url = src;
    if (!/^(https:|data:)/i.test(src)) {
      const ext = src.slice(src.lastIndexOf(".")).toLowerCase();
      if (!MIME[ext]) fail(`December ${day}: ${src} is not a supported image (${Object.keys(MIME).join(", ")}).`);
      let bytes;
      try {
        bytes = await readFile(src);
      } catch {
        fail(`December ${day}: image ${src} not found.`);
      }
      if (bytes.length > BIG_IMAGE) {
        console.warn(`! December ${day}: ${src} is ${Math.round(bytes.length / 1024)} KB — consider resizing it, every visitor downloads all days.`);
      }
      url = `data:${MIME[ext]};base64,${bytes.toString("base64")}`;
    }
    out += text.slice(last, match.index) + `![${alt}](${url})`;
    last = match.index + whole.length;
  }
  return out + text.slice(last);
}
messages = await Promise.all(messages.map((m, i) => inlineImages(m, i + 1)));

const enc = new TextEncoder();
const salt = crypto.getRandomValues(new Uint8Array(16));

const baseKey = await crypto.subtle.importKey("raw", enc.encode(`${login}\n${password}`), "PBKDF2", false, ["deriveKey"]);
const key = await crypto.subtle.deriveKey(
  { name: "PBKDF2", salt, iterations: ITERATIONS, hash: "SHA-256" },
  baseKey,
  { name: "AES-GCM", length: 256 },
  false,
  ["encrypt"],
);

// Every entry gets its own random IV, so each day can be decrypted on its own
// and the page only ever decrypts the days that are already open.
const b64 = (bytes) => Buffer.from(bytes).toString("base64");
async function seal(text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(text));
  return { iv: b64(iv), data: b64(new Uint8Array(data)) };
}

const out = {
  version: 2,
  kdf: "PBKDF2-SHA256",
  iterations: ITERATIONS,
  salt: b64(salt),
  check: await seal("ok"),                       // verifies the login even before December 1
  days: await Promise.all(messages.map(seal)),   // index 0 = December 1
};
await writeFile("messages.enc.json", JSON.stringify(out, null, 2) + "\n");
console.log("✓ Wrote messages.enc.json (24 days encrypted separately). Commit and push it.");

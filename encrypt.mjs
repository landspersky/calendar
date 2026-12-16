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

import { readFile, writeFile, readdir, mkdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";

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
const b64 = (bytes) => Buffer.from(bytes).toString("base64");

function makeKey(salt, usage) {
  return crypto.subtle
    .importKey("raw", enc.encode(`${login}\n${password}`), "PBKDF2", false, ["deriveKey"])
    .then((baseKey) => crypto.subtle.deriveKey(
      { name: "PBKDF2", salt, iterations: ITERATIONS, hash: "SHA-256" },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      [usage],
    ));
}

// Keep the salt of the existing messages.enc.json when the login and password
// in .env still open it: the key then stays the same, so attachments that did
// not change keep their encrypted files and git doesn't store them again.
let salt = crypto.getRandomValues(new Uint8Array(16));
try {
  const old = JSON.parse(await readFile("messages.enc.json", "utf8"));
  if (old.iterations === ITERATIONS) {
    const oldSalt = Buffer.from(old.salt, "base64");
    const oldKey = await makeKey(oldSalt, "decrypt");
    await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: Buffer.from(old.check.iv, "base64") }, oldKey, Buffer.from(old.check.data, "base64"),
    );
    salt = new Uint8Array(oldSalt);
  }
} catch {
  // no previous file, or the login/password changed: start with a new salt
}
const key = await makeKey(salt, "encrypt");

// Attachments: inside a ```html block, any src="…" or poster="…" pointing to a
// file on your computer (e.g. <voice-note src="audio/day17.m4a">) is encrypted
// into attachments/<id>.bin and the path is replaced with
// "attachment:<id>:<type>". The page downloads and decrypts the file only after
// login. The id is a hash of the file and the login/password, so it says
// nothing about the content, and an unchanged file keeps the same name.
// Full addresses (https:, data: …) are left as they are.
const HTML_BLOCK = /```html[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```/g;
const FILE_ATTR = /\b(src|poster)=(["'])([^"']+)\2/g;
const TYPES = {
  ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".ogg": "audio/ogg", ".opus": "audio/ogg",
  ".wav": "audio/wav", ".flac": "audio/flac", ".weba": "audio/webm",
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime",
  ...MIME,
};
const BIG_ATTACHMENT = 25 * 1024 * 1024;
const MAX_ATTACHMENT = 95 * 1024 * 1024;   // GitHub refuses files over 100 MB
const ATTACHMENTS = "attachments";
const used = new Set();

async function encryptAttachment(path, day) {
  const ext = path.slice(path.lastIndexOf(".")).toLowerCase();
  const type = TYPES[ext];
  if (!type) fail(`December ${day}: ${path} has an unsupported type (${Object.keys(TYPES).join(", ")}).`);
  let bytes;
  try {
    bytes = await readFile(path);
  } catch {
    fail(`December ${day}: attachment ${path} not found.`);
  }
  if (bytes.length > MAX_ATTACHMENT) fail(`December ${day}: ${path} is over 95 MB — GitHub can't store it. Compress it.`);
  if (bytes.length > BIG_ATTACHMENT) {
    console.warn(`! December ${day}: ${path} is ${Math.round(bytes.length / 1048576)} MB — it has to download fully before it plays.`);
  }
  const hash = await crypto.subtle.digest("SHA-256", Buffer.concat([enc.encode(`${login}\n${password}\n`), salt, bytes]));
  const id = Buffer.from(hash).toString("hex").slice(0, 32);
  const out = `${ATTACHMENTS}/${id}.bin`;
  if (!used.has(id) && !existsSync(out)) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes);
    await mkdir(ATTACHMENTS, { recursive: true });
    await writeFile(out, Buffer.concat([iv, new Uint8Array(data)]));
  }
  used.add(id);
  return `attachment:${id}:${type}`;
}

async function encryptAttachments(text, day) {
  let out = "";
  let last = 0;
  for (const block of text.matchAll(HTML_BLOCK)) {
    let html = block[0];
    for (const [whole, attr, quote, value] of [...html.matchAll(FILE_ATTR)]) {
      if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(value)) continue;   // a full address, not a file
      html = html.replace(whole, `${attr}=${quote}${await encryptAttachment(value, day)}${quote}`);
    }
    out += text.slice(last, block.index) + html;
    last = block.index + block[0].length;
  }
  return out + text.slice(last);
}
for (let i = 0; i < messages.length; i++) messages[i] = await encryptAttachments(messages[i], i + 1);

// Remove encrypted files no message uses any more.
if (existsSync(ATTACHMENTS)) {
  for (const name of await readdir(ATTACHMENTS)) {
    if (name.endsWith(".bin") && !used.has(name.slice(0, -4))) await rm(`${ATTACHMENTS}/${name}`);
  }
}

// Every entry gets its own random IV, so each day can be decrypted on its own
// and the page only ever decrypts the days that are already open.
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
console.log(
  `✓ Wrote messages.enc.json (24 days encrypted separately)` +
  (used.size ? ` and ${used.size} attachment(s) in ${ATTACHMENTS}/` : "") +
  `. Commit and push ${used.size ? "both" : "it"}.`,
);

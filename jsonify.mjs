// Prints a text file as a JSON string, ready to paste into messages.json.
//
//   node to-json.mjs day08.txt
//
// Write the message in a plain text file the normal way, with real line breaks
// and any quotes; this turns it into one quoted line with \n, \" etc.
// Windows line breaks become \n, and line breaks at the very end are dropped.

import { readFile } from "node:fs/promises";

const path = process.argv[2];
if (!path) {
  console.error("Usage: node to-json.mjs <file>");
  process.exit(1);
}

let text;
try {
  text = await readFile(path, "utf8");
} catch (e) {
  console.error(`✗ Could not read ${path}: ${e.message}`);
  process.exit(1);
}

text = text.replace(/^﻿/, "")      // byte-order mark some Windows editors add
           .replace(/\r\n?/g, "\n")
           .replace(/\n+$/, "");

console.log(JSON.stringify(text));

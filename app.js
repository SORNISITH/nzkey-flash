import { CHIPS, Loader, MEGABYTE, detect, flash, keepsData, readFirmware } from "./loader.js?v=edcb5d9078";
import { checkSite, fillInfo } from "./site.js?v=edcb5d9078";

const $ = (id) => document.getElementById(id);
let loader = null;
let board = null;
let bytes = null;
let firmware = null;
let busy = false;
const NO_FILE = ["Name", "For", "Build", "Size", "SHA-256"].map((name) => [name, "-"]);
let fileRows = NO_FILE;

function say(message, kind = "") {
  $("message").textContent = message;
  $("message").className = `msg ${kind}`;
  $("status").hidden = !message;
}

function show() {
  const uf2 = firmware?.kind === "uf2";
  fillInfo("boardInfo", [["Type", board ? CHIPS[board.chip] : "-"], ["Firmware", !board ? "-" : board.empty ? "Empty" : board.name || "Unknown"], ["Build", board?.version || "-"]]);
  fillInfo("fileInfo", fileRows);
  $("pico").hidden = !uf2;
  $("flash").hidden = uf2;
  $("flash").textContent = board && firmware && !uf2 && keepsData(board, bytes) ? "Update firmware" : "Flash firmware";
  $("detect").className = board ? "" : "primary";
  $("detect").disabled = busy || !navigator.serial;
  $("file").disabled = busy;
  $("flash").disabled = busy || !board || !firmware;
  $("erase").disabled = busy || !board;
}

async function disconnect() {
  const old = loader;
  loader = board = null;
  await old?.close();
}

// Runs one job at a time and shows its errors. The board must be detected again after an error.
async function run(fn) {
  busy = true;
  show();
  try {
    await fn();
  } catch (err) {
    await disconnect();
    say(err.name === "NetworkError" || err.name === "InvalidStateError" ? "Cannot open the board. Close other programs or tabs that use it, then try again." : err.message, "bad");
  }
  $("progress").hidden = true;
  busy = false;
  show();
}

function progress(label) {
  return (part) => {
    $("progress").hidden = false;
    $("progress").value = part;
    say(part < 1 ? `${label}: ${Math.floor(part * 100)}%. Do not unplug the board.` : "Checking the board...");
  };
}

$("detect").addEventListener("click", async () => {
  let port;
  try {
    port = await navigator.serial.requestPort({ filters: [0x303a, 0x10c4, 0x1a86, 0x0403].map((usbVendorId) => ({ usbVendorId })) });
  } catch {
    say("No board chosen. If the list is empty, hold BOOT while you plug the board in.");
    return;
  }
  await run(async () => {
    await disconnect();
    say("Detecting the board...");
    loader = new Loader(port);
    board = await detect(loader);
    say(`${CHIPS[board.chip]} found. ${board.empty ? "It is empty." : board.nzpkey ? "It is an nzPkey key." : "It has other firmware on it."}`, "ok");
  });
});

$("file").addEventListener("change", async () => {
  const file = $("file").files[0];
  bytes = firmware = null;
  fileRows = NO_FILE;
  say("");
  show();
  if (!file) return;
  try {
    if (file.size > 16 * MEGABYTE) throw new Error("This file is too large to be firmware.");
    const data = new Uint8Array(await file.arrayBuffer());
    const found = readFirmware(data);
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), (b) => b.toString(16).padStart(2, "0")).join("");
    if ($("file").files[0] !== file) return; // another file was chosen in the meantime
    [bytes, firmware] = [data, found];
    fileRows = [["Name", file.name], ["For", found.board], ["Build", found.version || "-"], ["Size", `${Math.ceil(data.length / 1024)} KB`], ["SHA-256", hash.match(/.{8}/g).join(" ")]];
    $("drive").textContent = found.drive || "";
    $("uf2Name").textContent = file.name;
  } catch (err) {
    $("file").value = "";
    say(err.message, "bad");
  }
  show();
});

$("flash").addEventListener("click", () => {
  const update = keepsData(board, bytes);
  if (board.chip === firmware.chip && !update && !board.empty
    && !window.confirm("This board has other firmware or another layout on it. Flashing replaces the firmware, and data stored on the board may be lost. Continue?")) return;
  run(async () => {
    say("Preparing the board. This can take 30 seconds...");
    await flash(loader, board, bytes, firmware, progress("Writing"));
    await disconnect();
    say(`${update ? "Updated and checked. The passkeys on the key were not changed." : "Flashed and checked."} Unplug the board, then plug it in again without holding the button.`, "ok");
  });
});

$("erase").addEventListener("click", () => {
  if (!window.confirm(`Erase this ${CHIPS[board.chip]}? This deletes the firmware, ALL PASSKEYS, 2-step codes and settings on it. It cannot be undone. Make a backup first.`)) return;
  run(async () => {
    say("Erasing. This can take 2 minutes. Do not unplug the board.");
    await loader.erase(progress("Erasing"));
    await disconnect();
    say("The board is empty. To use it again, detect it and flash firmware.", "ok");
  });
});

navigator.serial?.addEventListener("disconnect", (e) => {
  if (busy || e.target !== loader?.port) return;
  disconnect().then(() => { say("The board was unplugged."); show(); });
});
window.addEventListener("beforeunload", (e) => { if (busy) e.preventDefault(); });
for (const type of ["dragover", "drop"]) {
  // A file dropped next to the field would replace the page.
  document.addEventListener(type, (e) => { if (e.target !== $("file")) e.preventDefault(); });
}
if (!await checkSite("NzKey Flash")) {
  $("app").hidden = $("source").hidden = $("sourceLink").hidden = true;
} else {
  if (!navigator.serial) say("This browser cannot flash ESP32 boards. Open this page in Chrome or Edge on a computer.", "bad");
  show();
}

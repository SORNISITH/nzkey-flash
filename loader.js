// ---- Firmware files ----
export const CHIPS = { 2: "ESP32-S2", 9: "ESP32-S3" };
const UF2_FAMILIES = { 0xe48bff56: ["Pico (RP2040)", "RPI-RP2"], 0xe48bff59: ["Pico 2 (RP2350)", "RP2350"] };
const TABLE = 0x8000; // where the partition table is, on the board and in the file
const TABLE_SIZE = 0xc00;
const APP_INFO = 0x20;
export const MEGABYTE = 0x100000;

const u32 = (bytes, at) => new DataView(bytes.buffer, bytes.byteOffset).getUint32(at, true);
const text = (bytes) => new TextDecoder().decode(bytes).replace(/\0.*$/s, "");

// Finds the program and the passkeys in a partition table.
function readTable(table) {
  let app = null;
  let data = null;
  for (let at = 0; table[at] === 0xaa && table[at + 1] === 0x50 && at < TABLE_SIZE; at += 32) {
    const part = { offset: u32(table, at + 4) };
    if (table[at + 2] === 0) app ??= part;
    if (table[at + 2] === 0x40) data = part;
  }
  return { app, data };
}

export function readFirmware(bytes) {
  if (bytes.length >= 512 && u32(bytes, 0) === 0x0a324655 && u32(bytes, 4) === 0x9e5d5157) {
    if (bytes.length % 512) throw new Error("This .uf2 file is not complete. Download it again.");
    for (let at = 0; at < bytes.length; at += 512) {
      const found = UF2_FAMILIES[u32(bytes, at + 28)];
      if (found) return { kind: "uf2", board: found[0], drive: found[1] };
    }
    throw new Error("This .uf2 file is not for a Pico or Pico 2.");
  }
  const chip = bytes.length > TABLE + TABLE_SIZE && bytes[0] === 0xe9 ? bytes[12] | (bytes[13] << 8) : 0;
  if (!CHIPS[chip]) throw new Error("This is not a complete firmware file for one of the four boards.");
  const { app, data } = readTable(bytes.subarray(TABLE));
  if (!app || !data) throw new Error("This is not nzPkey firmware.");
  if (bytes[app.offset] !== 0xe9 || bytes[app.offset + 12] !== bytes[12]) throw new Error("This firmware file is not complete. Download it again.");
  if (bytes.length > data.offset) throw new Error("This file would overwrite the passkeys on the board, so it cannot be used.");
  const info = app.offset + APP_INFO;
  return {
    kind: "esp", chip, board: CHIPS[chip], flashSize: MEGABYTE << (bytes[3] >> 4),
    version: u32(bytes, info) === 0xabcd5432 ? text(bytes.slice(info + 16, info + 48)) : "",
  };
}

// Only used to compare with the MD5 that the board calculates after writing. The browser has no MD5.
export function md5(bytes) {
  const shifts = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  const padded = new Uint8Array(((bytes.length + 72) >> 6) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setBigUint64(padded.length - 8, BigInt(bytes.length) * 8n, true);
  const table = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) | 0);
  const state = [0x67452301, 0xefcdab89 | 0, 0x98badcfe | 0, 0x10325476];
  for (let at = 0; at < padded.length; at += 64) {
    let [a, b, c, d] = state;
    for (let i = 0; i < 64; i++) {
      const round = i >> 4;
      const f = [(b & c) | (~b & d), (d & b) | (~d & c), b ^ c ^ d, c ^ (b | ~d)][round];
      const word = [i, 5 * i + 1, 3 * i + 5, 7 * i][round] & 15;
      const sum = (a + f + table[i] + view.getInt32(at + word * 4, true)) | 0;
      const by = shifts[round * 4 + (i & 3)];
      [a, d, c, b] = [d, c, b, (b + ((sum << by) | (sum >>> (32 - by)))) | 0];
    }
    [a, b, c, d].forEach((v, i) => { state[i] = (state[i] + v) | 0; });
  }
  const out = new DataView(new ArrayBuffer(16));
  state.forEach((v, i) => out.setInt32(i * 4, v, true));
  return Array.from(new Uint8Array(out.buffer), (b) => b.toString(16).padStart(2, "0")).join("");
}

// ---- The loader inside every ESP32 chip, over Web Serial (same commands as esptool --no-stub) ----
const BLOCK = 0x400;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const words = (...values) => new Uint8Array(new Uint32Array(values).buffer);

export class Loader {
  constructor(port) {
    this.port = port;
    this.packets = [];
    this.wake = () => {};
  }

  async open() {
    await this.port.open({ baudRate: 115200, bufferSize: 4096 });
    this.reader = this.port.readable.getReader();
    this.writer = this.port.writable.getWriter();
    this.reading = this.read();
  }

  async close() {
    await this.reader?.cancel().catch(() => {});
    await this.reading;
    this.reader?.releaseLock();
    this.writer?.releaseLock();
    await this.port.close().catch(() => {});
  }

  // Splits the incoming bytes into packets (SLIP: C0 starts and ends a packet).
  async read() {
    let packet = [];
    let escaped = false;
    try {
      while (true) {
        const { value, done } = await this.reader.read();
        if (done) break;
        for (const byte of value) {
          if (byte === 0xc0) {
            if (packet.length) this.packets.push(new Uint8Array(packet));
            packet = [];
          } else if (byte === 0xdb) {
            escaped = true;
            continue;
          } else packet.push(escaped ? (byte === 0xdc ? 0xc0 : 0xdb) : byte);
          escaped = false;
        }
        this.wake();
      }
    } catch { /* the board was unplugged */ }
    this.lost = true;
    this.wake();
  }

  async command(op, data = new Uint8Array(0), { check = 0, answer = 0, timeout = 3000 } = {}) {
    if (this.lost) throw new Error("The connection to the board was lost. Prepare the board again and retry.");
    const packet = [0, op, data.length & 0xff, data.length >> 8, ...words(check), ...data];
    this.packets = [];
    await this.writer.write(new Uint8Array([0xc0, ...packet.flatMap((b) => (b === 0xc0 ? [0xdb, 0xdc] : b === 0xdb ? [0xdb, 0xdd] : [b])), 0xc0]));
    const end = Date.now() + timeout;
    while (true) {
      const p = this.packets.shift();
      if (p) {
        if (p.length < 10 || p[0] !== 1 || p[1] !== op) continue;
        const body = p.slice(8);
        const status = body.length >= answer + 2 ? answer : 0;
        if (body[status] || status !== answer) throw new Error(`The board refused a command (${op}, error ${body[status + 1]}).`);
        return answer ? body.slice(0, answer) : u32(p, 4);
      }
      if (this.lost) throw new Error("The connection to the board was lost. Prepare the board again and retry.");
      if (Date.now() >= end) throw Object.assign(new Error("The board did not answer. Prepare the board again and retry."), { timeout: true });
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, end - Date.now());
        this.wake = () => { clearTimeout(timer); resolve(); };
      });
    }
  }

  async sync() {
    for (let i = 0; i < 5; i++) {
      try {
        await this.command(0x08, new Uint8Array([7, 7, 0x12, 0x20, ...Array(32).fill(0x55)]), { timeout: 150 });
        await pause(100); // the chip answers eight times
        return true;
      } catch (err) {
        if (!err.timeout) throw err;
      }
    }
    return false;
  }

  // Presses BOOT and RESET over the serial lines, for boards that can do that.
  async reset() {
    const set = (dataTerminalReady, requestToSend) => this.port.setSignals({ dataTerminalReady, requestToSend });
    if (this.port.getInfo().usbProductId === 0x1001) { // the USB port of the chip itself
      await set(false, false); await pause(100);
      await set(true, false); await pause(100);
      await set(true, true); await set(false, true); await pause(100);
      await set(false, false);
    } else {
      await set(false, true); await pause(100);
      await set(true, false); await pause(50);
      await set(false, false);
    }
    await pause(300);
  }

  // Returns the chip number, as used in the firmware file.
  async connect() {
    if (!await this.sync()) {
      await this.reset().catch(() => {});
      if (!await this.sync()) throw new Error("The board is not ready. Hold BOOT while you plug it in, then try again.");
    }
    let info;
    let chip;
    try {
      info = await this.command(0x14, undefined, { answer: 20 });
      chip = u32(info, 12);
    } catch (err) {
      if (err.timeout) throw err;
      info = await this.command(0x14, undefined, { answer: 12 }); // ESP32-S2 has a shorter answer
      chip = 2;
    }
    const encrypted = info[4].toString(2).replaceAll("0", "").length % 2 === 1;
    if ((u32(info, 0) & 0b101) || encrypted) throw new Error("This board is locked with Secure Boot or flash encryption. This page cannot update it safely.");
    if (chip === 2 && await this.command(0x0a, words(0x40001000)) !== 0x7c6) throw new Error("This board is not an ESP32-S3 or ESP32-S2.");
    if (chip === 9) {
      // Without this the chip restarts in the middle of a long write.
      const write = (address, value) => this.command(0x09, words(address, value, 0xffffffff, 0));
      await write(0x600080b0, 0x50d83aa1);
      await write(0x60008098, 0);
      await write(0x600080b0, 0);
      await write(0x600080b8, 0x8f1d312a);
      await write(0x600080b4, (await this.command(0x0a, words(0x600080b4)) | 0x80000000) >>> 0);
      await write(0x600080b8, 0);
    }
    return chip;
  }

  async setFlashSize(size) {
    await this.command(0x0b, words(0, size, 0x10000, 0x1000, 0x100, 0xffff));
  }

  async flashMd5(offset, size) {
    return new TextDecoder().decode(await this.command(0x13, words(offset, size, 0, 0), { answer: 32, timeout: 30000 })).toLowerCase();
  }

  async readFlash(offset, size) {
    const out = new Uint8Array(size);
    for (let at = 0; at < size; at += 64) out.set(await this.command(0x0e, words(offset + at, 64), { answer: 64 }), at);
    return out;
  }

  // The flash of every nzPkey board is 4 MB. Goes in steps, because one step can take 40 seconds.
  async erase(onProgress) {
    const empty = md5(new Uint8Array(MEGABYTE).fill(0xff));
    for (let i = 0; i < 4; i++) {
      await this.command(0x02, words(MEGABYTE, MEGABYTE / BLOCK, BLOCK, i * MEGABYTE, 0), { timeout: 90000 });
      if (await this.flashMd5(i * MEGABYTE, MEGABYTE) !== empty) throw new Error("The board is not fully erased. Prepare the board and try again.");
      onProgress((i + 1) / 4);
    }
  }

  async write(bytes, onProgress) {
    const blocks = Math.ceil(bytes.length / BLOCK);
    await this.command(0x02, words(bytes.length, blocks, BLOCK, 0, 0), { timeout: 90000 }); // erases first
    for (let i = 0; i < blocks; i++) {
      const block = new Uint8Array(BLOCK).fill(0xff);
      block.set(bytes.subarray(i * BLOCK, (i + 1) * BLOCK));
      const data = new Uint8Array(16 + BLOCK);
      data.set(words(BLOCK, i, 0, 0));
      data.set(block, 16);
      await this.command(0x03, data, { check: block.reduce((sum, b) => sum ^ b, 0xef), timeout: 10000 });
      onProgress((i + 1) / blocks);
    }
    if (await this.flashMd5(0, bytes.length) !== md5(bytes)) throw new Error("The check after writing failed. The board does not have a working firmware now. Prepare the board and flash it again.");
  }
}

// Says what is on the board, without changing anything.
export async function detect(loader) {
  await loader.open();
  const chip = await loader.connect();
  if (!CHIPS[chip]) throw new Error("This board is not an ESP32-S3 or ESP32-S2.");
  await loader.command(0x0d, new Uint8Array(8));
  await loader.setFlashSize(4 * MEGABYTE);
  const { app, data } = readTable(await loader.readFlash(TABLE, 256));
  const info = app && await loader.readFlash(app.offset, 128);
  const known = info && u32(info, APP_INFO) === 0xabcd5432;
  const layout = await loader.flashMd5(TABLE, TABLE_SIZE);
  return {
    chip, layout,
    empty: layout === md5(new Uint8Array(TABLE_SIZE).fill(0xff)),
    nzpkey: Boolean(data),
    name: known ? text(info.slice(APP_INFO + 48, APP_INFO + 80)) : "",
    version: known ? text(info.slice(APP_INFO + 16, APP_INFO + 48)) : "",
  };
}

// True when the new firmware leaves everything stored on the board in place.
export const keepsData = (board, bytes) => board.layout === md5(bytes.subarray(TABLE, TABLE + TABLE_SIZE));

export async function flash(loader, board, bytes, firmware, onProgress) {
  if (board.chip !== firmware.chip) throw new Error(`Wrong file: it is for ${firmware.board}, but this board is ${CHIPS[board.chip]}. Nothing was changed.`);
  await loader.setFlashSize(firmware.flashSize);
  await loader.write(bytes, onProgress);
}

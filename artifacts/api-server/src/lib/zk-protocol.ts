/**
 * Minimal ZKTeco standalone protocol (TCP/UDP port 4370).
 * Read-side only: packet codec, checksum, comm-key scramble, attendance/user record layouts.
 * Never used to encode write/clear/reboot/disable commands.
 */
export const ZK_PORT = 4370;
export const TCP_MAGIC = 0x5050827d;
export const USHRT_MAX = 65535;

export const CMD_CONNECT = 1000;
export const CMD_EXIT = 1001;
export const CMD_ACK_OK = 2000;
export const CMD_ACK_ERROR = 2001;
export const CMD_ACK_DATA = 2002;
export const CMD_ACK_UNAUTH = 2005;
export const CMD_PREPARE_DATA = 1500;
export const CMD_DATA = 1501;
export const CMD_FREE_DATA = 1502;
export const CMD_AUTH = 1102;
export const CMD_VERSION = 1100;
export const CMD_OPTIONS_RRQ = 11;
export const CMD_USERTEMP_RRQ = 9;
export const CMD_ATTLOG_RRQ = 13;
export const CMD_GET_FREE_SIZES = 50;
export const CMD_GET_TIME = 201;
/** t1207: name push only. CMD_USER_WRQ rewrites one existing user record (we always send a byte copy with only the name changed). */
export const CMD_USER_WRQ = 8;
export const CMD_REFRESHDATA = 1013;
/** t1250: name push only — the office LX19W accepts CMD_USER_WRQ only while the device is disabled (pyzk/zkteco-js do the same). */
export const CMD_ENABLEDEVICE = 1002;
export const CMD_DISABLEDEVICE = 1003;
export const CMD_DB_RRQ = 7;
export const CMD_PREPARE_BUFFER = 1503;
export const CMD_READ_BUFFER = 1504;
export const FCT_FINGERTMP = 2;

export type ZkHeader = { command: number; checksum: number; sessionId: number; replyId: number; data: Buffer };

export function checksum(buf: Buffer): number {
  let sum = 0;
  let i = 0;
  while (i + 1 < buf.length) {
    sum += buf.readUInt16LE(i);
    i += 2;
  }
  if (i < buf.length) sum += buf[i];
  sum = ((sum >>> 0) % (USHRT_MAX + 1));
  let chk = (~sum) & USHRT_MAX;
  if (chk < 0) chk += USHRT_MAX + 1;
  return chk & USHRT_MAX;
}

export function encodePayload(command: number, sessionId: number, replyId: number, data: Buffer = Buffer.alloc(0)): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt16LE(command, 0);
  head.writeUInt16LE(0, 2);
  head.writeUInt16LE(sessionId & USHRT_MAX, 4);
  head.writeUInt16LE(replyId & USHRT_MAX, 6);
  const raw = Buffer.concat([head, data]);
  const chk = checksum(raw);
  raw.writeUInt16LE(chk, 2);
  return raw;
}

export function decodePayload(buf: Buffer): ZkHeader {
  if (buf.length < 8) throw new Error("zk_short_payload");
  return {
    command: buf.readUInt16LE(0),
    checksum: buf.readUInt16LE(2),
    sessionId: buf.readUInt16LE(4),
    replyId: buf.readUInt16LE(6),
    data: buf.subarray(8),
  };
}

/**
 * ZK TCP framing: 0x5050, 0x7d82 as little-endian 16-bit words (wire bytes 50 50 82 7d),
 * then uint32LE payload length. (Writing TCP_MAGIC with writeUInt32LE reversed the bytes,
 * which real devices silently ignore.)
 */
export const TCP_MAGIC_BYTES = Buffer.from([0x50, 0x50, 0x82, 0x7d]);

export function wrapTcp(payload: Buffer): Buffer {
  const prefix = Buffer.alloc(8);
  TCP_MAGIC_BYTES.copy(prefix, 0);
  prefix.writeUInt32LE(payload.length, 4);
  return Buffer.concat([prefix, payload]);
}

/** Feed a TCP byte stream; yield complete payloads. */
export class TcpAssembler {
  private buf = Buffer.alloc(0);
  push(chunk: Buffer): Buffer[] {
    this.buf = Buffer.concat([this.buf, chunk]);
    const out: Buffer[] = [];
    while (this.buf.length >= 8) {
      if (!this.buf.subarray(0, 4).equals(TCP_MAGIC_BYTES)) {
        // resync: drop a byte
        this.buf = this.buf.subarray(1);
        continue;
      }
      const len = this.buf.readUInt32LE(4);
      if (len > 10_000_000) throw new Error("zk_frame_too_large");
      if (this.buf.length < 8 + len) break;
      out.push(this.buf.subarray(8, 8 + len));
      this.buf = this.buf.subarray(8 + len);
    }
    return out;
  }
}

/** pyzk-compatible comm-key scramble (CMD_AUTH payload). */
export function makeCommKey(key: number, sessionId: number): Buffer {
  let k = 0;
  const keyNum = key >>> 0;
  for (let i = 0; i < 32; i++) {
    k = keyNum & (1 << i) ? (k << 1) | 1 : k << 1;
  }
  k = (k + (sessionId & USHRT_MAX)) >>> 0;
  const raw = Buffer.alloc(4);
  raw.writeUInt32LE(k, 0);
  const xor = Buffer.from("ZKSO", "ascii");
  const out = Buffer.alloc(4);
  for (let i = 0; i < 4; i++) out[i] = raw[i] ^ xor[i];
  return out;
}

/** ZK packed datetime used in attendance records. */
export function encodeZkTime(d: Date): number {
  // Interpret the date's UTC fields as the device-local wall clock we want to store.
  return (
    ((d.getUTCFullYear() - 2000) * 12 * 31 +
      (d.getUTCMonth()) * 31 +
      (d.getUTCDate() - 1)) *
      24 * 60 * 60 +
    d.getUTCHours() * 60 * 60 +
    d.getUTCMinutes() * 60 +
    d.getUTCSeconds()
  );
}

export function decodeZkTime(t: number): Date {
  let v = t >>> 0;
  const second = v % 60; v = Math.floor(v / 60);
  const minute = v % 60; v = Math.floor(v / 60);
  const hour = v % 24; v = Math.floor(v / 24);
  const day = (v % 31) + 1; v = Math.floor(v / 31);
  const month = (v % 12) + 1; v = Math.floor(v / 12);
  const year = v + 2000;
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second));
}

const USER_REC = 72;
const ATT_REC = 40;
export const USER_REC_72 = USER_REC;
/** 72-byte user record (pyzk '<HB8s24sIx7sx24s'): uid@0 u16, privilege@2, password@3..10, name@11..34, card@35..38, @39, group@40..46, @47, user_id@48..71. */
export const USER_NAME_OFF = 11;
export const USER_NAME_LEN = 24;
export const USER_ID_OFF = 48;

export type ZkUser = { uid: number; userId: string; name: string; privilege: number };
export type ZkPunch = { userId: string; punchedAtDevice: Date; status: number; punch: number };

function cString(buf: Buffer): string {
  const z = buf.indexOf(0);
  const slice = z >= 0 ? buf.subarray(0, z) : buf;
  return slice.toString("utf8").replace(/\0/g, "").trim();
}

export function encodeUser(u: ZkUser): Buffer {
  const rec = Buffer.alloc(USER_REC);
  rec.writeUInt16LE(u.uid & 0xffff, 0);
  rec.writeUInt8(u.privilege & 0xff, 2);
  Buffer.from((u.name || "").slice(0, 23), "utf8").copy(rec, 11);
  Buffer.from((u.userId || String(u.uid)).slice(0, 24), "utf8").copy(rec, 48);
  return rec;
}

export function decodeUsers(buf: Buffer): ZkUser[] {
  const out: ZkUser[] = [];
  const recSize = buf.length % USER_REC === 0 && buf.length >= USER_REC ? USER_REC
    : buf.length % 28 === 0 ? 28 : USER_REC;
  for (let off = 0; off + recSize <= buf.length; off += recSize) {
    const rec = buf.subarray(off, off + recSize);
    const uid = rec.readUInt16LE(0);
    const privilege = rec.readUInt8(2);
    const name = recSize >= 35 ? cString(rec.subarray(11, 35)) : "";
    const userId = recSize >= 72 ? cString(rec.subarray(48, 72)) : recSize >= 28 ? String(uid) : String(uid);
    if (!uid && !userId) continue;
    out.push({ uid, userId: userId || String(uid), name, privilege });
  }
  return out;
}

export function encodePunch(p: ZkPunch): Buffer {
  const rec = Buffer.alloc(ATT_REC);
  Buffer.from((p.userId || "").slice(0, 24), "utf8").copy(rec, 0);
  rec.writeUInt32LE(encodeZkTime(p.punchedAtDevice), 24);
  rec.writeUInt8(p.status & 0xff, 28);
  rec.writeUInt8(p.punch & 0xff, 29);
  return rec;
}

export function decodePunches(buf: Buffer): ZkPunch[] {
  const out: ZkPunch[] = [];
  // 22-byte records: LX19W (fw 6.60) — uid u16 @0, user-id string @2 (9 bytes), status @11, verify @12, time u32 @13.
  const recSize = buf.length >= 22 && buf.length % 22 === 0 && buf.length % ATT_REC !== 0 && buf.length % 16 !== 0 ? 22
    : buf.length % ATT_REC === 0 && buf.length >= ATT_REC ? ATT_REC
    : buf.length % 16 === 0 ? 16 : ATT_REC;
  for (let off = 0; off + recSize <= buf.length; off += recSize) {
    const rec = buf.subarray(off, off + recSize);
    if (recSize >= 40) {
      const userId = cString(rec.subarray(0, 24));
      if (!userId) continue;
      out.push({
        userId,
        punchedAtDevice: decodeZkTime(rec.readUInt32LE(24)),
        status: rec.readUInt8(28),
        punch: rec.readUInt8(29),
      });
    } else if (recSize === 22) {
      const uid = rec.readUInt16LE(0);
      const userId = cString(rec.subarray(2, 11));
      if (!uid && !userId) continue;
      out.push({
        userId: userId || String(uid),
        punchedAtDevice: decodeZkTime(rec.readUInt32LE(13)),
        status: rec.readUInt8(11),
        punch: rec.readUInt8(12),
      });
    } else {
      const uid = rec.readUInt16LE(0);
      if (!uid) continue;
      out.push({
        userId: String(uid),
        punchedAtDevice: decodeZkTime(rec.readUInt32LE(4)),
        status: rec[8] ?? 0,
        punch: rec[9] ?? 0,
      });
    }
  }
  return out;
}

export function optionQuery(name: string): Buffer {
  return Buffer.from(`${name}\0`, "ascii");
}

export function parseOptionReply(data: Buffer, name: string): string | null {
  const text = data.toString("utf8").replace(/\0/g, "");
  const prefix = `${name}=`;
  const i = text.indexOf(prefix);
  if (i < 0) return text.trim() || null;
  return text.slice(i + prefix.length).split(/[\r\n]/)[0]?.trim() || null;
}


/** t1207: split raw user data (size prefix already stripped) into 72-byte records. Throws on any other layout. */
export function rawUserRecords72(buf: Buffer): Buffer[] {
  if (buf.length % USER_REC !== 0) throw new Error("unsupported_user_format");
  const out: Buffer[] = [];
  for (let o = 0; o + USER_REC <= buf.length; o += USER_REC) out.push(Buffer.from(buf.subarray(o, o + USER_REC)));
  return out;
}

export function userRecordUid(rec: Buffer): number { return rec.readUInt16LE(0); }
export function userRecordUserId(rec: Buffer): string { return cString(rec.subarray(USER_ID_OFF, USER_ID_OFF + 24)) || String(rec.readUInt16LE(0)); }
export function userRecordName(rec: Buffer): string { return cString(rec.subarray(USER_NAME_OFF, USER_NAME_OFF + USER_NAME_LEN)); }

/** Copy of a 72-byte record with ONLY bytes 11..34 replaced (name, NUL-padded). Every other byte is preserved. */
export function replaceUserName(rec: Buffer, nameBytes: Buffer): Buffer {
  if (rec.length !== USER_REC) throw new Error("unsupported_user_format");
  if (nameBytes.length > USER_NAME_LEN) throw new Error("name_too_long");
  const out = Buffer.from(rec);
  out.fill(0, USER_NAME_OFF, USER_NAME_OFF + USER_NAME_LEN);
  nameBytes.copy(out, USER_NAME_OFF);
  return out;
}

export type DeviceNameEncoding = "latin" | "utf8";

/**
 * Bytes for the device name field. "latin": printable ASCII only (what every name on the office LX19W uses today).
 * "utf8": experimental Persian; truncated on a character boundary to 24 bytes.
 */
export function encodeDeviceName(name: string, encoding: DeviceNameEncoding): Buffer {
  const n = String(name || "").replace(/\s+/g, " ").trim();
  if (!n) throw new Error("name_empty");
  if (encoding === "latin") {
    if (!/^[\x20-\x7e]+$/.test(n)) throw new Error("name_not_latin");
    return Buffer.from(n.slice(0, USER_NAME_LEN), "ascii");
  }
  let out = Buffer.alloc(0);
  for (const ch of n) {
    const b = Buffer.from(ch, "utf8");
    if (out.length + b.length > USER_NAME_LEN) break;
    out = Buffer.concat([out, b]);
  }
  return out;
}

const FA_LATIN: Record<string, string> = {
  "آ": "a", "ا": "a", "أ": "a", "إ": "e", "ب": "b", "پ": "p", "ت": "t", "ث": "s", "ج": "j", "چ": "ch", "ح": "h", "خ": "kh",
  "د": "d", "ذ": "z", "ر": "r", "ز": "z", "ژ": "zh", "س": "s", "ش": "sh", "ص": "s", "ض": "z", "ط": "t", "ظ": "z", "ع": "",
  "غ": "gh", "ف": "f", "ق": "gh", "ک": "k", "ك": "k", "گ": "g", "ل": "l", "م": "m", "ن": "n", "ه": "h", "ة": "e", "ء": "", "ئ": "y", "ؤ": "o",
};

/** Rough Persian → Latin (Finglish) suggestion for the device name; the admin can edit it before sending. */
export function transliterateFa(name: string): string {
  const words = String(name || "").replace(/\u200c/g, "").replace(/[يى]/g, "ی").split(/\s+/).filter(Boolean);
  const out = words.map((w) => {
    const chars = [...w];
    let r = "";
    chars.forEach((c, i) => {
      const prev = chars[i - 1];
      const next = chars[i + 1];
      if (c === "و") r += i === 0 ? "v" : (prev === "ا" || prev === "آ" || next === "ا" ? "v" : "o");
      else if (c === "ی") r += i === 0 ? "y" : (next === "ا" || next === "و" ? "y" : "i");
      else if (c === "ه" && i === chars.length - 1 && i > 0) r += "eh";
      else if (/[0-9A-Za-z]/.test(c)) r += c;
      else if (/[۰-۹]/.test(c)) r += String("۰۱۲۳۴۵۶۷۸۹".indexOf(c));
      else r += FA_LATIN[c] ?? "";
    });
    r = r.replace(/(.)\1{2,}/g, "$1$1");
    return r ? r[0]!.toUpperCase() + r.slice(1) : "";
  }).filter(Boolean);
  return out.join(" ").slice(0, USER_NAME_LEN).trim();
}

/** CMD_GET_FREE_SIZES reply (pyzk read_sizes): 20 int32; users @4, fingers @6, records @8. */
export function parseFreeSizes(data: Buffer): { users: number; fingers: number; records: number } | null {
  if (data.length < 80) return null;
  const f = (i: number) => data.readInt32LE(i * 4);
  return { users: f(4), fingers: f(6), records: f(8) };
}

/** Fingerprint template blob (CMD_DB_RRQ/FCT_FINGERTMP, pyzk layout): uint32 total size, then records size(u16) uid(u16) fid(i8) valid(i8) template. */
export function countTemplates(buf: Buffer): number {
  if (buf.length < 4) return 0;
  let data = buf.subarray(4);
  let n = 0;
  while (data.length >= 6) {
    const size = data.readUInt16LE(0);
    if (size < 6 || size > data.length) break;
    n++;
    data = data.subarray(size);
  }
  return n;
}

/** CMD_PREPARE_BUFFER payload (pyzk read_with_buffer): '<bhii' = 1, command, fct, ext. */
export function prepareBufferPayload(command: number, fct: number, ext = 0): Buffer {
  const b = Buffer.alloc(11);
  b.writeInt8(1, 0);
  b.writeInt16LE(command, 1);
  b.writeInt32LE(fct, 3);
  b.writeInt32LE(ext, 7);
  return b;
}

export function readBufferPayload(start: number, size: number): Buffer {
  const b = Buffer.alloc(8);
  b.writeInt32LE(start, 0);
  b.writeInt32LE(size, 4);
  return b;
}

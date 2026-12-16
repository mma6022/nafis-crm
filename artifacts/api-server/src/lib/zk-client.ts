/**
 * Read-only ZKTeco client (TCP 4370, optional UDP fallback).
 * Allowed commands: connect, auth, version/options, users, attendance, exit.
 * Never sends disable/enable, clear, set-user, reboot, or any write.
 */
import net from "node:net";
import dgram from "node:dgram";
import {
  CMD_FREE_DATA, CMD_PREPARE_BUFFER, CMD_READ_BUFFER, prepareBufferPayload, readBufferPayload,
  CMD_ACK_ERROR,
  CMD_ACK_OK, CMD_ACK_UNAUTH, CMD_ATTLOG_RRQ, CMD_AUTH, CMD_CONNECT, CMD_DATA,
  CMD_EXIT, CMD_OPTIONS_RRQ, CMD_PREPARE_DATA, CMD_USERTEMP_RRQ, CMD_VERSION,
  TcpAssembler, USHRT_MAX, ZK_PORT, decodePayload, decodePunches, decodeUsers,
  encodePayload, makeCommKey, optionQuery, parseOptionReply, wrapTcp,
  type ZkHeader, type ZkPunch, type ZkUser,
} from "./zk-protocol";

const USER_SIZES = [72, 28];
const ATT_SIZES = [40, 22, 16, 8];

/**
 * Real devices (e.g. LX19W) prefix buffered user/attlog data with a uint32LE byte count.
 * Strip it only when it exactly matches the remaining length and the rest divides into records,
 * so replies without the prefix are untouched.
 */
export function stripSizePrefix(buf: Buffer, recSizes: number[]): Buffer {
  if (buf.length < 4) return buf;
  const declared = buf.readUInt32LE(0);
  const rest = buf.subarray(4);
  if (declared === rest.length && (rest.length === 0 || recSizes.some((n) => rest.length % n === 0))) return rest;
  return buf;
}

/** Assemble a buffered read: CMD_PREPARE_DATA + CMD_DATA chunks (+ trailing CMD_ACK_OK), or a direct reply. */
const ACK_DRAIN_MS = 2000;

async function collectData(first: ZkHeader, next: () => Promise<ZkHeader>): Promise<{ data: Buffer; prepared: boolean }> {
  if (first.command === CMD_PREPARE_DATA) {
    const size = first.data.length >= 4 ? first.data.readUInt32LE(0) : 0;
    const chunks: Buffer[] = [];
    let got = 0;
    let endedOnAck = false;
    while (got < size) {
      const hdr = await next();
      if (hdr.command === CMD_ACK_OK) { endedOnAck = true; break; }
      if (hdr.command !== CMD_DATA) throw new ZkError("protocol", "unexpected_data");
      chunks.push(hdr.data);
      got += hdr.data.length;
    }
    const all = Buffer.concat(chunks);
    // If the loop ended on a trailing ACK_OK, it is already consumed.
    return { data: size ? all.subarray(0, size) : all, prepared: !endedOnAck };
  }
  if (first.command === CMD_DATA) return { data: first.data, prepared: false };
  if (first.command === CMD_ACK_OK) return { data: first.data, prepared: false };
  if (first.command === CMD_ACK_ERROR) throw new ZkError("protocol", "ack_error");
  throw new ZkError("protocol", "cmd_" + first.command);
}

export type ZkDeviceInfo = { firmware: string | null; serial: string | null; deviceName: string | null };
export type ZkReadResult = { info: ZkDeviceInfo; users: ZkUser[]; punches: ZkPunch[] };

export type ZkClientOptions = {
  host: string;
  port?: number;
  commKey?: number;
  timeoutMs?: number;
  /** Per-reply timeout for large reads (users / attendance logs). Default 30000: the LX19W
   *  starts sending the attendance log only ~11 s after the request. */
  dataTimeoutMs?: number;
  /** Upper bound for one whole read (connect ... exit). Default 120000. */
  overallTimeoutMs?: number;
  /** Force UDP (some firmware). Default tries TCP first. */
  udp?: boolean;
};

export class ZkError extends Error {
  constructor(public readonly code: string, message?: string) {
    super(message || code);
    this.name = "ZkError";
  }
}

const safeCode = (err: unknown): string => {
  const e = err as { code?: string; message?: string };
  if (e?.code === "ECONNREFUSED") return "refused";
  if (e?.code === "ETIMEDOUT" || e?.code === "ETIME") return "timeout";
  if (e?.code === "ENOTFOUND" || e?.code === "EAI_AGAIN") return "unresolved";
  if (e?.code === "EHOSTUNREACH" || e?.code === "ENETUNREACH") return "unreachable";
  if (err instanceof ZkError) return err.code;
  const m = String(e?.message || e || "error");
  if (/auth/i.test(m)) return "auth_failed";
  if (/timeout/i.test(m)) return "timeout";
  return "protocol";
};

export const zkErrorCode = safeCode;

function nextReply(replyId: number): number {
  const n = replyId + 1;
  return n >= USHRT_MAX ? n - USHRT_MAX : n;
}

class TcpSession {
  private sock: net.Socket;
  private asm = new TcpAssembler();
  private queue: Buffer[] = [];
  private waiters: Array<(b: Buffer) => void> = [];
  sessionId = 0;
  replyId = USHRT_MAX - 1;
  constructor(private timeoutMs: number, private dataTimeoutMs: number) {
    this.sock = new net.Socket();
    this.sock.setNoDelay(true);
  }
  connect(host: string, port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.sock.destroy(); reject(new ZkError("timeout")); }, this.timeoutMs);
      this.sock.once("error", (e) => { clearTimeout(t); reject(e); });
      this.sock.connect(port, host, () => { clearTimeout(t); this.sock.on("error", () => { /* drained in recv */ }); resolve(); });
      this.sock.on("close", () => { this.closedFlag = true; for (const f of [...this.closeWaiters]) f(); });
      this.sock.on("data", (chunk) => {
        try {
          for (const p of this.asm.push(chunk as Buffer)) {
            const w = this.waiters.shift();
            if (w) w(p);
            else this.queue.push(p);
          }
        } catch (e) { this.sock.destroy(); }
      });
    });
  }
  private recv(timeoutMs = this.timeoutMs, expectReply = true): Promise<Buffer> {
    if (this.queue.length) return Promise.resolve(this.queue.shift()!);
    // t1250: a connection the device dropped can never answer; fail at once instead of waiting for the timeout.
    // Opt-in (withZkTcpSession only) so the 3-minute sync (zkRead) keeps its exact behaviour.
    if (this.failOnClose && this.closedFlag) return Promise.reject(new ZkError("connection_closed"));
    return new Promise((resolve, reject) => {
      const done = () => { clearTimeout(t); this.closeWaiters.delete(onClose); const i = this.waiters.indexOf(w); if (i >= 0) this.waiters.splice(i, 1); };
      const t = setTimeout(() => {
        done();
        if (expectReply) this.timedOutFlag = true;
        reject(new ZkError("timeout"));
      }, Math.max(1, Math.min(timeoutMs, this.deadline - Date.now())));
      const onClose = () => { done(); reject(new ZkError("connection_closed")); };
      const w = (b: Buffer) => { clearTimeout(t); this.closeWaiters.delete(onClose); resolve(b); };
      this.waiters.push(w);
      if (this.failOnClose) this.closeWaiters.add(onClose);
    });
  }
  /** t1250: set once the TCP connection closed (by the device or the network). */
  closedFlag = false;
  failOnClose = false;
  private closeWaiters = new Set<() => void>();
  private slow = false;
  setSlow(slow: boolean) { this.slow = slow; }
  deadline = Number.POSITIVE_INFINITY;
  /** Put a payload back at the front of the queue (used to keep a non-ACK packet for the next request). */
  prepend(b: Buffer) { this.queue.unshift(b); }
  async request(command: number, data: Buffer = Buffer.alloc(0), opts?: { timeoutMs?: number }) {
    this.replyId = nextReply(this.replyId);
    const payload = encodePayload(command, this.sessionId, this.replyId, data);
    this.sock.write(wrapTcp(payload));
    // t1250: opts.timeoutMs = a short per-request bound (disable / name write / enable).
    const bound = Number(opts?.timeoutMs) > 0 ? Number(opts!.timeoutMs) : (this.slow ? this.dataTimeoutMs : this.timeoutMs);
    const raw = await this.recv(bound);
    const hdr = decodePayload(raw);
    if (command === CMD_CONNECT) this.sessionId = hdr.sessionId;
    return hdr;
  }
  async requestData(command: number, data: Buffer = Buffer.alloc(0)): Promise<Buffer> {
    this.replyId = nextReply(this.replyId);
    const payload = encodePayload(command, this.sessionId, this.replyId, data);
    this.sock.write(wrapTcp(payload));
    const first = decodePayload(await this.recv(this.dataTimeoutMs));
    const out = await collectData(first, async () => decodePayload(await this.recv(this.dataTimeoutMs)));
    if (out.prepared) await this.drainTrailingAck();
    return out.data;
  }
  /** t1227: set when a reply timed out; the session is then closed without CMD_EXIT (see withZkTcpSession). */
  timedOutFlag = false;
  /** t1250: also true once the connection closed (withZkTcpSession) — nothing more can be sent or answered on it. */
  timedOut() { return this.timedOutFlag || (this.failOnClose && this.closedFlag); }
  /** t1207: pyzk read_with_buffer — CMD_PREPARE_BUFFER, then CMD_READ_BUFFER chunks, then CMD_FREE_DATA. Read-only. */
  async requestBuffered(command: number, fct: number, ext = 0, opts?: { timeoutMs?: number }): Promise<Buffer> {
    const bound = Number(opts?.timeoutMs) > 0 ? Number(opts!.timeoutMs) : 0;
    if (!bound) return this.requestBufferedUnbounded(command, fct, ext);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => { this.timedOutFlag = true; reject(new ZkError("timeout")); }, bound);
    });
    const inner = this.requestBufferedUnbounded(command, fct, ext);
    inner.catch(() => undefined); // the loser may reject later, after the socket is closed
    try {
      return await Promise.race([inner, limit]);
    } finally { if (timer) clearTimeout(timer); }
  }
  private async requestBufferedUnbounded(command: number, fct: number, ext = 0): Promise<Buffer> {
    this.replyId = nextReply(this.replyId);
    this.sock.write(wrapTcp(encodePayload(CMD_PREPARE_BUFFER, this.sessionId, this.replyId, prepareBufferPayload(command, fct, ext))));
    const first = decodePayload(await this.recv(this.dataTimeoutMs));
    if (first.command === CMD_DATA) return first.data;
    if (first.command === CMD_PREPARE_DATA) {
      const out = await collectData(first, async () => decodePayload(await this.recv(this.dataTimeoutMs)));
      if (out.prepared) await this.drainTrailingAck();
      return out.data;
    }
    if (first.command !== CMD_ACK_OK || first.data.length < 5) throw new ZkError("protocol", "buffer_" + first.command);
    const size = first.data.readUInt32LE(1);
    const chunks: Buffer[] = [];
    const MAX_CHUNK = 0xffc0;
    for (let start = 0; start < size; start += MAX_CHUNK) {
      const len = Math.min(MAX_CHUNK, size - start);
      chunks.push(await this.requestData(CMD_READ_BUFFER, readBufferPayload(start, len)));
    }
    try { await this.request(CMD_FREE_DATA); } catch { /* best effort */ }
    return Buffer.concat(chunks);
  }
  /** Real devices send CMD_ACK_OK after the last CMD_DATA chunk; consume it so it is not
   *  mistaken for the next command's reply. Bounded wait; a non-ACK packet is kept. */
  private async drainTrailingAck() {
    try {
      const raw = await this.recv(ACK_DRAIN_MS, false); // an absent trailing ACK is normal, not a timeout
      if (decodePayload(raw).command !== CMD_ACK_OK) this.prepend(raw);
    } catch { /* no trailing ack (e.g. simulator) */ }
  }
  close() {
    try { this.sock.end(); } catch { /* ignore */ }
    this.sock.destroy();
  }
}

class UdpSession {
  private sock = dgram.createSocket("udp4");
  private queue: Buffer[] = [];
  private waiters: Array<(b: Buffer) => void> = [];
  sessionId = 0;
  replyId = USHRT_MAX - 1;
  constructor(private host: string, private port: number, private timeoutMs: number, private dataTimeoutMs: number) {
    this.sock.on("message", (msg) => {
      const w = this.waiters.shift();
      if (w) w(msg);
      else this.queue.push(msg);
    });
  }
  async bind(): Promise<void> {
    await new Promise<void>((resolve) => this.sock.bind(0, "0.0.0.0", () => resolve()));
  }
  private recv(timeoutMs = this.timeoutMs): Promise<Buffer> {
    if (this.queue.length) return Promise.resolve(this.queue.shift()!);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => {
        const i = this.waiters.indexOf(w);
        if (i >= 0) this.waiters.splice(i, 1);
        reject(new ZkError("timeout"));
      }, Math.max(1, Math.min(timeoutMs, this.deadline - Date.now())));
      const w = (b: Buffer) => { clearTimeout(t); resolve(b); };
      this.waiters.push(w);
    });
  }
  private slow = false;
  setSlow(slow: boolean) { this.slow = slow; }
  deadline = Number.POSITIVE_INFINITY;
  /** Put a payload back at the front of the queue (used to keep a non-ACK packet for the next request). */
  prepend(b: Buffer) { this.queue.unshift(b); }
  async request(command: number, data: Buffer = Buffer.alloc(0)) {
    this.replyId = nextReply(this.replyId);
    const payload = encodePayload(command, this.sessionId, this.replyId, data);
    await new Promise<void>((resolve, reject) => this.sock.send(payload, this.port, this.host, (e) => e ? reject(e) : resolve()));
    const raw = await this.recv(this.slow ? this.dataTimeoutMs : this.timeoutMs);
    const hdr = decodePayload(raw);
    if (command === CMD_CONNECT) this.sessionId = hdr.sessionId;
    return hdr;
  }
  async requestData(command: number, data: Buffer = Buffer.alloc(0)): Promise<Buffer> {
    this.replyId = nextReply(this.replyId);
    const payload = encodePayload(command, this.sessionId, this.replyId, data);
    await new Promise<void>((resolve, reject) => this.sock.send(payload, this.port, this.host, (e) => e ? reject(e) : resolve()));
    const first = decodePayload(await this.recv(this.dataTimeoutMs));
    const out = await collectData(first, async () => decodePayload(await this.recv(this.dataTimeoutMs)));
    if (out.prepared) {
      try {
        const raw = await this.recv(ACK_DRAIN_MS);
        if (decodePayload(raw).command !== CMD_ACK_OK) this.prepend(raw);
      } catch { /* no trailing ack */ }
    }
    return out.data;
  }
  close() { try { this.sock.close(); } catch { /* ignore */ } }
}

type Session = {
  request: (command: number, data?: Buffer) => Promise<ReturnType<typeof decodePayload>>;
  requestData: (command: number, data?: Buffer) => Promise<Buffer>;
  setSlow: (slow: boolean) => void;
  prepend: (b: Buffer) => void;
  close: () => void;
  sessionId: number;
};

async function handshake(session: Session, commKey: number): Promise<void> {
  const hello = await session.request(CMD_CONNECT);
  if (hello.command === CMD_ACK_UNAUTH || commKey) {
    const auth = await session.request(CMD_AUTH, makeCommKey(commKey, session.sessionId));
    if (auth.command !== CMD_ACK_OK) throw new ZkError("auth_failed");
  } else if (hello.command !== CMD_ACK_OK) {
    throw new ZkError("protocol", `connect_${hello.command}`);
  }
}

async function readWith(session: Session): Promise<ZkReadResult> {
  let firmware: string | null = null;
  let serial: string | null = null;
  let deviceName: string | null = null;
  try {
    const ver = await session.request(CMD_VERSION);
    if (ver.command === CMD_ACK_OK) firmware = ver.data.toString("utf8").replace(/\0/g, "").trim() || null;
  } catch { /* optional */ }
  try {
    const sn = await session.request(CMD_OPTIONS_RRQ, optionQuery("~SerialNumber"));
    if (sn.command === CMD_ACK_OK) serial = parseOptionReply(sn.data, "~SerialNumber");
  } catch { /* optional */ }
  try {
    const dn = await session.request(CMD_OPTIONS_RRQ, optionQuery("~DeviceName"));
    if (dn.command === CMD_ACK_OK) deviceName = parseOptionReply(dn.data, "~DeviceName");
  } catch { /* optional */ }
  let users: ZkUser[] = [];
  let punches: ZkPunch[] = [];
  // A failed/timed-out users or attendance-log read is an error, not a silent empty OK.
  try {
    users = decodeUsers(stripSizePrefix(await session.requestData(CMD_USERTEMP_RRQ), USER_SIZES));
  } catch (e) {
    try { await session.request(CMD_EXIT); } catch { /* ignore */ }
    throw new ZkError(safeCode(e) === "timeout" ? "timeout" : "users_read_failed", e instanceof Error ? e.message : undefined);
  }
  try {
    punches = decodePunches(stripSizePrefix(await session.requestData(CMD_ATTLOG_RRQ), ATT_SIZES));
  } catch (e) {
    try { await session.request(CMD_EXIT); } catch { /* ignore */ }
    throw new ZkError(safeCode(e) === "timeout" ? "timeout" : "attlog_read_failed", e instanceof Error ? e.message : undefined);
  }
  // Late packets from a slow transfer may delay the exit reply; tolerate it (exit failure is ignored anyway).
  session.setSlow(true);
  try { await session.request(CMD_EXIT); } catch { /* ignore */ }
  session.setSlow(false);
  return { info: { firmware, serial, deviceName }, users, punches };
}

export async function zkRead(opts: ZkClientOptions): Promise<ZkReadResult> {
  const host = String(opts.host || "").trim();
  const port = Number(opts.port || ZK_PORT);
  const commKey = Number(opts.commKey || 0) || 0;
  const timeoutMs = Math.max(1000, Number(opts.timeoutMs || 8000));
  const dataTimeoutMs = Math.max(timeoutMs, Number(opts.dataTimeoutMs || 30000));
  const overallTimeoutMs = Math.max(dataTimeoutMs, Number(opts.overallTimeoutMs || 120000));
  const deadline = Date.now() + overallTimeoutMs;
  if (!host) throw new ZkError("bad_host");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ZkError("bad_port");
  const tryUdp = async () => {
    const s = new UdpSession(host, port, timeoutMs, dataTimeoutMs);
    s.deadline = deadline;
    await s.bind();
    try { await handshake(s, commKey); return await readWith(s); }
    finally { s.close(); }
  };
  const tryTcp = async () => {
    const s = new TcpSession(timeoutMs, dataTimeoutMs);
    s.deadline = deadline;
    await s.connect(host, port);
    try { await handshake(s, commKey); return await readWith(s); }
    finally { s.close(); }
  };
  if (opts.udp) return tryUdp();
  try {
    return await tryTcp();
  } catch (e) {
    const code = safeCode(e);
    if (code === "refused" || code === "timeout" || code === "protocol") {
      try { return await tryUdp(); } catch (e2) { throw new ZkError(safeCode(e2), e2 instanceof Error ? e2.message : undefined); }
    }
    throw new ZkError(code, e instanceof Error ? e.message : undefined);
  }
}

/** t1207: TCP-only session for the admin name push (no UDP fallback for anything that writes). */
export type ZkTcpSession = {
  request: (command: number, data?: Buffer, opts?: { timeoutMs?: number }) => Promise<ZkHeader>;
  requestData: (command: number, data?: Buffer) => Promise<Buffer>;
  /** t1227: opts.timeoutMs bounds the whole buffered read (optional reads such as fingerprint templates). */
  requestBuffered: (command: number, fct: number, ext?: number, opts?: { timeoutMs?: number }) => Promise<Buffer>;
  /** t1227: true once any reply on this session timed out (later replies may be out of step). */
  timedOut: () => boolean;
};

export async function withZkTcpSession<T>(opts: ZkClientOptions, fn: (s: ZkTcpSession) => Promise<T>): Promise<T> {
  const host = String(opts.host || "").trim();
  const port = Number(opts.port || ZK_PORT);
  const commKey = Number(opts.commKey || 0) || 0;
  const timeoutMs = Math.max(1000, Number(opts.timeoutMs || 8000));
  const dataTimeoutMs = Math.max(timeoutMs, Number(opts.dataTimeoutMs || 30000));
  const overallTimeoutMs = Math.max(dataTimeoutMs, Number(opts.overallTimeoutMs || 180000));
  if (!host) throw new ZkError("bad_host");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ZkError("bad_port");
  const s = new TcpSession(timeoutMs, dataTimeoutMs);
  s.failOnClose = true;
  s.deadline = Date.now() + overallTimeoutMs;
  await s.connect(host, port);
  try {
    await handshake(s, commKey);
    try {
      return await fn({
        request: (c, d, o) => s.request(c, d, o),
        requestData: (c, d) => s.requestData(c, d),
        requestBuffered: (c, f, e, o) => s.requestBuffered(c, f, e, o),
        timedOut: () => s.timedOut(),
      });
    } finally {
      // t1227: after a timeout the device may still owe a reply; CMD_EXIT would only wait for its own
      // timeout (≈30 s more on the LX19W). Close the TCP connection right away so the device is free
      // for the next session / the 3-minute sync.
      if (!s.timedOut()) {
        s.setSlow(true);
        try { await s.request(CMD_EXIT); } catch { /* ignore */ }
      }
    }
  } finally { s.close(); }
}

/** Raw 72-byte user data (size prefix stripped) — read-only. */
export async function readRawUsers(s: ZkTcpSession): Promise<Buffer> {
  return stripSizePrefix(await s.requestData(CMD_USERTEMP_RRQ), USER_SIZES);
}

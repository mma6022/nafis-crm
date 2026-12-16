/**
 * Local ZKTeco protocol simulator (TCP + UDP 4370). Test-only. Never talks to a real device.
 * Speaks the same packet format as zk-client.ts. Read-only replies.
 */
import net from "node:net";
import dgram from "node:dgram";
import {
  CMD_ACK_OK, CMD_ACK_UNAUTH, CMD_ATTLOG_RRQ, CMD_AUTH, CMD_CONNECT, CMD_DATA,
  CMD_EXIT, CMD_OPTIONS_RRQ, CMD_PREPARE_DATA, CMD_USERTEMP_RRQ, CMD_VERSION,
  TcpAssembler, USHRT_MAX, decodePayload, encodePayload, encodePunch, encodeUser,
  makeCommKey, parseOptionReply, wrapTcp, type ZkPunch, type ZkUser,
  CMD_USER_WRQ, CMD_REFRESHDATA, CMD_DISABLEDEVICE, CMD_ENABLEDEVICE, CMD_GET_FREE_SIZES, CMD_PREPARE_BUFFER, CMD_READ_BUFFER, CMD_FREE_DATA, CMD_DB_RRQ, FCT_FINGERTMP,
} from "./zk-protocol";

export type SimDevice = {
  commKey?: number;
  firmware?: string;
  serial?: string;
  deviceName?: string;
  users?: ZkUser[];
  punches?: ZkPunch[];
  /** t1207: raw 72-byte user records (overrides users). */
  rawUsers?: Buffer[];
  /** t1207: fingerprint templates for the buffered DB read. */
  templates?: { uid: number; fid: number; data: Buffer }[];
  /** t1207: prefix user data with a uint32 byte count like the real LX19W. */
  sizePrefix?: boolean;
  /** t1207: answer CMD_USER_WRQ with ACK_ERROR. */
  rejectWrites?: boolean;
  /** t1227: never answer the fingerprint-template buffered read (like the office LX19W). */
  hangTemplates?: boolean;
  /** t1237: like the office LX19W - once a template read went unanswered, CMD_USER_WRQ is never answered (also on later sessions). */
  writesHangAfterTemplateHang?: boolean;
  /** t1250: like the office LX19W — CMD_USER_WRQ is only answered while the device is disabled. */
  writesNeedDisabled?: boolean;
  /** t1250: never answer CMD_USER_WRQ (write timeout). */
  writesHang?: boolean;
  /** t1250: drop the TCP connection when CMD_USER_WRQ arrives (nothing written). */
  dropOnWrite?: boolean;
  /** t1250: answer CMD_DISABLEDEVICE with ACK_ERROR. */
  rejectDisable?: boolean;
  /** t1250: never answer CMD_ENABLEDEVICE (device stays disabled). */
  hangEnable?: boolean;
  /** t1227: test hook — mutate the stored record after a write (simulate a non-name change). */
  afterWrite?: ((rec: Buffer) => Buffer) | undefined;
};

/** t1207: shared mutable device state, visible to tests. */
export type SimState = { usersRaw: Buffer[]; commands: number[]; writes: Buffer[]; created: number[]; refreshed: number; closed: number; connections: number; templates: { uid: number; fid: number; data: Buffer }[]; templateHung?: boolean;
  /** t1250: device enabled state and per-connection command log. */
  disabled: boolean; disables: number; enables: number; sessionCommands: number[][]; dropNow?: boolean };

export type ZkSimulator = {
  port: number;
  host: string;
  state: SimState;
  close: () => Promise<void>;
};

function reply(sessionId: number, replyId: number, command: number, data: Buffer = Buffer.alloc(0)): Buffer {
  return encodePayload(command, sessionId, replyId, data);
}

function templateBlob(t: SimState["templates"]): Buffer {
  const recs = t.map((x) => { const h = Buffer.alloc(6); h.writeUInt16LE(6 + x.data.length, 0); h.writeUInt16LE(x.uid, 2); h.writeInt8(x.fid, 4); h.writeInt8(1, 5); return Buffer.concat([h, x.data]); });
  const body = Buffer.concat(recs);
  const pre = Buffer.alloc(4); pre.writeUInt32LE(body.length, 0);
  return Buffer.concat([pre, body]);
}

function handle(state: Required<Omit<SimDevice, "rawUsers" | "templates" | "afterWrite">> & Pick<SimDevice, "afterWrite"> & { sessionId: number; dev: SimState; pendingBuffer: Buffer | null }, req: ReturnType<typeof decodePayload>): Buffer[] {
  const sid = req.command === CMD_CONNECT ? (state.sessionId = Math.max(1, (state.sessionId + 1) & USHRT_MAX)) : state.sessionId;
  state.dev.commands.push(req.command);
  const dataReply = (body: Buffer) => {
    const prep = Buffer.alloc(4); prep.writeUInt32LE(body.length, 0);
    return [reply(sid, req.replyId, CMD_PREPARE_DATA, prep), reply(sid, req.replyId, CMD_DATA, body)];
  };
  if (req.command === CMD_DISABLEDEVICE) {
    if (state.rejectDisable) return [reply(sid, req.replyId, 2001)];
    state.dev.disabled = true; state.dev.disables++;
    return [reply(sid, req.replyId, CMD_ACK_OK)];
  }
  if (req.command === CMD_ENABLEDEVICE) {
    if (state.hangEnable) return [];
    state.dev.disabled = false; state.dev.enables++;
    return [reply(sid, req.replyId, CMD_ACK_OK)];
  }
  if (req.command === CMD_USER_WRQ) {
    if (state.dropOnWrite) { state.dev.dropNow = true; return []; }
    if (state.writesHang) return [];
    if (state.writesNeedDisabled && !state.dev.disabled) return [];
    if (state.writesHangAfterTemplateHang && state.dev.templateHung) return [];
    if (state.rejectWrites) return [reply(sid, req.replyId, 2001)];
    const rec = Buffer.from(req.data.subarray(0, 72));
    state.dev.writes.push(rec);
    const uid = rec.readUInt16LE(0);
    const i = state.dev.usersRaw.findIndex((r) => r.readUInt16LE(0) === uid);
    const stored = state.afterWrite ? state.afterWrite(Buffer.from(rec)) : rec;
    if (i >= 0) state.dev.usersRaw[i] = stored; else { state.dev.usersRaw.push(stored); state.dev.created.push(uid); }
    return [reply(sid, req.replyId, CMD_ACK_OK)];
  }
  if (req.command === CMD_REFRESHDATA) { state.dev.refreshed++; return [reply(sid, req.replyId, CMD_ACK_OK)]; }
  if (req.command === CMD_GET_FREE_SIZES) {
    const b = Buffer.alloc(80);
    b.writeInt32LE(state.dev.usersRaw.length, 16); b.writeInt32LE(state.dev.templates.length, 24); b.writeInt32LE(state.punches.length, 32);
    return [reply(sid, req.replyId, CMD_ACK_OK, b)];
  }
  if (req.command === CMD_PREPARE_BUFFER) {
    const cmd = req.data.readInt16LE(1);
    const fct = req.data.readInt32LE(3);
    if (cmd !== CMD_DB_RRQ || fct !== FCT_FINGERTMP) return [reply(sid, req.replyId, 2001)];
    if (state.hangTemplates) { state.dev.templateHung = true; return []; }
    state.pendingBuffer = templateBlob(state.dev.templates);
    const d = Buffer.alloc(9); d.writeUInt32LE(state.pendingBuffer.length, 1);
    return [reply(sid, req.replyId, CMD_ACK_OK, d)];
  }
  if (req.command === CMD_READ_BUFFER) {
    const start = req.data.readInt32LE(0); const size = req.data.readInt32LE(4);
    return [...dataReply((state.pendingBuffer ?? Buffer.alloc(0)).subarray(start, start + size)), reply(sid, req.replyId, CMD_ACK_OK)];
  }
  if (req.command === CMD_FREE_DATA) { state.pendingBuffer = null; return [reply(sid, req.replyId, CMD_ACK_OK)]; }
  if (req.command === CMD_CONNECT) {
    if (state.commKey) return [reply(sid, req.replyId, CMD_ACK_UNAUTH)];
    return [reply(sid, req.replyId, CMD_ACK_OK)];
  }
  if (req.command === CMD_AUTH) {
    const expect = makeCommKey(state.commKey, sid);
    if (req.data.length >= 4 && req.data.subarray(0, 4).equals(expect)) return [reply(sid, req.replyId, CMD_ACK_OK)];
    return [reply(sid, req.replyId, 2001)];
  }
  if (req.command === CMD_VERSION) return [reply(sid, req.replyId, CMD_ACK_OK, Buffer.from(`${state.firmware}\0`))];
  if (req.command === CMD_OPTIONS_RRQ) {
    const raw = req.data.toString("utf8").replace(/\0/g, "");
    const name = raw.split("=")[0] || raw;
    const val = name.includes("Serial") ? state.serial : name.includes("Device") ? state.deviceName : "";
    return [reply(sid, req.replyId, CMD_ACK_OK, Buffer.from(`${name}=${val}\0`))];
  }
  if (req.command === CMD_USERTEMP_RRQ) {
    let body = Buffer.concat(state.dev.usersRaw);
    if (state.sizePrefix) { const p = Buffer.alloc(4); p.writeUInt32LE(body.length, 0); body = Buffer.concat([p, body]); }
    const prep = Buffer.alloc(4); prep.writeUInt32LE(body.length, 0);
    return [reply(sid, req.replyId, CMD_PREPARE_DATA, prep), reply(sid, req.replyId, CMD_DATA, body)];
  }
  if (req.command === CMD_ATTLOG_RRQ) {
    const body = Buffer.concat((state.punches || []).map(encodePunch));
    const prep = Buffer.alloc(4); prep.writeUInt32LE(body.length, 0);
    return [reply(sid, req.replyId, CMD_PREPARE_DATA, prep), reply(sid, req.replyId, CMD_DATA, body)];
  }
  if (req.command === CMD_EXIT) return [reply(sid, req.replyId, CMD_ACK_OK)];
  return [reply(sid, req.replyId, CMD_ACK_OK)];
}

export async function startZkSimulator(cfg: SimDevice = {}, port = 0): Promise<ZkSimulator> {
  const state = {
    commKey: Number(cfg.commKey || 0) || 0,
    firmware: cfg.firmware || "ZLM31-FXO1-3.1.6-SIM",
    serial: cfg.serial || "BADQ240624298",
    deviceName: cfg.deviceName || "LX19W",
    users: cfg.users || [],
    punches: cfg.punches || [],
    sizePrefix: Boolean(cfg.sizePrefix),
    rejectWrites: Boolean(cfg.rejectWrites),
    hangTemplates: Boolean(cfg.hangTemplates),
    writesHangAfterTemplateHang: Boolean(cfg.writesHangAfterTemplateHang),
    afterWrite: cfg.afterWrite,
    writesNeedDisabled: Boolean(cfg.writesNeedDisabled),
    writesHang: Boolean(cfg.writesHang),
    dropOnWrite: Boolean(cfg.dropOnWrite),
    rejectDisable: Boolean(cfg.rejectDisable),
    hangEnable: Boolean(cfg.hangEnable),
    sessionId: 1000,
    pendingBuffer: null as Buffer | null,
    dev: {
      usersRaw: (cfg.rawUsers ?? (cfg.users || []).map(encodeUser)).map((b) => Buffer.from(b)),
      commands: [] as number[], writes: [] as Buffer[], created: [] as number[], refreshed: 0,
      closed: 0, connections: 0,
      templates: cfg.templates || [], templateHung: false,
      disabled: false, disables: 0, enables: 0, sessionCommands: [],
    } as SimState,
  };

  const tcp = net.createServer((sock) => {
    state.dev.connections++;
    sock.on("close", () => { state.dev.closed++; });
    const asm = new TcpAssembler();
    const sess = { ...state, sessionId: state.sessionId };
    const mine: number[] = []; state.dev.sessionCommands.push(mine);
    sock.on("data", (chunk) => {
      try {
        for (const p of asm.push(chunk as Buffer)) {
          const req = decodePayload(p);
          mine.push(req.command);
          for (const out of handle(sess, req)) sock.write(wrapTcp(out));
          if (state.dev.dropNow) { state.dev.dropNow = false; sock.destroy(); return; }
        }
      } catch { sock.destroy(); }
    });
  });

  const udp = dgram.createSocket("udp4");
  const udpSess = { ...state, sessionId: state.sessionId };
  udp.on("message", (msg, rinfo) => {
    try {
      const req = decodePayload(msg);
      for (const out of handle(udpSess, req)) udp.send(out, rinfo.port, rinfo.address);
    } catch { /* ignore */ }
  });

  const listenPort: number = await new Promise((resolve, reject) => {
    tcp.listen(port, "127.0.0.1", () => {
      const addr = tcp.address();
      const p = typeof addr === "object" && addr ? addr.port : 0;
      udp.bind(p, "127.0.0.1", () => resolve(p));
    });
    tcp.once("error", reject);
  });

  return {
    port: listenPort,
    host: "127.0.0.1",
    state: state.dev,
    close: async () => {
      await new Promise<void>((r) => udp.close(() => r()));
      await new Promise<void>((r) => tcp.close(() => r()));
    },
  };
}

void parseOptionReply;

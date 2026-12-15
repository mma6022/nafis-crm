// t1201: ZK TCP framing (wire bytes 50 50 82 7d), assembler split/joined frames, size prefix,
// slow large reads, trailing ACK, and failed log reads surfacing as errors. Local only; never a real device.
import assert from "node:assert/strict";
import net from "node:net";
import {
  TcpAssembler, wrapTcp, encodePayload, decodePayload, TCP_MAGIC_BYTES,
  CMD_CONNECT, CMD_EXIT, CMD_ACK_OK, CMD_VERSION, CMD_OPTIONS_RRQ, CMD_PREPARE_DATA, CMD_DATA,
  CMD_USERTEMP_RRQ, CMD_ATTLOG_RRQ, encodeUser, encodePunch,
} from "../src/lib/zk-protocol.ts";
import { zkRead, stripSizePrefix } from "../src/lib/zk-client.ts";
import { startZkSimulator } from "../src/lib/zk-simulator.ts";

let passed = 0;
const ok = async (name, fn) => { await fn(); passed++; console.log("ok -", name); };
const frame = (cmd, sid, rid, data = Buffer.alloc(0)) => wrapTcp(encodePayload(cmd, sid, rid, data));

await ok("wrapTcp emits wire bytes 50 50 82 7d then uint32LE length", () => {
  const p = encodePayload(CMD_CONNECT, 0, 0);
  const w = wrapTcp(p);
  assert.equal(w.subarray(0, 4).toString("hex"), "5050827d");
  assert.equal(TCP_MAGIC_BYTES.toString("hex"), "5050827d");
  assert.equal(w.readUInt32LE(4), p.length);
});

await ok("assembler accepts real-device reply header 50 50 82 7d", () => {
  const real = Buffer.from("5050827d08000000d00793849c73ffff", "hex");
  const out = new TcpAssembler().push(real);
  assert.equal(out.length, 1);
  assert.equal(decodePayload(out[0]).command, CMD_ACK_OK);
});

await ok("assembler rejects the old reversed header 7d 82 50 50 (resync drops it)", () => {
  const bad = Buffer.from("7d82505008000000d00793849c73ffff", "hex");
  assert.equal(new TcpAssembler().push(bad).length, 0);
});

await ok("assembler handles a frame split byte-by-byte and across arbitrary chunks", () => {
  const a = frame(CMD_ACK_OK, 1, 1, Buffer.from("Ver 6.60\0"));
  const asm = new TcpAssembler();
  const got = [];
  for (const b of a) got.push(...asm.push(Buffer.from([b])));
  assert.equal(got.length, 1);
  assert.deepEqual(got[0], a.subarray(8));
  const asm2 = new TcpAssembler();
  assert.equal(asm2.push(a.subarray(0, 3)).length, 0);
  assert.equal(asm2.push(a.subarray(3, 9)).length, 0);
  const r = asm2.push(a.subarray(9));
  assert.equal(r.length, 1);
});

await ok("assembler handles joined frames in one chunk, including a trailing partial frame", () => {
  const a = frame(CMD_PREPARE_DATA, 1, 2, Buffer.alloc(4));
  const b = frame(CMD_DATA, 1, 2, Buffer.alloc(1380));
  const c = frame(CMD_ACK_OK, 1, 2);
  const joined = Buffer.concat([a, b, c]);
  const asm = new TcpAssembler();
  const first = asm.push(joined.subarray(0, joined.length - 5));
  assert.equal(first.length, 2);
  const second = asm.push(joined.subarray(joined.length - 5));
  assert.equal(second.length, 1);
  assert.equal(decodePayload(second[0]).command, CMD_ACK_OK);
  assert.equal(new TcpAssembler().push(joined).length, 3);
});

await ok("stripSizePrefix removes the device's uint32LE byte count only when consistent", () => {
  const body = Buffer.alloc(144);
  const pre = Buffer.alloc(4); pre.writeUInt32LE(body.length);
  assert.equal(stripSizePrefix(Buffer.concat([pre, body]), [72, 28]).length, 144);
  assert.equal(stripSizePrefix(body, [72, 28]).length, 144);
});

// Fake device that mimics the real LX19W: TCP, PREPARE_DATA + DATA chunks + trailing ACK_OK,
// uint32 size prefix inside data, optional delay before the attendance log.
function startFake(opts = {}) {
  const users = opts.users ?? [1, 2, 3].map((i) => ({ uid: i, userId: String(100 + i), name: "u" + i, privilege: 0 }));
  const punches = opts.punches ?? Array.from({ length: 50 }, (_, i) => ({ userId: String(101 + (i % 3)), punchedAtDevice: new Date(Date.UTC(2026, 10, 1 + (i % 20), 8, i % 60)), status: 0, punch: 0 }));
  const seen = [];
  const withPrefix = (body) => { if (opts.prefix === false) return body; const p = Buffer.alloc(4); p.writeUInt32LE(body.length); return Buffer.concat([p, body]); };
  const srv = net.createServer((sock) => { sock.on("error", () => {});
    const asm = new TcpAssembler();
    let sid = 4242;
    sock.on("data", (chunk) => {
      for (const p of asm.push(chunk)) {
        const req = decodePayload(p);
        seen.push(req.command);
        const rep = (cmd, data) => sock.write(frame(cmd, sid, req.replyId, data));
        if (req.command === CMD_CONNECT) { rep(CMD_ACK_OK); continue; }
        if (req.command === CMD_VERSION) { rep(CMD_ACK_OK, Buffer.from("Ver 6.60 Jul 19 2022\0")); continue; }
        if (req.command === CMD_OPTIONS_RRQ) { rep(CMD_ACK_OK, Buffer.from("x=y\0")); continue; }
        if (req.command === CMD_USERTEMP_RRQ || req.command === CMD_ATTLOG_RRQ) {
          const isLog = req.command === CMD_ATTLOG_RRQ;
          if (isLog && opts.dropLog) continue; // never answer
          const body = withPrefix(isLog ? Buffer.concat(punches.map(encodePunch)) : Buffer.concat(users.map(encodeUser)));
          const send = () => {
            const prep = Buffer.alloc(4); prep.writeUInt32LE(body.length);
            const parts = [frame(CMD_PREPARE_DATA, sid, req.replyId, prep)];
            for (let o = 0; o < body.length; o += 1024) parts.push(frame(CMD_DATA, sid, req.replyId, body.subarray(o, o + 1024)));
            if (opts.trailingAck !== false) parts.push(frame(CMD_ACK_OK, sid, req.replyId));
            const all = Buffer.concat(parts);
            // split oddly to exercise the assembler
            sock.write(all.subarray(0, 5)); sock.write(all.subarray(5));
          };
          setTimeout(send, isLog ? (opts.logDelayMs ?? 0) : 0);
          continue;
        }
        rep(CMD_ACK_OK);
      }
    });
  });
  return new Promise((resolve) => srv.listen(0, "127.0.0.1", () => resolve({ port: srv.address().port, seen, close: () => new Promise((r) => srv.close(r)) })));
}

await ok("reads users + logs from an LX19W-like device (prefix, chunks, trailing ACK, split frames)", async () => {
  const f = await startFake();
  try {
    const r = await zkRead({ host: "127.0.0.1", port: f.port, commKey: 0 });
    assert.equal(r.users.length, 3);
    assert.deepEqual(r.users.map((u) => u.userId), ["101", "102", "103"]);
    assert.equal(r.punches.length, 50);
    assert.equal(r.info.firmware, "Ver 6.60 Jul 19 2022");
    assert.ok(f.seen.includes(CMD_EXIT));
  } finally { await f.close(); }
});

await ok("attendance log that starts after ~11 s is read (default 8 s reply timeout would fail)", async () => {
  const f = await startFake({ logDelayMs: 11000 });
  const t0 = Date.now();
  try {
    const r = await zkRead({ host: "127.0.0.1", port: f.port });
    assert.equal(r.punches.length, 50);
    assert.ok(Date.now() - t0 >= 11000);
  } finally { await f.close(); }
});

await ok("timed-out attendance-log read surfaces as an error, not an empty OK", async () => {
  const f = await startFake({ dropLog: true });
  try {
    await assert.rejects(zkRead({ host: "127.0.0.1", port: f.port, dataTimeoutMs: 1500, overallTimeoutMs: 20000 }), (e) => e.code === "timeout");
  } finally { await f.close(); }
});

await ok("overall deadline bounds the whole read", async () => {
  const f = await startFake({ dropLog: true });
  const t0 = Date.now();
  try {
    await assert.rejects(zkRead({ host: "127.0.0.1", port: f.port, dataTimeoutMs: 30000, overallTimeoutMs: 30000 }), (e) => e.code === "timeout");
    // TCP attempt is cut by the 30 s overall deadline only if longer; here data timeout==overall, plus UDP fallback is also bounded by the same deadline.
    assert.ok(Date.now() - t0 < 45000, "bounded");
  } finally { await f.close(); }
});

await ok("existing simulator (no size prefix, no trailing ACK) still works over TCP and UDP, comm key 0", async () => {
  const sim = await startZkSimulator({
    users: [{ uid: 1, userId: "101", name: "a", privilege: 0 }],
    punches: [{ userId: "101", punchedAtDevice: new Date(Date.UTC(2026, 10, 2, 8, 0)), status: 0, punch: 0 }],
  });
  try {
    const r = await zkRead({ host: sim.host, port: sim.port });
    assert.equal(r.users.length, 1);
    assert.equal(r.punches.length, 1);
    const u = await zkRead({ host: sim.host, port: sim.port, udp: true });
    assert.equal(u.punches.length, 1);
  } finally { await sim.close(); }
});

console.log(`t1201 zk framing fixture: ${passed}/${passed} passed`);

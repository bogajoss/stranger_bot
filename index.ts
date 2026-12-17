import net from "node:net";
import tls from "node:tls";
import crypto from "node:crypto";
import dns from "node:dns/promises";
import { mkdirSync, appendFileSync } from "node:fs";

const HOST = "twostrangers.bd";
const MESSAGE = `এই প্ল্যাটফর্মে যারা নোংরামি, অশ্লীলতা ও বেহায়াপনা ছড়াচ্ছে, আর বিশেষ করে যেসব ডেভেলপার এসবের সুযোগ তৈরি করছে এবং যারা এগুলোকে প্রচার, প্রমোট ও উৎসাহিত করছে, আর যারা এখনো ব্যবহার করছে—আল্লাহ যেন তাদের প্রত্যেকের এই অপকর্মের পূর্ণ হিসাব নেন। তাদের নিজেদের গুনাহের বোঝা তো থাকবেই, উপরন্তু যাদের তারা বিপথে পরিচালিত করছে, তাদের গুনাহের বোঝাও যেন তাদের আমলনামায় যুক্ত হয়। আল্লাহ যেন কাউকে তার অপকর্মের হিসাব থেকে রেহাই না দেন। আমিন।

প্রিয় ভাই ও বোন, নিজেকে এই ফিতনা থেকে বাঁচাতে এখনই এই সাইট থেকে বের হয়ে যান এবং নিজের কল্যাণের স্বার্থে আর কখনো এখানে ফিরে আসবেন না।`;

type Protocol = "socks4" | "socks5" | "http";
type Proxy = { protocol: Protocol; host: string; port: number; url: string };

const KEEP_OPEN_MS = Number(process.env.KEEP_OPEN || 60000);
const MATCH_TIMEOUT = Number(process.env.MATCH_TIMEOUT || 45000);
const DEVICE = /^[a-f0-9]{32}$/.test(process.env.DEVICE || "")
  ? process.env.DEVICE!
  : crypto.randomBytes(16).toString("hex");
const BOT_PASS = process.env.BOT_PASS || "";
const BOT_CHECK = process.env.BOT_CHECK || "";

const cliArgs = process.argv.slice(2).filter((a) => a !== "--");
const COUNT = Math.max(1, Math.min(9999999999, Math.floor(Number(cliArgs[0] ?? process.env.COUNT ?? 1)) || 1));

const LOG_DIR = `${import.meta.dir}/logs`;
mkdirSync(LOG_DIR, { recursive: true });
const LOG_FILE = `${LOG_DIR}/run-${new Date().toISOString().replace(/[:.]/g, "-")}.log`;

const log = (...a: unknown[]) => {
  const line = `[${new Date().toISOString()}] ${a.map((x) => typeof x === "string" ? x : String(x)).join(" ")}`;
  console.log(line);
  try { appendFileSync(LOG_FILE, line + "\n"); } catch {}
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function parseProxyLine(line: string, defaultProto: Protocol = "http"): Proxy | null {
  let s = line.trim();
  if (!s || s.startsWith("#")) return null;
  let protocol: Protocol = defaultProto;
  const m = s.match(/^(socks4|socks5|http|https):\/\/(.+)$/i);
  if (m) {
    protocol = m[1].toLowerCase() === "https" ? "http" : (m[1].toLowerCase() as Protocol);
    s = m[2];
  }
  const hp = s.match(/^([0-9.]+):(\d+)$/);
  if (!hp) return null;
  const port = Number(hp[2]);
  if (!(port > 0 && port < 65536)) return null;
  return { protocol, host: hp[1], port, url: `${protocol}://${hp[1]}:${hp[2]}` };
}

function waitConnect(sock: net.Socket, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (err?: Error) => {
      clearTimeout(timer);
      sock.off("connect", onConnect);
      sock.off("error", onError);
      err ? reject(err) : resolve();
    };
    const onConnect = () => done();
    const onError = (e: Error) => done(e);
    const timer = setTimeout(() => { sock.destroy(); done(new Error("connect timeout")); }, timeoutMs);
    sock.once("connect", onConnect);
    sock.once("error", onError);
  });
}

function readWait(sock: net.Socket, check: (b: Buffer) => boolean, timeoutMs: number, label: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const cleanup = () => {
      clearTimeout(timer);
      sock.off("data", onData);
      sock.off("error", onError);
      sock.off("close", onClose);
    };
    const onData = (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (check(buf)) { cleanup(); resolve(buf); }
    };
    const onError = (e: Error) => { cleanup(); reject(e); };
    const onClose = () => { cleanup(); reject(new Error(`${label} closed`)); };
    const timer = setTimeout(() => { cleanup(); sock.destroy(); reject(new Error(`${label} timeout`)); }, timeoutMs);
    sock.on("data", onData);
    sock.once("error", onError);
    sock.once("close", onClose);
  });
}

async function openTunnel(proxy: Proxy | null, host: string, port: number, timeoutMs: number): Promise<net.Socket> {
  const sock = proxy
    ? net.connect({ host: proxy.host, port: proxy.port })
    : net.connect({ host, port });
  await waitConnect(sock, timeoutMs);
  try {
    if (!proxy) return sock;
    if (proxy.protocol === "http") {
      sock.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n\r\n`);
      const res = await readWait(sock, (b) => b.includes("\r\n\r\n"), timeoutMs, "http connect");
      const first = res.toString().split("\r\n")[0] || "";
      if (!/ 200/.test(first)) throw new Error(`http proxy: ${first}`);
    } else if (proxy.protocol === "socks4") {
      const ip = (await dns.lookup(host, { family: 4 })).address.split(".").map(Number);
      sock.write(Buffer.from([4, 1, port >> 8, port & 255, ip[0], ip[1], ip[2], ip[3], 0]));
      const res = await readWait(sock, (b) => b.length >= 8, timeoutMs, "socks4");
      if (res[1] !== 0x5a) throw new Error(`socks4 rejected (${res[1]})`);
    } else {
      sock.write(Buffer.from([5, 1, 0]));
      const greet = await readWait(sock, (b) => b.length >= 2, timeoutMs, "socks5 greet");
      if (greet[0] !== 5 || greet[1] !== 0) throw new Error("socks5 auth rejected");
      const ip = (await dns.lookup(host, { family: 4 })).address.split(".").map(Number);
      sock.write(Buffer.from([5, 1, 0, 1, ip[0], ip[1], ip[2], ip[3], port >> 8, port & 255]));
      const res = await readWait(sock, (b) => b.length >= 10, timeoutMs, "socks5 connect");
      if (res[1] !== 0) throw new Error(`socks5 connect rejected (${res[1]})`);
    }
    return sock;
  } catch (e) {
    sock.destroy();
    throw e;
  }
}

async function openTls(proxy: Proxy | null, host: string, timeoutMs: number): Promise<tls.TLSSocket> {
  const raw = await openTunnel(proxy, host, 443, timeoutMs);
  return await new Promise<tls.TLSSocket>((resolve, reject) => {
    const sock = tls.connect({ socket: raw, servername: host, rejectUnauthorized: false });
    const timer = setTimeout(() => { sock.destroy(); raw.destroy(); reject(new Error("TLS timeout")); }, timeoutMs);
    sock.once("secureConnect", () => { clearTimeout(timer); resolve(sock); });
    sock.once("error", (e) => { clearTimeout(timer); raw.destroy(); reject(e); });
  });
}

async function httpRequest(
  proxy: Proxy | null,
  method: string,
  path: string,
  body: string | undefined,
  timeoutMs: number,
): Promise<{ status: number; body: string }> {
  const sock = await openTls(proxy, HOST, timeoutMs);
  return await new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    let finished = false;
    const finish = (err?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      sock.off("data", onData);
      sock.off("error", onError);
      sock.off("close", onClose);
      try { sock.end(); } catch {}
      if (err) { reject(err); return; }
      const text = buf.toString("utf8");
      const i = text.indexOf("\r\n\r\n");
      if (i < 0) { reject(new Error("bad HTTP response")); return; }
      const head = text.slice(0, i).split("\r\n");
      const status = Number(head[0]?.split(" ")[1] || 0);
      let body = text.slice(i + 4);
      const chunked = head.some((l) => /^transfer-encoding:\s*chunked/i.test(l));
      if (chunked) {
        let out = "";
        let rest = body;
        while (true) {
          const nl = rest.indexOf("\r\n");
          if (nl < 0) break;
          const size = parseInt(rest.slice(0, nl).split(";")[0], 16);
          if (!Number.isFinite(size) || size <= 0) break;
          const start = nl + 2;
          out += rest.slice(start, start + size);
          rest = rest.slice(start + size + 2);
        }
        body = out;
      }
      resolve({ status, body });
    };
    const onData = (d: Buffer) => { buf = Buffer.concat([buf, d]); };
    const onError = (e: Error) => finish(e);
    const onClose = () => finish();
    const timer = setTimeout(() => finish(new Error("HTTP timeout")), timeoutMs);
    sock.on("data", onData);
    sock.once("error", onError);
    sock.once("close", onClose);
    const payload = body ? Buffer.from(body, "utf8") : null;
    let req = `${method} ${path} HTTP/1.1\r\nHost: ${HOST}\r\nUser-Agent: Mozilla/5.0\r\nAccept: */*\r\nConnection: close\r\n`;
    if (payload) req += `Content-Type: application/json\r\nContent-Length: ${payload.length}\r\n`;
    req += "\r\n";
    sock.write(req);
    if (payload) sock.write(payload);
  });
}

type WsConn = {
  send: (obj: unknown) => boolean;
  close: () => void;
  attach: (cb: (text: string) => void) => void;
  onClose?: (why: string) => void;
  queue: string[];
  onMessage?: (text: string) => void;
  open: boolean;
};

async function wsConnect(proxy: Proxy | null, path: string, timeoutMs: number): Promise<WsConn> {
  const sock = await openTls(proxy, HOST, timeoutMs);
  return await new Promise<WsConn>((resolve, reject) => {
    let headerDone = false;
    let promiseDone = false;
    let closed = false;
    let hbuf = Buffer.alloc(0);
    let wbuf = Buffer.alloc(0);

    const conn: WsConn = {
      open: false,
      queue: [],
      attach(cb) {
        conn.onMessage = cb;
        const q = conn.queue.splice(0);
        for (const t of q) cb(t);
      },
      send(obj) {
        if (!conn.open) return false;
        const p = Buffer.from(JSON.stringify(obj), "utf8");
        let h: Buffer;
        if (p.length < 126) h = Buffer.from([0x81, 0x80 | p.length]);
        else if (p.length < 65536) { h = Buffer.alloc(4); h[0] = 0x81; h[1] = 0x80 | 126; h.writeUInt16BE(p.length, 2); }
        else { h = Buffer.alloc(10); h[0] = 0x81; h[1] = 0x80 | 127; h.writeBigUInt64BE(BigInt(p.length), 2); }
        const mask = crypto.randomBytes(4);
        const m = Buffer.from(p);
        for (let i = 0; i < m.length; i++) m[i] ^= mask[i & 3];
        sock.write(Buffer.concat([h, mask, m]));
        return true;
      },
      close() {
        conn.open = false;
        try { sock.end(); } catch {}
      },
    };

    const fail = (why: string) => {
      if (!headerDone) {
        if (promiseDone) return;
        promiseDone = true;
        clearTimeout(timer);
        conn.open = false;
        try { sock.destroy(); } catch {}
        reject(new Error(why));
        return;
      }
      if (closed) return;
      closed = true;
      conn.open = false;
      clearTimeout(timer);
      try { sock.destroy(); } catch {}
      conn.onClose?.(why);
    };

    const dispatch = (text: string) => {
      if (conn.onMessage) conn.onMessage(text);
      else conn.queue.push(text);
    };

    const parseFrames = () => {
      while (wbuf.length >= 2) {
        const op = wbuf[0] & 0x0f;
        let len = wbuf[1] & 0x7f;
        let off = 2;
        if (len === 126) { if (wbuf.length < 4) return; len = wbuf.readUInt16BE(2); off = 4; }
        else if (len === 127) { if (wbuf.length < 10) return; len = Number(wbuf.readBigUInt64BE(2)); off = 10; }
        if (wbuf.length < off + len) return;
        const payload = wbuf.subarray(off, off + len);
        wbuf = wbuf.subarray(off + len);
        if (op === 1) dispatch(payload.toString("utf8"));
        else if (op === 8) fail("close");
        else if (op === 9) sock.write(Buffer.from([0x8a, 0x80, 0, 0, 0, 0]));
      }
    };

    const onData = (d: Buffer) => {
      if (!headerDone) {
        hbuf = Buffer.concat([hbuf, d]);
        const i = hbuf.indexOf("\r\n\r\n");
        if (i < 0) return;
        const head = hbuf.subarray(0, i).toString("utf8").split("\r\n");
        const first = head[0] || "";
        if (!/ 101 /.test(first)) { fail(`upgrade: ${first}`); return; }
        headerDone = true;
        conn.open = true;
        clearTimeout(timer);
        if (!promiseDone) { promiseDone = true; resolve(conn); }
        const rest = hbuf.subarray(i + 4);
        if (rest.length) { wbuf = Buffer.concat([wbuf, rest]); parseFrames(); }
        return;
      }
      wbuf = Buffer.concat([wbuf, d]);
      parseFrames();
    };

    const onError = (e: Error) => fail(e.message);
    const onClose = () => fail("closed");

    const timer = setTimeout(() => fail("ws timeout"), timeoutMs);

    sock.on("data", onData);
    sock.once("error", onError);
    sock.once("close", onClose);

    const key = crypto.randomBytes(16).toString("base64");
    sock.write(
      `GET ${path} HTTP/1.1\r\nHost: ${HOST}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
      `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\nOrigin: https://${HOST}\r\nUser-Agent: Mozilla/5.0\r\n\r\n`,
    );
  });
}

function parseJson(text: string): any {
  try { return JSON.parse(text); } catch { return null; }
}

async function runChatOnce(proxy: Proxy | null): Promise<"sent" | "retry"> {
  // 1. Fresh session (hello)
  const helloRes = await httpRequest(
    proxy,
    "POST",
    "/api/chat.php",
    JSON.stringify({ action: "hello", device: DEVICE, bot_pass: BOT_PASS, bot_check: BOT_CHECK }),
    30000,
  );
  const hello = parseJson(helloRes.body);
  if (!hello?.ok) {
    const err = String(hello?.error || `HTTP ${helloRes.status}`);
    if (err === "bot_check_failed") throw new Error("site now requires Turnstile bot check; cannot continue without a browser token");
    throw new Error(`hello failed: ${err}`);
  }
  const token = String(hello.token || "");
  const ticket = String(hello.hub?.ticket || "");
  if (!token || !ticket) throw new Error("hello returned no hub ticket");
  log("[chat] fresh session ready");

  const q = `t=${encodeURIComponent(token)}&d=${DEVICE}&k=${encodeURIComponent(ticket)}`;

  // 2. Lobby: wait for hello, then find a match
  const lobby = await wsConnect(proxy, `/hub/ws?${q}`, 25000);
  log("[lobby] connected");

  const match = await new Promise<any>((resolve, reject) => {
    let findTimer: ReturnType<typeof setTimeout> | null = null;
    const timer = setTimeout(() => { cleanup(); reject(new Error("match timeout")); }, MATCH_TIMEOUT);
    const cleanup = () => {
      clearTimeout(timer);
      if (findTimer) clearTimeout(findTimer);
      lobby.onMessage = undefined;
      lobby.onClose = undefined;
    };
    lobby.onClose = (why) => { cleanup(); reject(new Error(`lobby closed (${why})`)); };
    lobby.attach((text) => {
      const m = parseJson(text);
      if (!m) return;
      if (m.t === "hello") {
        log("[lobby] searching for a stranger...");
        lobby.send({ t: "find" });
      } else if (m.t === "match") {
        cleanup();
        resolve(m);
      } else if (m.t === "replaced") {
        cleanup();
        reject(new Error("session replaced by another connection"));
      } else if (m.t === "banned") {
        cleanup();
        reject(new Error("banned from hub"));
      } else if (m.t === "err") {
        if (m.e === "try_again") {
          if (findTimer) clearTimeout(findTimer);
          findTimer = setTimeout(() => lobby.send({ t: "find" }), 1200);
        } else if (m.e === "paused" || m.e === "busy" || m.e === "slow_down") {
          cleanup();
          reject(new Error(`hub error: ${m.e}`));
        }
      }
    });
  });

  log(`[lobby] matched (chat=${match.c}, hub=${match.h})`);

  // 3. Chat socket
  let chat: WsConn | null = null;
  try {
    chat = await wsConnect(proxy, `/hub/chat?${q}&h=${match.h}&c=${match.c}`, 25000);
  } catch (e) {
    lobby.close();
    throw e;
  }

  const outcome = await new Promise<"sent" | "retry">((resolve) => {
    let finished = false;
    let chatHello = false;
    let sent = false;
    let keepTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = (result: "sent" | "retry", why: string) => {
      if (finished) return;
      finished = true;
      clearTimeout(globalTimer);
      if (keepTimer) clearTimeout(keepTimer);
      log(`[chat] leaving (${why})`);
      try { chat?.send({ t: "end" }); } catch {}
      try { lobby.send({ t: "end" }); } catch {}
      setTimeout(() => {
        try { chat?.close(); } catch {}
        try { lobby.close(); } catch {}
        resolve(result);
      }, 400);
    };

    const globalTimer = setTimeout(() => finish(sent ? "sent" : "retry", "chat timeout"), KEEP_OPEN_MS + 45000);

    chat!.onClose = (why) => finish(sent ? "sent" : "retry", `chat socket closed (${why})`);
    lobby.onClose = (why) => {
      // Lobby closing is fine after the message was sent.
      if (sent) finish("sent", "lobby closed");
      else finish("retry", `lobby closed (${why})`);
    };

    chat!.attach((text) => {
      const m = parseJson(text);
      if (!m) return;
      if (m.t === "hello" && !chatHello) {
        if (m.s !== "c") { finish("retry", "chat was already over before joining"); return; }
        chatHello = true;
        const id = String(Math.floor(1e14 + Math.random() * 8.9e15));
        setTimeout(() => {
          if (finished) return;
          log(`[chat] sending message (${MESSAGE.length} chars) to stranger`);
          chat!.send({ t: "msg", id, x: MESSAGE });
          sent = true;
          log(`[chat] keeping chat open for ${Math.round(KEEP_OPEN_MS / 1000)}s to log replies`);
          keepTimer = setTimeout(() => finish("sent", "keep-open time over"), KEEP_OPEN_MS);
        }, 250);
      } else if (m.t === "ack") {
        if (m.id) log(`[chat] delivery ack (hidden=${!!m.hidden})`);
      } else if (m.t === "err") {
        log(`[chat] server error: ${m.e || JSON.stringify(m)}`);
        finish(sent ? "sent" : "retry", "server error");
      } else if (m.t === "msg") {
        const reply = String(m.x ?? "");
        log(`[chat] stranger says: ${reply}`);
      } else if (m.t === "end" || m.t === "ended") {
        finish(sent ? "sent" : "retry", "stranger ended the chat");
      }
    });
  });

  if (outcome === "sent") log("[chat] one message sent; done");
  return outcome;
}

let lastTorRotateMs = 0;

async function rotateTorCircuitIfNeeded(proxy: Proxy) {
  if ((proxy.host !== "127.0.0.1" && proxy.host !== "localhost") || proxy.port !== 9050) return;
  const now = Date.now();
  if (now - lastTorRotateMs < 10000) return;
  lastTorRotateMs = now;
  const res = Bun.spawnSync(["systemctl", "reload", "tor"], { stdout: "ignore", stderr: "ignore" });
  if (res.exitCode === 0) {
    log("[tor] rotated circuit");
    await sleep(2000);
  } else {
    log("[tor] circuit rotate failed");
  }
}

async function sendOne(runIndex: number, total: number): Promise<boolean> {
  log(`[run ${runIndex}/${total}] start`);
  const forceProxy = process.env.FORCE_PROXY === "1";
  const directAttempts = Math.max(1, Math.floor(Number(process.env.DIRECT_ATTEMPTS || 2)) || 2);

  if (!forceProxy) {
    for (let k = 1; k <= directAttempts; k++) {
      try {
        log(`[run ${runIndex}/${total}] [direct try ${k}] connecting without proxy`);
        const result = await runChatOnce(null);
        if (result === "sent") {
          log(`[run ${runIndex}/${total}] sent one message (direct)`);
          return true;
        }
        log(`[run ${runIndex}/${total}] [direct try ${k}] no message sent (retry)`);
      } catch (e) {
        const msg = (e as Error).message;
        log(`[run ${runIndex}/${total}] [direct try ${k}] failed: ${msg}`);
        if (/Turnstile bot check|bot_check_failed/i.test(msg)) {
          log(`[run ${runIndex}/${total}] stopping: site requires Turnstile bot check`);
          return false;
        }
        if (/not_available|country|region|blocked|HTTP 403/i.test(msg)) {
          log("[run] direct access is blocked; switching to BD proxy fallback");
          break;
        }
        if (/HTTP (502|522|523|524|525|526)|timeout/i.test(msg)) {
          if (k < directAttempts) { await sleep(1500); continue; }
          log(`[run ${runIndex}/${total}] site origin unreachable (${msg}); stopping this run`);
          return false;
        }
      }
      await sleep(1200);
    }
  }

  const explicitProxyRaw = process.env.PROXY?.trim() || "";
  if (!explicitProxyRaw) { log("[proxy] no PROXY configured"); return false; }
  const proxy = parseProxyLine(explicitProxyRaw);
  if (!proxy) { log(`[proxy] invalid PROXY: ${explicitProxyRaw}`); return false; }

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      log(`[run ${runIndex}/${total}] [try ${attempt}] proxy ${proxy.url}`);
      const result = await runChatOnce(proxy);
      if (result === "sent") {
        log(`[run ${runIndex}/${total}] sent one message`);
        return true;
      }
      log(`[run ${runIndex}/${total}] [try ${attempt}] no message sent (retry)`);
    } catch (e) {
      log(`[run ${runIndex}/${total}] [try ${attempt}] failed: ${(e as Error).message}`);
      await rotateTorCircuitIfNeeded(proxy);
    }
    await sleep(1200);
  }
  log(`[run ${runIndex}/${total}] could not complete a send`);
  return false;
}

async function main() {
  log(`[start] count=${COUNT} log=${LOG_FILE}`);
  let sent = 0;
  for (let i = 1; i <= COUNT; i++) {
    try {
      if (await sendOne(i, COUNT)) sent++;
    } catch (e) {
      log(`[run ${i}/${COUNT}] fatal: ${(e as Error).message}`);
    }
    if (i < COUNT) await sleep(3000);
  }
  log(`[done] sent ${sent}/${COUNT}`);
  process.exit(sent === COUNT ? 0 : 1);
}

main().catch((e) => {
  log("[fatal]", (e as Error).message);
  process.exit(1);
});

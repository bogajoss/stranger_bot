import { closeSync, openSync, readSync, statSync, watch } from "node:fs";

const LOG_PATH = "/root/.pm2/logs/stranger-bot-out.log";
const POLL_MS = 400;

const C = {
  reset: "\x1b[0m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  bold: "\x1b[1m",
};

let offset = 0;
try {
  offset = statSync(LOG_PATH).size;
} catch {
  console.error(`${C.red}Log file not found:${C.reset} ${LOG_PATH}`);
  process.exit(1);
}

let partial = "";
let currentRun = "?";
let currentChat = "";
let replyCount = 0;

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString("en-GB", { hour12: false });
}

function handleLine(rawLine: string) {
  const line = rawLine.replace(/\r$/, "").replace(/^\d+\|[^|]+\|\s*/, "");
  if (!line) return;

  const tsMatch = line.match(/^\[([^\]]+)\]\s*(.*)$/);
  const ts = tsMatch ? formatTime(tsMatch[1]) : "";
  const body = tsMatch ? tsMatch[2] : line;

  const runMatch = body.match(/^\[run (\d+)\/\d+\]\s*start$/);
  if (runMatch) {
    currentRun = runMatch[1];
    currentChat = "";
    return;
  }

  const matchInfo = body.match(/^\[lobby\] matched \(chat=([^,]+),\s*hub=([^)]+)\)/);
  if (matchInfo) {
    currentChat = matchInfo[1];
    return;
  }

  const replyMatch = body.match(/^\[chat\] stranger says:\s*(.*)$/);
  if (replyMatch) {
    replyCount++;
    const tag = currentChat ? `run ${currentRun} · ${currentChat.slice(0, 8)}` : `run ${currentRun}`;
    console.log(`${C.dim}${ts}${C.reset} ${C.cyan}[${tag}]${C.reset} ${C.green}${C.bold}${replyMatch[1]}${C.reset}`);
    return;
  }

  if (/Turnstile bot check|bot_check_failed|banned|fatal/i.test(body)) {
    console.log(`${C.dim}${ts}${C.reset} ${C.red}[alert]${C.reset} ${body}`);
  }
}

function readNewBytes() {
  let size: number;
  try {
    size = statSync(LOG_PATH).size;
  } catch {
    return;
  }

  if (size < offset) {
    // Log rotated or truncated
    offset = 0;
    partial = "";
  }
  if (size === offset) return;

  const len = size - offset;
  const buf = Buffer.allocUnsafe(len);
  const fd = openSync(LOG_PATH, "r");
  try {
    readSync(fd, buf, 0, len, offset);
  } finally {
    closeSync(fd);
  }
  offset = size;

  const chunk = partial + buf.toString("utf8");
  const lines = chunk.split("\n");
  partial = lines.pop() ?? "";
  for (const line of lines) handleLine(line);
}

console.clear();
console.log(`${C.bold}${C.cyan}stranger_bot — live upcoming replies${C.reset}`);

function getNetworkInfo(): string {
  const forceProxy = process.env.FORCE_PROXY === "1";
  const proxy = process.env.PROXY?.trim() || "";
  const mode = forceProxy && proxy ? `proxy (${proxy})` : forceProxy ? "proxy (BD pool)" : "direct";

  const args = ["-sS", "--max-time", "5"];
  if (forceProxy && proxy) args.push("-x", proxy);
  args.push("https://twostrangers.bd/cdn-cgi/trace");

  const res = Bun.spawnSync(["curl", ...args], { stdout: "pipe", stderr: "ignore" });
  if (res.exitCode !== 0) return `Mode: ${mode} · IP: unknown`;

  const text = res.stdout.toString("utf8");
  const get = (k: string) => text.match(new RegExp(`^${k}=(.+)$`, "m"))?.[1]?.trim() || "?";
  return `Mode: ${mode} · IP: ${get("ip")} · Loc: ${get("loc")} · Colo: ${get("colo")}`;
}

console.log(`${C.yellow}${getNetworkInfo()}${C.reset}`);
console.log(`${C.dim}Watching ${LOG_PATH} (Ctrl+C to exit)${C.reset}\n`);

const watcher = watch(LOG_PATH, () => readNewBytes());
const timer = setInterval(readNewBytes, POLL_MS);

process.on("SIGINT", () => {
  watcher.close();
  clearInterval(timer);
  console.log(`\n${C.dim}Stopped (${replyCount} ${replyCount === 1 ? "reply" : "replies"} shown).${C.reset}`);
  process.exit(0);
});

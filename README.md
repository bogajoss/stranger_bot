# stranger_bot

One-shot message sender for `https://twostrangers.bd/` (Bangladesh-only chat site).

The site's country block was removed (worldwide update on 2026-12-16), so the script now connects directly first. If direct access is blocked again (`403 not_available`), it falls back to fresh Bangladesh proxies. It opens a fresh session, matches one stranger, sends one Bengali reminder message, keeps the chat open for 60 seconds to receive and log the stranger's replies, then leaves.

## Quick start

```sh
cd /root/stranger_bot
bun install
bun run start        # send once
bun run start -- 2   # send up to 2 times (one stranger per send)
```

- Bun version used: 1.4.3.
- No extra runtime dependencies. Uses Bun + `node:net`, `node:tls`, `node:crypto`, `node:dns/promises`, `node:fs`.
- Bun loads `.env` automatically.

## Files

- `index.ts` - the whole script: proxy fetch/test, tunnel, HTTPS API call, WebSocket client, chat flow, logging.
- `package.json` - `start` script is `bun run index.ts`.
- `.env` - local config (ignored by git). See `.env.example`.
- `logs/` - one log file per run (ignored by git).
- `README.md` - this file.

## Config (`.env`)

| Variable | Default | Meaning |
| --- | --- | --- |
| `FORCE_PROXY` | `0` | Set to `1` to skip direct access and always use BD proxies. |
| `DIRECT_ATTEMPTS` | `2` | Number of direct tries before stopping or switching to proxy fallback. |
| `PROXY` | empty | Optional proxy override, e.g. `socks5://1.2.3.4:1080`. Supports `socks4://`, `socks5://`, `http://`. |
| `DEVICE` | random | Optional fixed 32 lowercase hex device ID. Empty = random each run. |
| `COUNT` | `1` | Default number of sends when no CLI argument is given. CLI argument wins. |
| `PROXY_TIMEOUT` | `8000` | Proxy trace test timeout in ms. |
| `MATCH_TIMEOUT` | `45000` | Max wait for a match in ms. |
| `KEEP_OPEN` | `60000` | Keep chat open this long after sending, to log replies. |

CLI count is clamped to 1..9999999999. Example: `bun run start -- 2` sets `COUNT=2`.

## What happens in one send

1. Direct mode (default, `FORCE_PROXY=0`): try the normal domain without a proxy up to `DIRECT_ATTEMPTS` times.
   - If direct works, send directly. No proxy scan.
   - If the site says `403 not_available` (country block is back), switch to proxy fallback.
   - If the site returns origin errors (`502`, `522`, `523`, `524`, `525`, `526`, timeout), retry direct; if it still fails, stop the run with `site origin unreachable`.
2. Proxy fallback (only when direct is blocked or `FORCE_PROXY=1`):
   - Fetch proxy lists:
     - `https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/countries/BD/data.txt`
     - `https://api.proxyscrape.com/v2/?request=getproxies&protocol=socks4|socks5|http&country=bd&timeout=10000&ssl=all&anonymity=all`
   - Test candidates with `GET https://twostrangers.bd/cdn-cgi/trace` through each proxy. A proxy passes only if `loc=BD` and two checks in a row succeed. Collect up to 8 working proxies.
3. For each connection path (direct or proxy, up to 12 proxy attempts per run):
   - `POST /api/chat.php` with `{"action":"hello","device":"<32hex>","bot_check":""}` to get `token` and `hub.ticket`.
   - Open lobby WebSocket `/hub/ws?t=<token>&d=<device>&k=<ticket>`. Wait for `{"t":"hello"}`, then send `{"t":"find"}`.
   - On `{"t":"match","c":...,"h":...}`, open chat WebSocket `/hub/chat?t=<token>&d=<device>&k=<ticket>&h=<h>&c=<c>`.
     - Important: chat socket path is `/hub/chat`, NOT `/hub/ws`. Using `/hub/ws` replaces the lobby socket.
   - Wait for chat `{"t":"hello","s":"c"}`. Then send `{"t":"msg","id":"<14-16 digit string>","x":"<message>"}` once.
   - Log `ack` / `err`. Keep the chat open for `KEEP_OPEN` ms (60 s by default).
   - Log every incoming stranger message as `[chat] stranger says: <text>`.
   - Send `{"t":"end"}` on chat and lobby, close sockets, exit.
4. If the chat ends before the message is sent (for example `why:"gone"`), retry with the next attempt. Once the message is sent, never send it again in that run.

## Message

The Bengali message is stored in `MESSAGE` in `index.ts` (921 characters, 2411 UTF-8 bytes). The server accepted it in testing (`ack`, `hidden=false`).

## Logs

- Directory: `/root/stranger_bot/logs/`
- File name: `run-<ISO timestamp>.log`
- Every log line goes to both stdout and the file.
- Logged events include: proxy list counts, live proxy URLs, each try and failure, fresh session, match, send, ack, every stranger reply, leave reason, final sent count.

## Hub protocol notes

- Lobby WS: `/hub/ws?t=<token>&d=<device>&k=<ticket>`
- Chat WS: `/hub/chat?t=<token>&d=<device>&k=<ticket>&h=<h>&c=<c>`
- Client messages: `{"t":"find"}`, `{"t":"msg","id":"...","x":"..."}`, `{"t":"end"}`, `{"t":"seen","id":...}`, `{"t":"typ","on":true}`, `{"t":"react","id":"...","r":"..."}`
- Server messages: `hello`, `searching`, `match`, `count`, `msg`, `ack`, `seen`, `typ`, `react`, `end`, `ended`, `err`, `replaced`, `banned`
- WebSocket frames are implemented manually over `node:tls` because Bun WebSocket has no SOCKS proxy support.
- Proxy tunnel supports SOCKS4, SOCKS5, and HTTP CONNECT. Target host is resolved locally to IPv4 before SOCKS connect; TLS uses SNI `twostrangers.bd`.

## Site background / earlier findings

- Site is behind Cloudflare. Previously it had a country block (non-BD requests got 302 to `/unavailable.html` and API got `403 not_available`). On 2026-12-16 it got a worldwide update; the Cloudflare redirect is gone. Origin IP direct still answers `403 not_available` on the API, so the script now uses the normal domain directly.
- Origin IP `15.235.196.33` is exposed and answers directly, but the hub WebSocket exists only through Cloudflare (`/hub/ws` on origin returns 404; Cloudflare returns 101).
- Public API actions: `config`, `rules`; other actions need a token. `POST /api/chat.php` with `action:"hello"` returns token + hub ticket. Turnstile was off during testing (`bot_check:""` works). If Turnstile turns on, hello returns `bot_check_failed` and this script stops.
- Chat messages are rendered with `textContent`, so message text does not cause XSS.
- Earlier small site bugs found (not fixed by us): CSP blocks Cloudflare Insights beacon; `/api/` and `/assets/` directory listings enabled; reaction key lookup uses `EMOJI[react.them]` without own-property check (prototype keys give garbage text, not XSS); `msgEls`/`lateUpdates` are plain objects; server should validate reaction keys, numeric IDs, message size, and rate limits.
- No hardcoded credentials/keys found in public JS/API. `/.env`, `/.git/config` return 403; `/admin/` returns 404.

## Test results

- 2026-12-16 proxy-based test run before the direct mode change (`bun run start -- 1`):
  - Found 8 live BD proxies.
  - First proxy attempt failed (connect timeout); second attempt on the same proxy succeeded.
  - Fresh session ready, lobby connected, matched stranger (`chat=936eae5e64964128`, `hub=16`).
  - Sent message (921 chars), got `ack` with `hidden=false`.
  - Stranger ended the chat after about 15 seconds, so no reply was logged in that run.
  - Result: `sent 1/1`, exit code 0.
  - Log: `/root/stranger_bot/logs/run-2026-12-16T16-31-28-207Z.log`.

## Known limitations / next steps

- Direct mode has not yet completed a full send after the country-block removal (the origin was returning 522/525/502 during checks). Proxy-based sending worked before the update.
- Free BD proxies are slow and flaky. Many pass the trace test but fail on the API or WebSocket. The script tries multiple proxies and retries.
- Site sometimes returns `503 Service Unavailable` on WebSocket upgrade or times out. Retries usually help.
- If the stranger ends the chat early, the 60-second keep-open stops early. Reply logging only happens while the chat is open.
- Not yet tested: a run where the stranger actually sends a reply after the message, and `bun run start -- 2`.
- Possible improvements for the next agent:
  - Add reconnect logic if the chat socket drops during the keep-open window.
  - Add per-run summary of stranger replies.
  - Add a `--dry-run` mode that only finds proxies and matches without sending.
  - Keep a proxy cache file to skip slow scans, while still refreshing it.
- Do not run this in an automatic loop or with many threads. It is designed for manual, low-volume one-shot runs.

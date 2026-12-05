# CallWell — Track 1, Twilio Voice AI Hackathon

**One-liner:** A voice check-in companion for seniors living alone: it calls every day,
asks how they are, remembers their medication and routine, and alerts a family
member by SMS the moment something is wrong.

- Hackathon: Twilio Voice AI Hackathon (Devpost) — https://twilio.devpost.com/
- Track: **Track 1 — The Voice AI Agent**
- Prize target: Track 1 1st Place $7,500 (pool $30,000; 10 prizes)
- Deadline: **25 Jan 2027 17:00 PT = 26 Jan 2027 08:00 WIB**
- Judging: 4–16 Feb 2027, winners announced 19 Feb 2027 14:00 PT
- Entrant: Zulfan Amin (solo, Indonesia — eligible; Indonesia is NOT on the
  excluded-countries list in the Official Rules §3)
- Repo: https://github.com/Tenguu0/twilio-voice-ai
- Status: BUILDING (server scaffold + mock-tested; needs Twilio account +
  hosting to go live — see Blockers)

## Why this concept wins (criteria mapping — 5 equally weighted)

1. **Technological Implementation** — Real Twilio Conversation Relay
   (WebSocket JSON protocol, STT/TTS/barge-in/DTMF handled by Twilio) +
   LLM with real tools: `record_checkin`, `request_help` (SMS escalation via
   Twilio), `schedule_callback`, `log_medication`. Streaming LLM tokens to
   keep first-audio latency low. Per-caller memory (SQLite/JSON store).
2. **Design** — Warm, slow, patient voice; short sentences; confirms
   understanding; repeats back critical facts (meds, help requests);
   graceful handling of silence, confusion, and interruptions; DTMF fallback
   ("press 1 if you need help").
3. **Potential Impact** — Seniors living alone are a real, specific audience.
   A missed check-in or a fall detected by voice can be the difference
   between hours and minutes. Also gives family peace of mind.
4. **Innovation/Idea** — Not a support bot: a *proactive* companion that
   calls the senior (outbound daily check-in), remembers them across days,
   and escalates with real actions (SMS to family). Most voice agents wait
   for the caller; CallWell reaches out.
5. **Presentation** — Demo video opens with a live call in the first 10–15s:
   judge dials the number, CallWell greets the caller by name, does a
   check-in, caller says "I fell" → instant SMS alert shown on the
   dashboard. End-to-end, no slides.

## How it works

```
Senior's phone ──PSTN──► Twilio number ──TwiML──► <Connect><ConversationRelay>
                                                            │ wss://
                                                    ┌───────┴───────┐
                                                    │  CallWell srv │
                                                    │  Node.js + ws │
                                                    │  LLM (OpenAI- │
                                                    │  compatible)  │
                                                    └───────┬───────┘
                                              tools: check-ins, SMS alerts,
                                              callbacks, dashboard
```

- **Inbound:** senior (or anyone) dials the Twilio number → TwiML points at
  `wss://<host>/relay` → Conversation Relay streams transcripts (`prompt`
  messages) → server streams LLM reply tokens back as `text` messages.
- **Outbound:** daily cron (or dashboard button) hits `POST /call` →
  server places a call via Twilio REST → same relay flow.
- **Escalation:** tool `request_help` sends an SMS to the family contact via
  Twilio and logs an alert (visible on the dashboard).
- **Memory:** per-caller profile (name, meds, routine, emergency contact,
  check-in history) in a JSON store; the agent personalizes every call.

## Conversation Relay protocol (verified from Twilio docs + community refs)

- TwiML: `VoiceResponse > Connect > conversationRelay({ url, voice,
  language: 'en-US', transcriptionProvider: 'deepgram', speechModel,
  dtmfDetection: 'true', interruptible: 'true', welcomeGreeting,
  partialPrompts: 'true' })`
- Incoming WS messages: `setup` (callSid, from, to, customParameters),
  `prompt` (voicePrompt, last, confidence), `dtmf` (digit), `interrupt`.
- Outgoing WS messages: `text` (token — stream LLM output), `play` (URL),
  `language`, `sendDigits`, `config`.
- Validate `X-Twilio-Signature` on the WebSocket handshake.
- `<Connect>` blocks later verbs — put `<Start><Recording>` BEFORE it if
  recording (optional; keep off by default for privacy).

## Tools (LLM function convention)

The LLM emits an optional first line `TOOL: {"name": ..., "args": {...}}`
followed by its spoken reply. Server executes the tool, then continues
streaming the reply (or re-prompts the LLM with the tool result when the
reply depends on it).

| Tool | What it does |
| --- | --- |
| `record_checkin` | Save mood / symptoms / meds_taken / notes for this caller |
| `request_help` | SMS the family contact + log a HIGH alert (fall, pain, emergency words) |
| `schedule_callback` | Book a callback at a given time |
| `log_medication` | Mark a medication as taken / missed |
| `end_call_summary` | Write a one-line summary of the call for the dashboard |

Safety: the agent ALWAYS says it is not an emergency service and tells the
caller to dial the local emergency number for real emergencies.

## Project layout

```
twilio-voice-ai/
  server.js            — HTTP + WebSocket server (TwiML, relay, REST, dashboard)
  lib/
    llm.js             — OpenAI-compatible streaming chat client
    store.js           — JSON store: profiles, check-ins, alerts, callbacks
    tools.js           — tool definitions + execution (incl. Twilio SMS)
    agent.js           — system prompt + turn loop (TOOL-line convention)
  public/
    dashboard.html     — family dashboard (check-ins, alerts)
  test/
    mock-relay.js      — mock Conversation Relay client (simulates Twilio)
    server.test.js     — node:test integration tests via mock relay
  scripts/
    demo-call.js       — scripted demo conversation for the video
  .env.example         — config (never commit real keys)
  README.md · DESIGN.md · LICENSE (MIT)
```

## Config (.env)

```
PORT=8080
PUBLIC_BASE_URL=https://<host>      # no trailing slash; wss derived from it
TWILIO_ACCOUNT_SID=AC...
TWILIO_AUTH_TOKEN=...
TWILIO_PHONE_NUMBER=+1...
FAMILY_SMS_NUMBER=+62...            # escalation target (set per deployment)
LLM_BASE_URL=https://bansos.gratis/v1
LLM_API_KEY=...                     # from Secure Vault, never committed
LLM_MODEL=deepseek-v4.1-flash-1017
LLM_FALLBACK_MODEL=claude-opus-5.5
CALL_TOKEN=...                      # protects POST /call
```

## Blockers (need Zulfan — reported to parent)

1. **Twilio account** (free trial, no credit card): Zulfan creates it at
   twilio.com/try-twilio. Trial = 30 days, 75 voice minutes, BUT
   Conversation Relay is NOT available on trial accounts.
2. **$25 promo code** (unlocks Conversation Relay on upgrade): request via
   the Google credit-request form linked in the Official Rules §4 — deadline
   **22 Jan 2027 12:00 PT**, first-come-first-served, 3 business days to
   process, **NO fulfillment 23 Dec–4 Jan**. Request ASAP, ideally before
   23 Dec. Expires 25 Jan 2027 17:00 PT.
3. **Hosting with public wss:// + TLS** (Render/Fly.io/Railway free tier or
   similar) — Twilio requires a publicly reachable secure WebSocket; the
   local VM is not reachable. Needs an account in Zulfan's name.
4. **Phone number**: trial includes a number; with the $25 credit a US
   number (~$1/mo) + usage is covered. Judges dial this number.
5. **Demo video** (<3 min, YouTube, live call in first 10–15 s): recorded
   once the number is live — needs a real call (Zulfan's phone or parent
   agent recording).

## Verification log

- 5 Des 2026 ~22:30 WIB: Official Devpost page + Official Rules re-read
  live (prizes, deadline, tracks, eligibility, promo code, judging
  criteria — all match the research brief; Indonesia eligible).
- Conversation Relay protocol verified from Twilio docs
  (twilio.com/docs/voice/conversationrelay/websocket-messages) + community
  references (twilio-samples, OpenAI Twilio skill).
- [builder fills in: mock-relay tests, dates, results]
- 5 Des 2026 ~22:40 WIB: IMPLEMENTASI SELESAI (atas persetujuan eksplisit Zulfan, tap 22:33 WIB).
  `npm install` OK (52 paket, Node v24.22.1). File baru: `server.js` (HTTP + WS
  relay, TwiML, POST /call, API + dashboard), `lib/store.js` (JSON store),
  `lib/llm.js` (OpenAI-compatible SSE streaming + fallback 429/5xx + stub
  test), `lib/tools.js` (5 tools + SMS escalation), `lib/agent.js` (system
  prompt + TOOL-line streaming + emergency safety net + dedupe alert ganda),
  `public/dashboard.html`, `test/mock-relay.js`, `test/server.test.js`,
  `scripts/demo-call.js`. **Test: 8/8 PASS** (store, stub, tools, /health +
  TwiML, check-in turn, "I fell" HIGH alert + SMS-not-sent tanpa Twilio,
  DTMF 1, med log). **Demo script: transcript 6 giliran jalan penuh,
  tepat 1 alert HIGH, 2 check-in, 1 med log.** Bug yang ditemukan +
  diperbaiki: safety net + TOOL line LLM bisa dobel-alert → dedupe per turn.
- Status: SIAP untuk integrasi live. Masih butuh Zulfan: akun Twilio trial,
  kode promo $25 (minta sebelum 23 Des), hosting wss:// + TLS, nomor
  telepon, video demo (panggilan sungguhan).

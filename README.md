# CallWell — a voice check-in companion for seniors living alone

**Track 1 entry for the [Twilio Voice AI Hackathon](https://twilio.devpost.com/)**
($30,000 pool · deadline 25 Jan 2027 17:00 PT · solo entry)

CallWell is a real-time voice AI agent on a real phone line. It calls seniors
living alone every day, asks how they are, remembers their medication and
routine, and alerts a family member by SMS the moment something is wrong.

- **Inbound:** dial the number — CallWell greets you by name and does a
  daily wellness check-in.
- **Outbound:** CallWell places the daily check-in call itself.
- **Escalation:** say "I fell" or "I need help" and a family member gets an
  SMS immediately; every alert shows on the family dashboard.
- **Memory:** per-caller profiles (name, meds, routine, emergency contact,
  check-in history) — every call picks up where the last one left off.

Built with [Twilio Conversation Relay](https://www.twilio.com/docs/voice/conversationrelay)
(WebSocket voice transport: STT/TTS, barge-in, DTMF) + an LLM brain with
real tools (`record_checkin`, `request_help`, `schedule_callback`,
`log_medication`, `end_call_summary`).

> CallWell is not an emergency service. For real emergencies, always dial
> your local emergency number.

## Quick start

```bash
npm install
cp .env.example .env   # fill in Twilio + LLM credentials
npm start              # serves TwiML on /voice, relay on /relay, dashboard on /
npm test               # mock-relay integration tests (no Twilio account needed)
```

Twilio setup: point your Twilio phone number's voice webhook at
`https://<your-host>/voice`. The server must be publicly reachable over
HTTPS/WSS with a valid TLS certificate (e.g. Render / Fly.io / Railway).

## How it works

See [DESIGN.md](DESIGN.md) for the full concept, judging-criteria mapping,
Conversation Relay protocol notes, and tool definitions.

## License

MIT — see [LICENSE](LICENSE).

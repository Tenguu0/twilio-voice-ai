'use strict';

/**
 * CallWell server — HTTP + WebSocket (Twilio Conversation Relay).
 *
 * Routes:
 *   GET  /               family dashboard (public/dashboard.html)
 *   GET  /voice          TwiML: <Connect><ConversationRelay url=wss://…/relay>
 *   POST /call           outbound check-in call (header x-call-token)
 *   GET  /api/status     counts + recent alerts/check-ins
 *   GET  /api/checkins | /api/alerts | /api/callbacks
 *   GET  /health         ok
 *
 * WebSocket /relay (Twilio Conversation Relay protocol):
 *   in:  setup / prompt (last=true) / dtmf / interrupt
 *   out: text (streamed LLM tokens), language, play
 *
 * Run directly: `node server.js`. For tests: require('./server').createApp().
 */

const fs = require('fs');
const http = require('http');
const path = require('path');
const { URL } = require('url');
const { WebSocketServer } = require('ws');
const twilio = require('twilio');

const { Store } = require('./lib/store');
const { handleTurn } = require('./lib/agent');
const { executeTool } = require('./lib/tools');

// --- minimal .env loader (no extra dependency) ---
function loadEnv() {
  const envFile = path.join(__dirname, '.env');
  if (!fs.existsSync(envFile)) return;
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    }
  }
}
loadEnv();

function getTwilioClient() {
  const sid = process.env.TWILIO_ACCOUNT_SID || '';
  const token = process.env.TWILIO_AUTH_TOKEN || '';
  if (!sid.startsWith('AC') || sid.includes('xx') || !token || token.includes('xx')) return null;
  return twilio(sid, token);
}

function isPlaceholder(v) {
  return !v || /x{3,}/i.test(v);
}

function createApp(opts = {}) {
  const store = opts.store || new Store();
  const twilioClient = opts.twilioClient !== undefined ? opts.twilioClient : getTwilioClient();
  const familySmsNumber = process.env.FAMILY_SMS_NUMBER || '';
  const fromNumber = process.env.TWILIO_PHONE_NUMBER || '';
  const publicBaseUrl = (process.env.PUBLIC_BASE_URL || '').replace(/\/$/, '');
  const callToken = process.env.CALL_TOKEN || '';

  const toolCtxFor = (caller) => ({
    store,
    caller,
    twilio: twilioClient,
    familySmsNumber,
    fromNumber,
  });

  const dashboardHtml = fs.readFileSync(path.join(__dirname, 'public', 'dashboard.html'), 'utf8');

  function twimlForCall() {
    const response = new twilio.twiml.VoiceResponse();
    const relayUrl = publicBaseUrl ? `${publicBaseUrl.replace(/^https:/, 'wss:')}/relay` : 'wss://example.invalid/relay';
    const connect = response.connect();
    connect.conversationRelay({
      url: relayUrl,
      voice: 'Polly.Matthew-Neural',
      language: 'en-US',
      transcriptionProvider: 'deepgram',
      dtmfDetection: 'true',
      interruptible: 'true',
      partialPrompts: 'true',
      welcomeGreeting: 'Hello, this is CallWell, your daily check-in companion. How are you feeling today?',
    });
    return response.toString();
  }

  function sendJson(res, code, obj) {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(obj));
  }

  const httpServer = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(dashboardHtml);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, { ok: true });
      return;
    }
    if ((req.method === 'GET' || req.method === 'POST') && url.pathname === '/voice') {
      res.writeHead(200, { 'Content-Type': 'text/xml' });
      res.end(twimlForCall());
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/status') {
      sendJson(res, 200, {
        ...store.stats(),
        recentAlerts: store.listAlerts(5),
        recentCheckins: store.listCheckins(5),
        twilioConfigured: !!twilioClient,
        llmModel: process.env.LLM_MODEL || 'deepseek-v4.1-flash-1017',
      });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/checkins') {
      sendJson(res, 200, store.listCheckins(50));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/alerts') {
      sendJson(res, 200, store.listAlerts(50));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/callbacks') {
      sendJson(res, 200, store.listCallbacks(50));
      return;
    }
    if (req.method === 'POST' && url.pathname === '/call') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', async () => {
        if (!callToken || req.headers['x-call-token'] !== callToken) {
          sendJson(res, 401, { error: 'invalid or missing x-call-token' });
          return;
        }
        if (!twilioClient) {
          sendJson(res, 503, { error: 'twilio-not-configured' });
          return;
        }
        let parsed = {};
        try { parsed = JSON.parse(body || '{}'); } catch { /* ignore */ }
        if (!parsed.to) {
          sendJson(res, 400, { error: 'missing "to" number' });
          return;
        }
        try {
          const call = await twilioClient.calls.create({
            to: parsed.to,
            from: fromNumber,
            url: `${publicBaseUrl}/voice`,
          });
          sendJson(res, 200, { sid: call.sid });
        } catch (err) {
          sendJson(res, 502, { error: err.message });
        }
      });
      return;
    }
    sendJson(res, 404, { error: 'not found' });
  });

  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/relay') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws, req) => {
    // Best-effort X-Twilio-Signature validation: only enforced when a real
    // auth token is configured AND Twilio sent a signature. Tests and local
    // dev (no signature header) are allowed through.
    const signature = req.headers['x-twilio-signature'];
    const authToken = process.env.TWILIO_AUTH_TOKEN || '';
    if (signature && authToken && !isPlaceholder(authToken) && publicBaseUrl) {
      const relayUrl = `${publicBaseUrl.replace(/^https:/, 'wss:')}/relay`;
      const valid = twilio.validateRequest(authToken, signature, relayUrl, {});
      if (!valid) {
        console.warn('[relay] invalid X-Twilio-Signature — closing');
        ws.close(4403, 'invalid signature');
        return;
      }
    }

    const state = {
      callSid: null,
      from: 'unknown',
      to: null,
      history: [],
      profile: null,
      turns: 0,
      cancelled: false,
      busy: false,
    };

    const sendText = (token) => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: 'text', token }));
      }
    };

    ws.on('message', async (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }

      if (msg.type === 'setup') {
        state.callSid = msg.callSid || null;
        state.from = msg.from || 'unknown';
        state.to = msg.to || null;
        state.profile = store.getProfile(state.from);
        console.log(`[relay] setup callSid=${state.callSid} from=${state.from}`);
        return;
      }

      if (msg.type === 'interrupt') {
        state.cancelled = true;
        return;
      }

      if (msg.type === 'dtmf') {
        const digit = msg.digit || (msg.dtmf && msg.dtmf.digit);
        if (digit === '1') {
          const res = await executeTool('request_help', { reason: 'caller pressed 1 (DTMF help)' }, toolCtxFor(state.from));
          console.log(`[relay] dtmf 1 -> ${res.result}`);
          sendText('Help is on the way. I have alerted your family. Please stay calm and stay where you are.');
        }
        return;
      }

      if (msg.type === 'prompt') {
        // Only act on the final transcript of an utterance.
        if (msg.last === false) return;
        const userText = (msg.voicePrompt || '').trim();
        if (!userText) return;
        if (state.busy) return; // one turn at a time
        state.busy = true;
        state.cancelled = false;
        try {
          const { reply } = await handleTurn({
            store,
            caller: state.from,
            profile: state.profile,
            history: state.history,
            userText,
            toolCtx: toolCtxFor(state.from),
            onToken: sendText,
            isCancelled: () => state.cancelled,
          });
          state.turns += 1;
          console.log(`[relay] turn ${state.turns} from=${state.from}: "${userText.slice(0, 80)}" -> "${reply.slice(0, 80)}"`);
        } catch (err) {
          console.error(`[relay] turn failed: ${err.message}`);
          sendText("I'm sorry, I had a little trouble just then. Could you say that again?");
        } finally {
          state.busy = false;
        }
      }
    });

    ws.on('close', () => {
      if (state.turns > 0) {
        store.addSummary(state.from, `Call ended after ${state.turns} turn(s).`);
      }
      console.log(`[relay] close from=${state.from} turns=${state.turns}`);
    });
  });

  return { httpServer, wss, store, toolCtxFor };
}

async function main() {
  const port = Number(process.env.PORT || 8080);
  const { httpServer } = createApp();
  httpServer.listen(port, () => {
    const addr = httpServer.address();
    console.log(`[callwell] listening on http://localhost:${addr.port}`);
    console.log('[callwell] routes: / (dashboard) · /voice (TwiML) · /relay (ws) · POST /call · /api/status');
  });
}

if (require.main === module) {
  main();
}

module.exports = { createApp, loadEnv };

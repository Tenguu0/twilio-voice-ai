'use strict';

/**
 * Mock Conversation Relay client — simulates Twilio's side of the
 * Conversation Relay WebSocket protocol against a locally running server.
 * Used by tests and by scripts/demo-call.js. No Twilio account needed.
 */

const WebSocket = require('ws');

class MockRelayClient {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.tokens = []; // streamed `text` tokens from the server
    this.messages = []; // all raw messages received
    this._waiters = [];
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.on('open', resolve);
      this.ws.on('error', reject);
      this.ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        this.messages.push(msg);
        if (msg.type === 'text' && typeof msg.token === 'string') {
          this.tokens.push(msg.token);
        }
        for (const w of this._waiters) w(msg);
      });
    });
  }

  send(obj) {
    this.ws.send(JSON.stringify(obj));
  }

  setup({ from = '+15551234567', to = '+15559876543', callSid = 'CA-mock' } = {}) {
    this.send({ type: 'setup', callSid, from, to });
  }

  /** Send a final user utterance and wait for the reply to finish. */
  async prompt(text, { timeoutMs = 15000 } = {}) {
    const before = this.tokens.length;
    this.send({ type: 'prompt', voicePrompt: text, last: true, confidence: 0.98 });
    return this.waitForReply(before, timeoutMs);
  }

  sendDtmf(digit) {
    this.send({ type: 'dtmf', digit });
  }

  sendInterrupt() {
    this.send({ type: 'interrupt' });
  }

  /**
   * Wait until no new tokens arrive for `quietMs`, then return the reply
   * text collected since token index `before`.
   */
  waitForReply(before, timeoutMs = 15000, quietMs = 600) {
    return new Promise((resolve, reject) => {
      const start = Date.now();
      let quietTimer = null;
      const check = () => {
        const elapsed = Date.now() - start;
        if (elapsed > timeoutMs) {
          cleanup();
          reject(new Error(`timed out waiting for relay reply (got: ${this.tokens.slice(before).join('')})`));
          return;
        }
        const latest = this.tokens.length;
        if (latest > before) {
          clearTimeout(quietTimer);
          quietTimer = setTimeout(finish, quietMs);
        } else {
          quietTimer = setTimeout(check, 100);
        }
      };
      const finish = () => {
        cleanup();
        resolve(this.tokens.slice(before).join(''));
      };
      const cleanup = () => {
        clearTimeout(quietTimer);
      };
      check();
    });
  }

  close() {
    if (this.ws) this.ws.close();
  }
}

module.exports = { MockRelayClient };

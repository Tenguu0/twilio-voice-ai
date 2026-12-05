'use strict';

/**
 * CallWell integration tests — mock Conversation Relay, no Twilio account.
 * Run: npm test   (node --test test/)
 *
 * Env forced here: LLM_STUB=1 (canned LLM), isolated DATA_DIR per run.
 */

process.env.LLM_STUB = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { Store } = require('../lib/store');
const { stubReply } = require('../lib/llm');
const { executeTool } = require('../lib/tools');
const { createApp } = require('../server');
const { MockRelayClient } = require('./mock-relay');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'callwell-test-'));
}

async function getJson(port, p) {
  const res = await fetch(`http://127.0.0.1:${port}${p}`);
  assert.equal(res.status, 200, `GET ${p} should be 200`);
  return res.json();
}

async function startTestServer() {
  const dataDir = tmpDir();
  const store = new Store(dataDir);
  const { httpServer } = createApp({ store, twilioClient: null });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const port = httpServer.address().port;
  return { httpServer, store, port, dataDir };
}

test('store: profile + check-in round-trip', () => {
  const store = new Store(tmpDir());
  store.upsertProfile('+15550001', { name: 'Margaret', meds: ['lisinopril'], routine: 'tea at 8am' });
  assert.equal(store.getProfile('+15550001').name, 'Margaret');
  const c = store.addCheckin('+15550001', { mood: 'good', notes: 'slept well' });
  assert.equal(store.listCheckins()[0].id, c.id);
  assert.equal(store.stats().checkins, 1);
});

test('llm stub: emergency words produce a request_help TOOL line', () => {
  const reply = stubReply([{ role: 'user', content: 'I fell in the kitchen' }]);
  assert.match(reply, /^TOOL: \{"name":"request_help"/);
  const plain = stubReply([{ role: 'user', content: 'I feel great today' }]);
  assert.match(plain, /record_checkin/);
});

test('tools: request_help without Twilio logs alert, SMS marked not-sent', async () => {
  const store = new Store(tmpDir());
  const ctx = { store, caller: '+15550002', twilio: null, familySmsNumber: '+628123', fromNumber: '+1555' };
  const res = await executeTool('request_help', { reason: 'test fall' }, ctx);
  assert.equal(res.ok, true);
  assert.equal(store.listAlerts()[0].level, 'HIGH');
  assert.equal(store.listAlerts()[0].smsSent, false);
});

test('server: /health and /voice TwiML', async () => {
  const { httpServer, port } = await startTestServer();
  try {
    const health = await getJson(port, '/health');
    assert.equal(health.ok, true);
    const res = await fetch(`http://127.0.0.1:${port}/voice`);
    const xml = await res.text();
    assert.match(xml, /ConversationRelay/);
    assert.match(xml, /wss:/);
  } finally {
    httpServer.close();
  }
});

test('relay: greeting turn records a check-in', async () => {
  const { httpServer, store, port } = await startTestServer();
  const client = new MockRelayClient(`ws://127.0.0.1:${port}/relay`);
  try {
    await client.connect();
    client.setup({ from: '+15551111' });
    store.upsertProfile('+15551111', { name: 'Margaret' });
    const reply = await client.prompt('Hello, I feel great today, I slept very well.');
    assert.match(reply, /glad|well/i);
    assert.equal(store.listCheckins().length, 1);
    assert.equal(store.listCheckins()[0].mood, 'good');
  } finally {
    client.close();
    httpServer.close();
  }
});

test('relay: "I fell" triggers HIGH alert + spoken help reply', async () => {
  const { httpServer, store, port } = await startTestServer();
  const client = new MockRelayClient(`ws://127.0.0.1:${port}/relay`);
  try {
    await client.connect();
    client.setup({ from: '+15552222' });
    store.upsertProfile('+15552222', { name: 'Margaret' });
    const reply = await client.prompt('I fell in the kitchen and I need help.');
    assert.match(reply, /help is on the way|alerted/i);
    const alerts = store.listAlerts();
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].level, 'HIGH');
    assert.equal(alerts[0].smsSent, false); // no Twilio in tests
    // Dashboard API reflects the alert.
    const status = await getJson(port, '/api/status');
    assert.equal(status.alerts, 1);
  } finally {
    client.close();
    httpServer.close();
  }
});

test('relay: DTMF 1 triggers a help alert', async () => {
  const { httpServer, store, port } = await startTestServer();
  const client = new MockRelayClient(`ws://127.0.0.1:${port}/relay`);
  try {
    await client.connect();
    client.setup({ from: '+15553333' });
    const before = client.tokens.length;
    client.sendDtmf('1');
    const reply = await client.waitForReply(before);
    assert.match(reply, /Help is on the way/i);
    assert.equal(store.listAlerts().length, 1);
    assert.match(store.listAlerts()[0].reason, /DTMF/);
  } finally {
    client.close();
    httpServer.close();
  }
});

test('relay: medication talk logs the med', async () => {
  const { httpServer, store, port } = await startTestServer();
  const client = new MockRelayClient(`ws://127.0.0.1:${port}/relay`);
  try {
    await client.connect();
    client.setup({ from: '+15554444' });
    const reply = await client.prompt('Yes, I took my medication this morning.');
    assert.match(reply, /marked your medication as taken/i);
    assert.equal(store.db.medLogs.length, 1);
    assert.equal(store.db.medLogs[0].taken, true);
  } finally {
    client.close();
    httpServer.close();
  }
});

'use strict';

/**
 * CallWell LLM client — OpenAI-compatible /chat/completions with SSE streaming.
 *
 * Config (env):
 *   LLM_BASE_URL       e.g. https://bansos.gratis/v1
 *   LLM_API_KEY        bearer key (from Secure Vault; never committed)
 *   LLM_MODEL          primary model (default deepseek-v4.1-flash-1017)
 *   LLM_FALLBACK_MODEL fallback on 429/5xx (default claude-opus-5.5)
 *   LLM_STUB=1         test mode: canned responses, no network
 *
 * chat({ messages, onToken }) -> { text, model }
 * onToken(token) is called for every streamed content token.
 */

const DEFAULT_MODEL = 'deepseek-v4.1-flash-1017';
const DEFAULT_FALLBACK = 'claude-opus-5.5';

/** Canned stub replies for tests (LLM_STUB=1). No network, deterministic. */
function stubReply(messages) {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  const text = (lastUser && lastUser.content ? String(lastUser.content) : '').toLowerCase();

  if (/fell|fall|fallen|help|hurt|pain|emergency|can't get up|cant get up|chest/.test(text)) {
    return (
      'TOOL: {"name":"request_help","args":{"reason":"caller said they fell / need help"}}\n' +
      "Oh no — stay right where you are, Margaret. I've alerted your family right away and help is on the way. Can you tell me if you're hurt anywhere?"
    );
  }
  if (/medication|medicine|pill|took my|took the/.test(text)) {
    return (
      'TOOL: {"name":"log_medication","args":{"medication":"daily medication","taken":true}}\n' +
      "Wonderful, I've marked your medication as taken for today. Is there anything else you'd like me to remember?"
    );
  }
  if (/bye|goodbye|that's all|that is all|talk tomorrow/.test(text)) {
    return (
      'TOOL: {"name":"end_call_summary","args":{"summary":"Daily check-in completed, caller doing well."}}\n' +
      'It was lovely talking with you. Take care, and I will call again tomorrow at the same time. Goodbye for now.'
    );
  }
  if (/how are you|how do you feel|feeling|i feel good|i'm fine|i am fine|doing well|great today/.test(text)) {
    return (
      'TOOL: {"name":"record_checkin","args":{"mood":"good","notes":"caller reports feeling well"}}\n' +
      "I'm so glad to hear you're doing well today. Did you sleep all right last night?"
    );
  }
  return (
    'TOOL: {"name":"record_checkin","args":{"mood":"ok","notes":"routine daily check-in"}}\n' +
    "Thank you for telling me. I've noted that down. How has your day been so far?"
  );
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function streamStub(messages, onToken) {
  const reply = stubReply(messages);
  // Stream word-by-word so tests exercise the streaming path.
  const chunks = reply.split(/(?<=\s)/);
  let text = '';
  for (const chunk of chunks) {
    text += chunk;
    if (onToken) onToken(chunk);
    await sleep(1);
  }
  return { text, model: 'stub' };
}

async function streamOnce(baseUrl, apiKey, model, messages, onToken) {
  const res = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      // The relay fronted by Cloudflare can reject default fetch UAs.
      'User-Agent': 'Mozilla/5.0 (CallWell; hackathon demo)',
    },
    body: JSON.stringify({
      model,
      messages,
      stream: true,
      temperature: 0.7,
      max_tokens: 400,
    }),
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const err = new Error(`LLM ${model} HTTP ${res.status}: ${body.slice(0, 200)}`);
    err.status = res.status;
    throw err;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let text = '';
  let finishReason = null;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === '[DONE]') continue;
      let json;
      try {
        json = JSON.parse(payload);
      } catch {
        continue;
      }
      const choice = json.choices && json.choices[0];
      if (!choice) continue;
      if (choice.finish_reason) finishReason = choice.finish_reason;
      const delta = choice.delta && choice.delta.content;
      if (delta) {
        text += delta;
        if (onToken) onToken(delta);
      }
    }
  }
  return { text, model, finishReason };
}

async function chat({ messages, onToken }) {
  if (process.env.LLM_STUB === '1') {
    return streamStub(messages, onToken);
  }
  const baseUrl = process.env.LLM_BASE_URL || 'https://bansos.gratis/v1';
  const apiKey = process.env.LLM_API_KEY || '';
  const primary = process.env.LLM_MODEL || DEFAULT_MODEL;
  const fallback = process.env.LLM_FALLBACK_MODEL || DEFAULT_FALLBACK;

  if (!apiKey) {
    throw new Error('LLM_API_KEY is not set (copy .env.example to .env)');
  }

  try {
    return await streamOnce(baseUrl, apiKey, primary, messages, onToken);
  } catch (err) {
    const retryable = err.status === 429 || (err.status && err.status >= 500);
    if (retryable && fallback && fallback !== primary) {
      console.warn(`[llm] primary ${primary} failed (${err.status}); falling back to ${fallback}`);
      return await streamOnce(baseUrl, apiKey, fallback, messages, onToken);
    }
    throw err;
  }
}

module.exports = { chat, stubReply };

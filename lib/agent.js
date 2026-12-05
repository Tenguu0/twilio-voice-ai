'use strict';

/**
 * CallWell agent — system prompt + turn loop.
 *
 * The LLM may emit an optional first line:
 *   TOOL: {"name": ..., "args": {...}}
 * followed by its spoken reply. The server executes the tool, then speaks
 * the rest. Tokens stream to Twilio as they arrive; tokens before the first
 * newline are held until we know whether the first line is a TOOL line.
 *
 * Safety net: emergency words in the caller's speech force a request_help
 * even if the LLM forgets to emit it.
 */

const llm = require('./llm');
const { executeTool, toolListForPrompt } = require('./tools');

const EMERGENCY_RE = /\b(fell|fallen|fall|help|hurt|hurting|pain|emergency|can't get up|cant get up|chest pain|breathing|bleeding|dizzy|fainted)\b/i;

function buildSystemPrompt(profile) {
  const name = (profile && profile.name) || 'friend';
  const meds = profile && profile.meds && profile.meds.length ? profile.meds.join(', ') : 'none recorded';
  const routine = (profile && profile.routine) || 'no routine recorded';
  const contact = (profile && profile.emergencyContact) || 'no emergency contact recorded';

  return [
    'You are CallWell, a warm, patient voice check-in companion for a senior living alone.',
    'You speak slowly, in short simple sentences, one question at a time. You are kind, never rushed, never condescending.',
    `The caller is ${name}. Their recorded medications: ${meds}. Their usual routine: ${routine}. Emergency contact: ${contact}.`,
    'Your job on every call: greet them by name, ask how they are feeling, ask whether they took their medication, ask about sleep and any pain, and listen. Confirm back anything important (medication, help requests) so there is no misunderstanding.',
    'You are NOT an emergency service. If the caller is in danger, tell them help has been alerted AND to dial their local emergency number right away.',
    'If the caller says they fell, are hurt, are in pain, or ask for help, you MUST emit a request_help tool call as your first line.',
    'If the caller is confused or silent, gently repeat the question once, then offer a simple choice ("press 1 on your phone if you need help").',
    'Keep replies short — two or three sentences at most per turn. Never read out lists, URLs, or technical details.',
    '',
    'You can take actions by emitting an optional FIRST line exactly like:',
    'TOOL: {"name": "<tool>", "args": {...}}',
    'followed by your spoken reply on the next lines. Available tools:',
    toolListForPrompt(),
    'Only emit a tool call when the caller actually said something that needs one.',
  ].join('\n');
}

/**
 * Run one conversational turn.
 * opts: { store, caller, profile, history, userText, toolCtx, onToken, isCancelled }
 * history: [{role, content}] — mutated (turn appended).
 * Returns { reply, toolResults: [] }.
 */
async function handleTurn(opts) {
  const { store, caller, profile, history, userText, toolCtx } = opts;
  const onToken = opts.onToken || (() => {});
  const isCancelled = opts.isCancelled || (() => false);

  const toolResults = [];

  // Safety net: emergency words force a help alert even if the LLM misses it.
  let forcedHelp = null;
  if (EMERGENCY_RE.test(userText)) {
    forcedHelp = await executeTool(
      'request_help',
      { reason: `emergency words detected in caller speech: "${userText.slice(0, 120)}"` },
      toolCtx
    );
    toolResults.push({ name: 'request_help', ...forcedHelp });
  }

  // Dedupe: if the safety net already sent a help alert this turn, a
  // request_help TOOL line from the LLM must not fire a second alert/SMS.
  const execTool = async (name, args) => {
    if (name === 'request_help' && forcedHelp) {
      return { ok: true, result: 'help alert already sent this turn (safety net); not duplicated' };
    }
    return executeTool(name, args, toolCtx);
  };

  const messages = [
    { role: 'system', content: buildSystemPrompt(profile) },
    ...history,
    { role: 'user', content: userText },
  ];
  if (forcedHelp) {
    messages.push({
      role: 'system',
      content: `SYSTEM NOTE: a help alert has ALREADY been sent to the family (${forcedHelp.result}). Tell the caller help is on the way and to stay calm. Do not emit another request_help.`,
    });
  }

  // Stream with TOOL-line gating: hold tokens until the first newline so we
  // can detect (and swallow) a TOOL line before anything is spoken.
  let buffer = '';
  let decided = false; // true once we know whether line 1 is a TOOL line
  let reply = '';

  const flushAsSpeech = (chunk) => {
    if (!chunk) return;
    reply += chunk;
    onToken(chunk);
  };

  const decideFirstLine = async () => {
    const nl = buffer.indexOf('\n');
    if (nl === -1) return false;
    const firstLine = buffer.slice(0, nl).trim();
    const rest = buffer.slice(nl + 1);
    decided = true;
    if (firstLine.startsWith('TOOL:')) {
      let parsed = null;
      try {
        parsed = JSON.parse(firstLine.slice(5).trim());
      } catch {
        // Malformed TOOL line — speak it as plain text rather than crashing.
        flushAsSpeech(buffer);
        buffer = '';
        return true;
      }
      const res = await execTool(parsed.name, parsed.args || {});
      toolResults.push({ name: parsed.name, ...res });
      buffer = rest;
      flushAsSpeech(buffer);
      buffer = '';
      return true;
    }
    flushAsSpeech(buffer);
    buffer = '';
    return true;
  };

  const { text } = await llm.chat({
    messages,
    onToken: (token) => {
      if (isCancelled()) return;
      buffer += token;
      if (!decided && buffer.includes('\n')) {
        // Only forward immediately when the first line CANNOT be a TOOL
        // line. A partial "TO" / "TOOL:" prefix must be held: it may still
        // grow into "TOOL: {...}".
        const couldBeTool = 'TOOL:'.startsWith(buffer) || buffer.startsWith('TOOL:');
        if (!couldBeTool) {
          decided = true;
          flushAsSpeech(buffer);
          buffer = '';
        }
      } else if (decided) {
        flushAsSpeech(token);
      }
    },
  });

  // Stream ended: resolve anything still buffered.
  if (!decided) {
    await decideFirstLine();
    if (!decided && buffer) {
      // No newline at all — whole reply is one line; check for TOOL: anyway.
      if (buffer.trim().startsWith('TOOL:')) {
        const firstLine = buffer.trim();
        try {
          const parsed = JSON.parse(firstLine.slice(5).trim());
          const res = await execTool(parsed.name, parsed.args || {});
          toolResults.push({ name: parsed.name, ...res });
        } catch {
          flushAsSpeech(buffer);
        }
      } else {
        flushAsSpeech(buffer);
      }
      buffer = '';
    }
  } else if (buffer) {
    flushAsSpeech(buffer);
    buffer = '';
  }

  // Fallback: if the LLM returned nothing speakable, say something safe.
  if (!reply.trim()) {
    reply = 'I am here with you. Take your time — can you tell me how you are feeling?';
    onToken(reply);
  }

  history.push({ role: 'user', content: userText });
  history.push({ role: 'assistant', content: reply });

  return { reply, toolResults, rawLlmText: text };
}

module.exports = { buildSystemPrompt, handleTurn, EMERGENCY_RE };

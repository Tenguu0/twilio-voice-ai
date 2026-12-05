'use strict';

/**
 * CallWell tools — the real actions the voice agent can take.
 * The LLM emits an optional first line: TOOL: {"name": ..., "args": {...}}
 * The server executes it and the spoken reply continues.
 *
 * ctx: { store, caller, twilio (client or null), familySmsNumber, fromNumber }
 */

const TOOLS = [
  {
    name: 'record_checkin',
    description: 'Save a wellness check-in (mood, symptoms, meds taken, notes).',
    args: { mood: 'string', symptoms: 'string|null', medsTaken: 'boolean|null', notes: 'string' },
  },
  {
    name: 'request_help',
    description: 'URGENT: caller needs help. SMS the family contact + log a HIGH alert.',
    args: { reason: 'string' },
  },
  {
    name: 'schedule_callback',
    description: 'Book a callback at a given time (ISO string or plain words).',
    args: { scheduledFor: 'string', reason: 'string' },
  },
  {
    name: 'log_medication',
    description: 'Mark a medication as taken or missed.',
    args: { medication: 'string', taken: 'boolean' },
  },
  {
    name: 'end_call_summary',
    description: 'Write a one-line summary of the call for the family dashboard.',
    args: { summary: 'string' },
  },
];

function toolListForPrompt() {
  return TOOLS.map((t) => `- ${t.name}(${JSON.stringify(t.args)}): ${t.description}`).join('\n');
}

async function sendHelpSms(ctx, reason) {
  const to = ctx.familySmsNumber;
  if (!ctx.twilio || !to) {
    return { smsSent: false, smsSid: null, smsError: 'twilio-not-configured' };
  }
  try {
    const msg = await ctx.twilio.messages.create({
      from: ctx.fromNumber,
      to,
      body:
        `CallWell ALERT: ${ctx.caller} may need help (${reason}). ` +
        `Call started ${new Date().toISOString()}. This is an automated alert, not an emergency service — please check on them now.`,
    });
    return { smsSent: true, smsSid: msg.sid, smsError: null };
  } catch (err) {
    return { smsSent: false, smsSid: null, smsError: err.message };
  }
}

async function executeTool(name, args, ctx) {
  const a = args || {};
  switch (name) {
    case 'record_checkin': {
      const entry = ctx.store.addCheckin(ctx.caller, {
        mood: a.mood,
        symptoms: a.symptoms,
        medsTaken: a.medsTaken,
        notes: a.notes,
      });
      return { ok: true, result: `check-in saved (id ${entry.id})` };
    }
    case 'request_help': {
      const sms = await sendHelpSms(ctx, a.reason || 'caller asked for help');
      const alert = ctx.store.addAlert(ctx.caller, {
        level: 'HIGH',
        reason: a.reason || 'caller asked for help',
        smsSent: sms.smsSent,
        smsSid: sms.smsSid,
        smsError: sms.smsError,
      });
      return {
        ok: true,
        result: sms.smsSent
          ? `HIGH alert logged (id ${alert.id}); family SMS sent (sid ${sms.smsSid})`
          : `HIGH alert logged (id ${alert.id}); family SMS NOT sent (${sms.smsError})`,
      };
    }
    case 'schedule_callback': {
      const entry = ctx.store.addCallback(ctx.caller, {
        scheduledFor: a.scheduledFor,
        reason: a.reason,
      });
      return { ok: true, result: `callback booked (id ${entry.id}) for ${entry.scheduledFor || 'unspecified time'}` };
    }
    case 'log_medication': {
      const entry = ctx.store.addMedLog(ctx.caller, {
        medication: a.medication,
        taken: a.taken,
      });
      return { ok: true, result: `medication logged (id ${entry.id}): ${entry.medication} taken=${entry.taken}` };
    }
    case 'end_call_summary': {
      const entry = ctx.store.addSummary(ctx.caller, a.summary || '');
      return { ok: true, result: `call summary saved (id ${entry.id})` };
    }
    default:
      return { ok: false, result: `unknown tool: ${name}` };
  }
}

module.exports = { TOOLS, toolListForPrompt, executeTool };

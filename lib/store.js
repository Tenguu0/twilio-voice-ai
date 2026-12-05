'use strict';

/**
 * CallWell JSON store — profiles, check-ins, alerts, callbacks, med logs.
 * Single-process, synchronous file writes (temp file + rename = atomic-ish).
 * Data lives under DATA_DIR (default ./data). Never committed (.gitignore).
 */

const fs = require('fs');
const path = require('path');

function emptyDb() {
  return {
    profiles: {}, // phone -> { name, meds: [], routine, emergencyContact, notes }
    checkins: [], // { id, caller, at, mood, symptoms, medsTaken, notes }
    medLogs: [], // { id, caller, at, medication, taken }
    alerts: [], // { id, caller, at, level, reason, smsSent, smsSid, smsError }
    callbacks: [], // { id, caller, at, scheduledFor, reason, done }
    summaries: [], // { id, caller, at, summary }
  };
}

function newId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

class Store {
  constructor(dataDir) {
    this.dir = dataDir || process.env.DATA_DIR || path.join(__dirname, '..', 'data');
    this.file = path.join(this.dir, 'callwell.json');
    this.db = emptyDb();
    this.load();
  }

  load() {
    try {
      if (fs.existsSync(this.file)) {
        const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        this.db = { ...emptyDb(), ...raw };
      }
    } catch (err) {
      console.error(`[store] failed to load ${this.file}: ${err.message} — starting empty`);
      this.db = emptyDb();
    }
  }

  save() {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.db, null, 2));
    fs.renameSync(tmp, this.file);
  }

  // --- profiles ---
  getProfile(phone) {
    return this.db.profiles[phone] || null;
  }

  upsertProfile(phone, patch) {
    const existing = this.db.profiles[phone] || { phone, meds: [] };
    this.db.profiles[phone] = { ...existing, ...patch, phone };
    this.save();
    return this.db.profiles[phone];
  }

  // --- check-ins ---
  addCheckin(caller, data) {
    const entry = {
      id: newId(),
      caller,
      at: new Date().toISOString(),
      mood: data.mood || null,
      symptoms: data.symptoms || null,
      medsTaken: data.medsTaken || null,
      notes: data.notes || null,
    };
    this.db.checkins.unshift(entry);
    this.save();
    return entry;
  }

  // --- med logs ---
  addMedLog(caller, data) {
    const entry = {
      id: newId(),
      caller,
      at: new Date().toISOString(),
      medication: data.medication || 'unknown',
      taken: !!data.taken,
    };
    this.db.medLogs.unshift(entry);
    this.save();
    return entry;
  }

  // --- alerts ---
  addAlert(caller, data) {
    const entry = {
      id: newId(),
      caller,
      at: new Date().toISOString(),
      level: data.level || 'HIGH',
      reason: data.reason || '',
      smsSent: !!data.smsSent,
      smsSid: data.smsSid || null,
      smsError: data.smsError || null,
    };
    this.db.alerts.unshift(entry);
    this.save();
    return entry;
  }

  // --- callbacks ---
  addCallback(caller, data) {
    const entry = {
      id: newId(),
      caller,
      at: new Date().toISOString(),
      scheduledFor: data.scheduledFor || null,
      reason: data.reason || '',
      done: false,
    };
    this.db.callbacks.unshift(entry);
    this.save();
    return entry;
  }

  // --- summaries ---
  addSummary(caller, summary) {
    const entry = { id: newId(), caller, at: new Date().toISOString(), summary };
    this.db.summaries.unshift(entry);
    this.save();
    return entry;
  }

  // --- reads for dashboard / API ---
  listCheckins(limit = 20) {
    return this.db.checkins.slice(0, limit);
  }

  listAlerts(limit = 20) {
    return this.db.alerts.slice(0, limit);
  }

  listCallbacks(limit = 20) {
    return this.db.callbacks.slice(0, limit);
  }

  listSummaries(limit = 20) {
    return this.db.summaries.slice(0, limit);
  }

  stats() {
    return {
      profiles: Object.keys(this.db.profiles).length,
      checkins: this.db.checkins.length,
      alerts: this.db.alerts.length,
      callbacks: this.db.callbacks.length,
    };
  }
}

module.exports = { Store, newId };

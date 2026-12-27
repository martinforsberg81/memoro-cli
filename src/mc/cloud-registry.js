/**
 * The sessions in the cloud this server answers, one record each under `~/mc/runner/cloud/<id>.json`.
 *
 * A session proves which one it is with a ticket: made here, given in its prompt, kept here only as a hash, and worth
 * nothing once the record has ended. What the session may change is its record's goal, never something it names itself.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { writeJsonAtomic } from './atomic-write.js';
import { runnerDir } from './paths.js';

export const sha256 = (value) => createHash('sha256').update(value).digest('hex');
export const sameHash = (a, b) => {
  const [x, y] = [Buffer.from(String(a)), Buffer.from(String(b))];
  return x.length === y.length && timingSafeEqual(x, y);
};
const ID = /^[a-f0-9]{16}$/u;

export const cloudDir = (env = process.env) => join(runnerDir(env), 'cloud');
const recordPath = (id, env) => join(cloudDir(env), `${id}.json`);

/** A new record and the ticket for it; the ticket is returned once and never written. */
export function createCloudSession(fields, { env = process.env, now = new Date() } = {}) {
  const id = randomBytes(8).toString('hex');
  const secret = randomBytes(32).toString('hex');
  const record = { id, ticket_sha256: sha256(secret), state: 'waiting', created: now.toISOString(), seen: null, ended: null, reason: null, cloud_session: null, url: null, runs: 0, watched: now.toISOString(), ...fields };
  mkdirSync(cloudDir(env), { recursive: true });
  writeJsonAtomic(recordPath(id, env), record);
  return { record, ticket: `${id}.${secret}` };
}

export function readCloudSession(id, env = process.env) {
  if (!ID.test(id ?? '')) return null;
  try { return JSON.parse(readFileSync(recordPath(id, env), 'utf8')); } catch { return null; }
}

export function updateCloudSession(id, change, env = process.env) {
  const record = readCloudSession(id, env);
  if (!record) return null;
  const next = { ...record, ...(typeof change === 'function' ? change(record) : change) };
  writeJsonAtomic(recordPath(id, env), next);
  return next;
}

/** Ends a session; the first reason stands. */
export const endCloudSession = (id, reason, env = process.env, now = new Date()) =>
  updateCloudSession(id, (record) => (record.state === 'ended' ? {} : { state: 'ended', ended: now.toISOString(), reason }), env);

/** How long a ticket holds after the runner's child last said it waits for the session: a child that was killed ends it. */
export const WATCHED_MS = 5 * 60_000;

/** The record a ticket opens, or null: an unknown, wrong, ended or unwatched one answers the same. */
export function sessionOfTicket(ticket, env = process.env, now = Date.now()) {
  const [id, secret, more] = String(ticket ?? '').split('.');
  const record = more === undefined && secret ? readCloudSession(id, env) : null;
  return record && record.state !== 'ended' && now - Date.parse(record.watched) < WATCHED_MS && sameHash(record.ticket_sha256, sha256(secret)) ? record : null;
}

export function listCloudSessions(env = process.env) {
  let names = [];
  try { names = readdirSync(cloudDir(env)); } catch { return []; }
  return names.filter((name) => name.endsWith('.json')).map((name) => readCloudSession(name.slice(0, -5), env)).filter(Boolean)
    .sort((a, b) => String(a.created).localeCompare(String(b.created)));
}

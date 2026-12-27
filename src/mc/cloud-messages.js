/**
 * What sessions in the cloud have said to the desk, and what the desk answered: one file each in `~/mc/martin/messages/`.
 * A message is a session's words, not an instruction: the desk reads it and decides.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { writeJsonAtomic } from './atomic-write.js';
import { martinDir } from './paths.js';

export const MESSAGE_MAX = 8000;
const messagesDir = (env) => join(martinDir(env), 'messages');
const ID = /^[0-9TZ]{16}-[a-f0-9]{6}$/u;

export function addDeskMessage({ session, text, now = new Date(), env = process.env }) {
  if (typeof text !== 'string' || !text.trim() || text.length > MESSAGE_MAX) return null;
  const id = `${now.toISOString().replace(/[-:]|\.\d+/gu, '')}-${randomBytes(3).toString('hex')}`;
  const message = { id, at: now.toISOString(), session: session.id, goal: session.goal, role: session.role, cloud_session: session.cloud_session, url: session.url, text: text.trim(), answered: null, answer: null };
  mkdirSync(messagesDir(env), { recursive: true });
  writeJsonAtomic(join(messagesDir(env), `${id}.json`), message);
  return message;
}

export function readDeskMessage(id, env = process.env) {
  if (!ID.test(id ?? '')) return null;
  try { return JSON.parse(readFileSync(join(messagesDir(env), `${id}.json`), 'utf8')); } catch { return null; }
}

export function listDeskMessages({ all = false, env = process.env } = {}) {
  let names = [];
  try { names = readdirSync(messagesDir(env)); } catch { return []; }
  return names.sort().map((name) => readDeskMessage(name.replace(/\.json$/u, ''), env)).filter((message) => message && (all || !message.answered));
}

export function answerDeskMessage(id, answer, { env = process.env, now = new Date() } = {}) {
  const message = readDeskMessage(id, env);
  if (!message) return null;
  const next = { ...message, answered: now.toISOString(), answer };
  writeJsonAtomic(join(messagesDir(env), `${id}.json`), next);
  return next;
}

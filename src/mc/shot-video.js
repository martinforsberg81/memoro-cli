import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { ACTING_FLAGS, THEMES, parseActions, parseViewport } from './shot.js';

const nonEmpty = (value) => typeof value === 'string' && value.trim() !== '';
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const oneLine = (text) => String(text).replace(/\s*[\r\n]+\s*/gu, ' ');

/** A scene may navigate within the app, not to another origin or a sign-in route. */
function isAppPath(value) {
  if (typeof value !== 'string' || !/^\/app(?:[/?#]|$)/u.test(value)) return false;
  const { pathname } = new URL(value, 'https://shot.invalid');
  return /^\/app(?:\/|$)/u.test(pathname);
}

/** Check each flag/value pair before passing it to the shared acting parser. */
export function readVideo(file, declaration, options) {
  const fail = (error) => ({ ok: false, error: oneLine(`${file}: ${error}`) });
  let doc;
  try {
    doc = JSON.parse((options.deps.readFileSync || readFileSync)(resolve(options.cwd, file), 'utf8'));
  } catch (error) {
    return fail(error instanceof SyntaxError ? 'not valid JSON' : `cannot read the scene file (${error.code ?? 'read failed'})`);
  }
  if (!isObject(doc) || !Array.isArray(doc.scenes) || !doc.scenes.length) return fail('scenes must be a non-empty list');
  if (doc.viewport !== undefined && !nonEmpty(doc.viewport)) return fail('viewport must be a name or size');
  const viewport = parseViewport(doc.viewport ?? '1920x1080', declaration);
  if (!viewport.ok) return fail(viewport.error);
  const { width, height, dpr = 1 } = typeof viewport.viewport === 'string'
    ? declaration.viewports[viewport.viewport] : viewport.viewport;
  if (![width, height].every(Number.isSafeInteger) || !Number.isFinite(dpr)) return fail('viewport size is out of range');
  const theme = doc.theme === undefined ? 'light' : doc.theme;
  if (!THEMES.includes(theme)) return fail('theme must be light or dark');
  if (doc.locale !== undefined && !nonEmpty(doc.locale)) return fail('locale must be a non-empty string');

  const scenes = [];
  for (const [index, scene] of doc.scenes.entries()) {
    const at = `scene ${index + 1}`;
    if (!isObject(scene) || !nonEmpty(scene.caption)) return fail(`${at}: caption must be a non-empty string`);
    if (!Array.isArray(scene.steps)) return fail(`${at}: steps must be a list`);
    if (scene.goto !== undefined && !isAppPath(scene.goto)) return fail(`${at}: goto must be a path under /app`);
    if (scene.visible !== undefined && !nonEmpty(scene.visible)) return fail(`${at}: visible must be a non-empty selector`);
    const hold = scene.hold === undefined ? 2 : scene.hold;
    if (typeof hold !== 'number' || !(hold >= 0 && hold <= 30)) return fail(`${at}: hold must be 0 to 30 seconds`);

    const actions = [];
    for (let i = 0; i < scene.steps.length; i += 2) {
      const step = `${at}, step ${actions.length + 1}`;
      const flag = scene.steps[i];
      const value = scene.steps[i + 1];
      if (!ACTING_FLAGS.includes(flag)) {
        const word = typeof flag === 'string' && /^\S+$/u.test(flag) ? flag : JSON.stringify(flag);
        return fail(`${step}: ${word} is not an acting flag`);
      }
      if (!nonEmpty(value) || value.startsWith('--')) return fail(`${step}: ${flag} needs a value`);
      const parsed = parseActions([flag, value], options);
      if (!parsed.ok) return fail(`${step}: ${parsed.error}`);
      const [action] = parsed.actions;
      if (action.kind === 'long-press' && (!Number.isSafeInteger(action.ms) || action.ms <= 0)) {
        return fail(`${step}: ${flag} needs a positive duration`);
      }
      if (action.kind === 'eval' && !nonEmpty(action.script)) return fail(`${step}: ${flag} needs a non-empty script`);
      actions.push(action);
    }
    scenes.push({ caption: scene.caption, actions, hold, ...(scene.goto !== undefined ? { goto: scene.goto } : {}),
      ...(scene.visible !== undefined ? { visible: scene.visible } : {}) });
  }
  return { ok: true, scenes, viewport, width, height, theme, locale: doc.locale ?? null };
}

export function answerVideo(ran, { request, video, stdout, stderr, scrub }) {
  const { result } = ran;
  if (!ran.ok || !result?.ok || (ran.status != null && ran.status !== 0)) {
    stderr.write(`mc: ${oneLine(scrub(ran.error || result?.error || 'the video failed'))}\n`);
    if (result?.code === 'not-signed-in' && request.account === 'me') stderr.write('mc shot login prod\n');
    return 1;
  }
  if (result.mode !== 'video' || result.file !== request.out || !Array.isArray(result.scenes)
    || result.scenes.length !== request.scenes.length
    || !result.scenes.every((scene, index) => scene?.caption === request.scenes[index].caption
      && Number.isFinite(scene.start) && Number.isFinite(scene.end) && scene.end >= scene.start
      && (index === 0 ? scene.start === 0 : scene.start >= result.scenes[index - 1].end))) {
    stderr.write('mc: the capture script did not return the requested video and scene times\n');
    return 1;
  }
  const seconds = Math.round(result.scenes.at(-1).end);
  const duration = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  stdout.write(`${result.file}\n`);
  stderr.write(`mc: video — ${video.width}×${video.height}, ${duration}, ${result.scenes.length} scenes\n`);
  return 0;
}

import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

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

function minuteTime(seconds) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function srtTime(seconds) {
  const ms = Math.round(seconds * 1000);
  const hms = [Math.floor(ms / 3_600_000), Math.floor(ms / 60_000) % 60, Math.floor(ms / 1000) % 60];
  return `${hms.map((part) => String(part).padStart(2, '0')).join(':')},${String(ms % 1000).padStart(3, '0')}`;
}

function writeCaptions(out, scenes) {
  const stem = out.slice(0, -4);
  const captions = scenes.map((scene) => oneLine(scene.caption).trim());
  const chapters = scenes.map(({ start }, index) => `${minuteTime(Math.floor(start))} ${captions[index]}\n`);
  const srt = scenes.map(({ start, end }, index) => (
    `${index + 1}\n${srtTime(start)} --> ${srtTime(end)}\n${captions[index]}\n`
  )).join('\n');
  writeFileSync(`${stem}.chapters.txt`, chapters.join(''));
  writeFileSync(`${stem}.srt`, srt);
  return srt;
}

// SRT uses libass's 288-line script space: 9.6 units scale to 36 px at 1080 lines.
const CAPTION_FILTER = "drawbox=x=0:y=ih-ih/10:w=iw:h=ih/10:color=black@0.6:t=fill,"
  + "subtitles=captions.srt:force_style='Alignment=2,FontSize=9.6,PrimaryColour=&H00FFFFFF,Outline=0,Shadow=0,MarginV=6'";

function makeMp4(webm, out, srt, { seconds, env, spawn = spawnSync }) {
  // Only rename a finished encode into place. A fixed local subtitle name
  // also keeps the caller's path out of ffmpeg's filter expression.
  const dir = mkdtempSync(join(dirname(out), '.shot-video-'));
  try {
    const args = ['-loglevel', 'error', '-nostdin'];
    // Playwright starts recording before app readiness and closes the context
    // at the last scene's end. Keep the scene span, not the readiness lead-in.
    if (seconds > 0) args.push('-sseof', `-${Math.max(seconds, 0.001).toFixed(3)}`);
    args.push('-i', webm, '-an');
    if (srt !== null) {
      writeFileSync(join(dir, 'captions.srt'), srt);
      args.push('-vf', CAPTION_FILTER);
    }
    args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', 'faststart', 'video.mp4');
    const encoded = spawn('ffmpeg', args, { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'] });
    if (encoded.error?.code === 'ENOENT') return 'ffmpeg is needed to make the MP4';
    if (encoded.status !== 0 || encoded.error) {
      const detail = encoded.error?.message || encoded.stderr?.trim() || (encoded.signal ?? `exit ${encoded.status}`);
      return `ffmpeg could not make the MP4: ${detail}`;
    }
    renameSync(join(dir, 'video.mp4'), out);
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function answerVideo(ran, { request, out, video, burn, stdout, stderr, scrub, env, deps }) {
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
  let error;
  const seconds = result.scenes.at(-1).end;
  try {
    const srt = writeCaptions(out, result.scenes);
    error = makeMp4(result.file, out, burn ? srt : null, { seconds, env, spawn: deps.spawnSync });
    if (!error) rmSync(result.file, { force: true });
  } catch (failure) {
    error = `could not finish the video: ${failure.message}`;
  }
  if (error) {
    stderr.write(`mc: ${oneLine(scrub(error))} — the WebM is kept at ${result.file}\n`);
    return 1;
  }
  const duration = minuteTime(Math.round(seconds));
  stdout.write(`${out}\n`);
  stderr.write(`mc: video — ${video.width}×${video.height}, ${duration}, ${result.scenes.length} scenes\n`);
  return 0;
}

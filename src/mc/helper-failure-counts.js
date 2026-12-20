/** The eye's daily window counts, kept apart from cumulative fingerprints. */
const dayMs = 86_400_000;
const count = (value) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new Error('invalid count');
  return value;
};
const code = (value, shape = /^[A-Za-z][A-Za-z0-9_.:/-]{0,79}$/u) => {
  if (typeof value !== 'string' || !shape.test(value) || /usr_|anon_|ent_|acct_|@|\d{4,}/iu.test(value)) throw new Error('invalid code');
  return value;
};

function read(raw, parse) {
  if (!raw?.ok) return { error: raw?.error || 'not read', rows: [], counts: [] };
  try {
    if (raw.json?.ok !== true) throw new Error('not a counts response');
    return parse(raw.json);
  } catch {
    return { error: 'invalid counts response', rows: [], counts: [] };
  }
}

function add(map, key, n) {
  map.set(key, (map.get(key) || 0) + n);
}

export function failureCounts({ codesRaw, analyticsRaw, signinRaw } = {}) {
  const codes = read(codesRaw, (body) => {
    if (body.hours !== 24 || !Array.isArray(body.codes) || typeof body.truncated !== 'boolean') throw new Error('invalid codes');
    const rows = body.codes.map((row) => ({
      code: code(row.code), occurrences: count(row.occurrences), accounts: count(row.accounts),
      sinceRelease: row.sinceRelease === null ? null : codeRelease(row.sinceRelease),
    }));
    return { rows, truncated: body.truncated, counts: rows.map((row) => ({
      key: row.code, count: row.occurrences, line: `${row.occurrences}× error code ${row.code} (${row.accounts} accounts)`,
    })) };
  });
  const analytics = read(analyticsRaw, (body) => {
    if (body.days !== 1 || !Array.isArray(body.http5xx)) throw new Error('invalid 5xx counts');
    const groups = new Map();
    const rows = body.http5xx.map((row) => {
      const routeClass = code(row.routeClass, /^[a-z][a-z.-]{0,47}$/u);
      const status = row.status;
      if (!Number.isInteger(status) || status < 500 || status > 599) throw new Error('invalid status');
      const detail = { routeClass, status, code: code(row.code, /^[A-Za-z][A-Za-z0-9_.-]{0,47}$/u), count: count(row.count) };
      if (!groups.has(routeClass)) groups.set(routeClass, []);
      groups.get(routeClass).push(detail);
      return detail;
    });
    const notDone = body.assistantNotDone;
    const outcomes = ['partial', 'recoverable_error', 'uncertain', 'terminal_error'];
    const assistant = [...outcomes.map((outcome) => ({ outcome, count: count(notDone.outcomes[outcome]) })),
      { outcome: 'unfounded_claims', count: count(notDone.unfoundedClaims) }];
    const counts = [...groups].map(([routeClass, details]) => {
      const total = details.reduce((sum, row) => sum + row.count, 0);
      return { key: `http_5xx:${routeClass}`, count: total, operational: true,
        line: `${total}× 5xx ${routeClass} — ${details.map((row) => `${row.status}/${row.code}: ${row.count}`).join(', ')}` };
    });
    counts.push(...assistant.map((row) => ({
      key: `assistant_not_done:${row.outcome}`, count: row.count,
      line: `${row.count}× assistant not done: ${row.outcome}`,
    })));
    return { rows, assistant, counts };
  });
  // The CLI can land before the Worker deploy. A reply without this series
  // is unread, not a measured zero (and not a baseline for its later trend).
  const clientErrors = read(analyticsRaw, (body) => {
    if (body.days !== 1 || !Array.isArray(body.clientErrors)) throw new Error('invalid client error counts');
    const slug = (value) => code(value, /^[a-z][a-z-]{0,39}$/u);
    const rows = body.clientErrors.map((row) => {
      const platform = row.platform;
      if (!['ios', 'android', 'web', 'other'].includes(platform)) throw new Error('invalid client platform');
      return { area: slug(row.area), step: slug(row.step),
        errorName: code(row.errorName, /^(?:[A-Za-z]{1,30}Error|Error|other)$/u), platform, count: count(row.count) };
    });
    return { rows, counts: rows.map(({ area, step, errorName, platform, count }) => ({
      key: `client_error:${area}:${step}:${errorName}:${platform}`, count,
      line: `${count}× client errors: ${area}/${step} — ${errorName} (${platform})`,
    })) };
  });
  const signin = read(signinRaw, (body) => {
    // The existing funnel also counts starts and successes. Do not retain or
    // use those, nor read the per-day or provider/usage breakdown.
    if (body.days !== 1) throw new Error('invalid sign-in window');
    const groups = new Map();
    const failures = body.totals.failuresByStageAndReason;
    if (!failures || typeof failures !== 'object' || Array.isArray(failures)) throw new Error('invalid sign-in counts');
    for (const [key, value] of Object.entries(failures)) {
      const [stage, reason, ...rest] = key.split(':');
      if (rest.length || !['authorize', 'callback', 'native-start', 'native-callback', 'native-complete', 'form-post', 'activation'].includes(stage)) throw new Error('invalid sign-in stage');
      code(reason);
      add(groups, stage, count(value));
    }
    // The client stage's failure reports are separate in the funnel answer:
    // they are not included in its server-side failed total.
    const client = body.totals.clientReportsByReason;
    if (!client || typeof client !== 'object' || Array.isArray(client)) throw new Error('invalid client reports');
    for (const [reason, value] of Object.entries(client)) {
      code(reason);
      add(groups, 'client', count(value));
    }
    const rows = [...groups].map(([stage, count]) => ({ stage, count }));
    return { rows, counts: rows.map((row) => ({
      key: `signin:${row.stage}`, count: row.count, line: `${row.count}× sign-in failures: ${row.stage}`,
    })) };
  });
  return { codes, analytics, clientErrors, signin };
}

function codeRelease(value) {
  if (typeof value !== 'string' || !/^[0-9a-f][0-9a-f-]{7,63}$/iu.test(value)) throw new Error('invalid release');
  return value;
}

/** State records successful daily windows (an absent key then means zero).
 * Truncated error-code totals are lower bounds, never a comparison baseline. */
export function failureCountState(sources) {
  return new Map(Object.entries(sources).filter(([, source]) => !source.error && !source.truncated)
    .map(([source, { counts }]) => [source, new Map(counts.map((row) => [row.key, row.count]))]));
}

/** Unlike fingerprints these are independent 24-hour totals, not counters. */
export function failureCountSignals({ sources, history, now, threshold, repo }) {
  const today = Date.parse(now.toISOString().slice(0, 10));
  return Object.entries(sources).flatMap(([source, data]) => {
    const past = history.filter((digest) => {
      const age = (today - Date.parse(digest.day)) / dayMs;
      return age >= 1 && age <= 7 && digest.state.windowCounts?.has(source);
    }).map((digest) => digest.state.windowCounts.get(source));
    return data.counts.filter((row) => row.count > 0).map((row) => {
      const mean = past.length ? past.reduce((sum, snapshot) => sum + (snapshot.get(row.key) || 0), 0) / past.length : 0;
      const trend = !past.length ? 'new' : row.count >= threshold && row.count >= 2 * mean ? 'rising' : 'standing';
      const critical = Boolean(row.operational && trend === 'rising' && row.count >= threshold);
      return {
        repo, kind: source === 'codes' ? 'error-code' : source === 'clientErrors' ? 'client-error' : 'analytics', key: row.key,
        count: row.count, trend, increase: row.count - mean, line: row.line,
        critical, criticalReason: critical ? `rising, ${row.count} in 24 h (prior mean ${Number(mean.toFixed(2))})` : null,
      };
    });
  });
}

export function renderFailureCounts({ codes, analytics, clientErrors, signin }) {
  const out = ['## Error codes', ''];
  if (codes.error) out.push(`_could not read: ${codes.error}_`);
  else {
    if (codes.truncated) out.push('_Log page truncated; counts are lower bounds._', '');
    out.push('| code | occurrences | accounts | since release |', '|---|---|---|---|');
    for (const row of codes.rows) out.push(`| \`${row.code}\` | ${row.occurrences} | ${row.accounts} | ${row.sinceRelease ?? '—'} |`);
    if (!codes.rows.length) out.push('', '_no error codes in the window_');
  }
  out.push('', '## Failure analytics', '');
  if (analytics.error) out.push(`\`/admin/analytics/counts\`: _could not read: ${analytics.error}_`);
  else {
    out.push('| route class | status | code | 5xx answers |', '|---|---|---|---|');
    for (const row of analytics.rows) out.push(`| ${row.routeClass} | ${row.status} | ${row.code} | ${row.count} |`);
    if (!analytics.rows.length) out.push('', '_no 5xx answers in the window_');
    out.push('', '| assistant not-done outcome | count |', '|---|---|');
    for (const row of analytics.assistant) out.push(`| ${row.outcome} | ${row.count} |`);
  }
  out.push('');
  if (clientErrors.error) {
    if (clientErrors.error !== analytics.error) out.push(`Client errors: _could not read: ${clientErrors.error}_`);
  } else {
    out.push('| client area | step | error name | platform | count |', '|---|---|---|---|---|');
    for (const row of clientErrors.rows) out.push(`| ${row.area} | ${row.step} | ${row.errorName} | ${row.platform} | ${row.count} |`);
    if (!clientErrors.rows.length) out.push('', '_no client errors in the window_');
  }
  out.push('');
  if (signin.error) out.push(`\`/admin/security/signin-funnel\`: _could not read: ${signin.error}_`);
  else {
    out.push('| sign-in stage | failures |', '|---|---|');
    for (const row of signin.rows) out.push(`| ${row.stage} | ${row.count} |`);
    if (!signin.rows.length) out.push('', '_no sign-in failures in the window_');
  }
  return [...out, ''];
}

// The only personal and automation reads of the new operator totals door.
// This client presents the server's aggregate projection; it never calls the
// web's account routes or calculates a new measure.
import { bodyText } from './admin-response.js';
const TOTAL_SOURCES = Object.freeze({
  overview: ['users', 'income', 'operations', 'security', 'infrastructure', 'processing', 'emailActions', 'claims', 'identity', 'costSummary', 'reconciliation', 'estimateQuality', 'improve'],
  users: ['users', 'roles', 'specialAccounts', 'usage'],
  finance: ['income', 'costSummary', 'daily', 'monthly', 'byProvider', 'byService', 'byOperation', 'consumers', 'vendors', 'externalApi', 'cloudflare', 'reconciliation', 'estimateQuality', 'metering', 'verification', 'creditUsage'],
  operations: ['operations', 'errors', 'errorCodes', 'health', 'infrastructure', 'sandbox', 'processing', 'emailActions', 'claims', 'identity', 'aiRuntime', 'improve'],
  security: ['security'],
});
export const TOTAL_AREAS = Object.freeze(Object.keys(TOTAL_SOURCES));
const ROOT = 'https://meetmemoro.app/api/admin/operator/';
const money = entry => {
  try {
    const format = new Intl.NumberFormat('en-US', { style: 'currency', currency: entry.currency, currencyDisplay: 'code' });
    return format.format(entry.minor / 10 ** format.resolvedOptions().maximumFractionDigits);
  } catch { return 'not known'; }
};
const quantity = value => typeof value === 'number' && Number.isFinite(value) ? new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 }).format(value) : 'not known';
const scalar = value => value == null ? 'not known' : typeof value === 'number' ? quantity(value) : typeof value === 'boolean' ? (value ? 'yes' : 'no') : String(value);
const title = key => key.replaceAll('_', ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
const primitive = value => value === null || typeof value !== 'object';
function formatGross(period) {
  if (!period || !Array.isArray(period.gross) || !Number.isSafeInteger(period.unknown)) return 'not known';
  const values = period.gross.map(money);
  if (period.unknown) values.push(`${quantity(period.unknown)} payments with amount not known`);
  if (!values.length) return period.transactions === 0 ? 'no recorded payments' : 'not known';
  return values.join(' + ');
}
function printObject(value, write, indent = '  ') {
  if (primitive(value)) { write(`${indent}${scalar(value)}\n`); return; }
  if (Array.isArray(value)) {
    if (!value.length) { write(`${indent}none reported\n`); return; }
    for (const row of value) {
      if (row && typeof row === 'object' && !Array.isArray(row) && Object.values(row).every(primitive)) {
        write(`${indent}${Object.entries(row).map(([field, val]) => `${title(field)}: ${scalar(val)}`).join('   ')}\n`);
      } else printObject(row, write, indent);
    }
    return;
  }
  for (const [field, val] of Object.entries(value)) {
    if (field === 'gross' && Array.isArray(val)) { write(`${indent}gross: ${formatGross(value)}\n`); continue; }
    if (primitive(val)) write(`${indent}${title(field)}: ${scalar(val)}\n`);
    else { write(`${indent}${title(field)}:\n`); printObject(val, write, indent + '  '); }
  }
}
function statusLine(source) {
  if (source.missing?.length) return `${source.title}: not known: ${source.missing.join(', ')}`;
  return `${source.title}: ${source.status === 'partial' ? 'partial answer' : 'no answer'}, not known`;
}
function printOverview(body, stdout) {
  const write = value => stdout.write(value);
  const s = body.sources;
  write(`MEMORO ADMIN   ${body.asOf.slice(0, 16).replace('T', ' ')} UTC\n\nNEEDS YOU\n`);
  const failed = Object.values(s).filter(source => !['available', 'quiet'].includes(source.status));
  const actionables = [...body.attention].sort((a, b) => Number(b.level === 'action') - Number(a.level === 'action'));
  for (const item of actionables) {
    const next = item.task && /^[A-Za-z0-9_.-]+$/.test(item.task) ? `mc admin nightly rerun ${item.task}` : `mc admin ${item.area}`;
    write(`  ${item.area[0].toUpperCase() + item.area.slice(1)}  ${item.title}  → ${next}\n`);
    if (item.evidence?.length) write(`    ${item.evidence.map(row => `${row.label}: ${scalar(row.value)}`).join(' · ')}\n`);
  }
  for (const source of failed) write(`  ${statusLine(source)}\n`);
  if (!actionables.length && !failed.length) write('  Nothing needs attention.\n');
  write(`\n${failed.length ? 'AT A GLANCE' : 'OTHERWISE QUIET'}\n`);
  const users = s.users?.data;
  write(`  Users       ${quantity(users?.currentTotal)} (${quantity(users?.activeYesterday)} active yesterday, UTC; ${quantity(users?.activeLastSevenDays)} in trailing 7 days)\n`);
  const income = s.income?.data?.summary?.windows;
  write(`  Income yesterday  ${formatGross(income?.yesterday)}   Income 7d  ${formatGross(income?.last7d)}\n`);
  if (s.security?.status === 'available' && !actionables.some(item => item.area === 'security')) write('  Security    nothing unusual\n');
  else write(`  Security    ${s.security?.status === 'available' ? 'see attention above' : 'not known'}\n`);
}
const safeString = value => typeof value === 'string' && !/[\u0000-\u001f\u007f-\u009f]/u.test(value);
function safeData(value, depth = 0) {
  if (depth > 12) return false;
  if (value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value) || safeString(value)) return true;
  return value && typeof value === 'object' && Object.entries(value).every(([key, entry]) => safeString(key) && safeData(entry, depth + 1));
}
function envelope(body, area) {
  if (body?.ok !== true || body.area !== area || !safeString(body.asOf) || !Number.isFinite(Date.parse(body.asOf)) ||
      !Array.isArray(body.attention) || !body.sources || typeof body.sources !== 'object' || Array.isArray(body.sources)) return null;
  const attention = body.attention.filter(item => ['action', 'watch', 'unknown'].includes(item?.level) && TOTAL_AREAS.includes(item.area) &&
    safeString(item.title) && (item.task == null || safeString(item.task)) && Array.isArray(item.evidence) &&
    item.evidence.every(row => safeString(row.label) && primitive(row.value) && safeData(row.value)));
  const sources = Object.fromEntries(TOTAL_SOURCES[area].map(name => {
    const source = body.sources[name];
    if (!source || !safeString(source.title) || !['available', 'partial', 'unavailable', 'quiet'].includes(source.status) || !Object.hasOwn(source, 'data') || !safeData(source.data) ||
      (source.status === 'available' && source.data === null) || (source.status === 'quiet' && !['claims', 'identity', 'improve'].includes(name))) {
      return [name, { title: title(name), status: 'unavailable', data: null }];
    }
    return [name, { title: source.title, status: source.status, data: ['quiet', 'unavailable'].includes(source.status) ? null : source.data,
      ...(source.status === 'partial' && Array.isArray(source.missing) && source.missing.length && source.missing.every(safeString) ? { missing: source.missing } : {}) }];
  }));
  return { ok: true, area, asOf: body.asOf, sources, attention: attention.map(({ level, title, area, task, evidence }) => ({ level, title, area, ...(task ? { task } : {}), evidence })),
    partial: body.partial !== false || attention.length !== body.attention.length || Object.values(sources).some(s => !['available', 'quiet'].includes(s.status)) };
}
export async function collectTotals(area, token, { json = false, fetch: fetcher = fetch, stdout = process.stdout, stderr = process.stderr } = {}) {
  if (!TOTAL_AREAS.includes(area)) return 2;
  if (!token) { stderr.write('mc: no credential for this totals read\n'); return 2; }
  let response, body;
  try {
    response = await fetcher(ROOT + area, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(20_000), headers: { Authorization: `Bearer ${token}`, 'Cache-Control': 'no-store' } });
    body = JSON.parse(await bodyText(response));
  } catch { stderr.write(`mc: ${area} source did not answer, not known\n`); return 1; }
  if (!response.ok) {
    const hint = {
      sign_in_expired: ' — mc admin login', personal_sign_in_required: ' — mc admin login',
      totals_key_required: ' — totals key not accepted',
      phone_not_set_up: ' — mc admin setup-value, then mc admin setup-phone',
      locked: ' — the door is locked for fifteen minutes after five wrong codes',
      audit_record_required: ' — the audit could not be written; repair audit storage before retrying',
    };
    const explanation = Object.hasOwn(hint, body?.error) ? hint[body.error] : '';
    stderr.write(`mc: ${area} unavailable (HTTP ${response.status})${explanation}\n`);
    return response.status === 401 || response.status === 403 ? 2 : 1;
  }
  body = envelope(body, area);
  if (!body) { stderr.write(`mc: ${area} source returned an incomplete answer, not known\n`); return 1; }
  if (json) stdout.write(`${JSON.stringify(body, null, 2)}\n`);
  else if (area === 'overview') printOverview(body, stdout);
  else {
    stdout.write(`MEMORO ADMIN — ${area.toUpperCase()}   ${body.asOf.slice(0, 16).replace('T', ' ')} UTC\n`);
    for (const source of Object.values(body.sources)) {
      if (source.status === 'quiet') continue;
      stdout.write(`\n${source.title}\n`);
      if (source.status !== 'available') stdout.write(`  ${statusLine(source)}\n`);
      if (source.data !== null) printObject(source.data, value => stdout.write(value));
    }
  }
  return body.partial ? 1 : 0;
}

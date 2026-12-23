import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { APPROVAL_WINDOW_MS, DEFAULT_ORIGIN, TOKEN_PATTERN, actions, resources } from './account-protocol.mjs';
import { GREETING_LIMIT, INSTRUCTIONS_LIMIT, parseReceptionistText } from './draft.mjs';
import { parseWeeklyHours, timezoneIsValid, WEEKDAYS } from '../../src/lib/lassen-calendar-core.ts';

const configDir = process.env.LASSEN_CONFIG_DIR || join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'lassen');
const sessionPath = join(configDir, 'session.json');

export class CliUsageError extends Error {}
class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function serverOrigin() {
  const url = new URL(process.env.LASSEN_ORIGIN || DEFAULT_ORIGIN);
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && local))
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('LASSEN_ORIGIN must be an HTTPS origin or an HTTP loopback origin.');
  }
  return url.origin;
}

function checkConfigDirectory() {
  const stat = lstatSync(configDir);
  if (!stat.isDirectory()
    || (process.platform !== 'win32' && (stat.uid !== process.geteuid() || (stat.mode & 0o022)))) {
    throw new Error('Use a private directory for the Lassen CLI session.');
  }
}

function localSession() {
  let fd;
  try {
    checkConfigDirectory();
    fd = openSync(sessionPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 4096
      || (process.platform !== 'win32' && (stat.uid !== process.geteuid() || (stat.mode & 0o077)))) {
      throw new Error('The Lassen CLI session file must be private. Sign in again.');
    }
    const value = JSON.parse(readFileSync(fd, 'utf8'));
    if (!value || value.origin !== serverOrigin() || typeof value.token !== 'string' || !TOKEN_PATTERN.test(value.token)) {
      throw new Error('No Lassen CLI session for this origin. Run lassen login.');
    }
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Run lassen login to connect your account.');
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function saveSession(session) {
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  checkConfigDirectory();
  const pending = join(configDir, `.session-${randomUUID()}`);
  writeFileSync(pending, JSON.stringify(session) + '\n', { flag: 'wx', mode: 0o600 });
  try {
    if (process.platform !== 'win32') chmodSync(pending, 0o600);
    renameSync(pending, sessionPath);
  } catch (error) {
    unlinkSync(pending);
    throw error;
  }
}

async function api(session, operation, method = 'GET', body, idempotencyKey) {
  let response;
  try {
    response = await fetch(new URL(`/api/cli/${operation}`, session.origin), {
      method,
      headers: {
        Authorization: `Bearer ${session.token}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: AbortSignal.timeout(65_000),
    });
  } catch {
    throw new Error('Could not reach Lassen. Check the account before retrying a write.');
  }
  let data;
  try { data = await response.json(); }
  catch { throw new ApiError('Lassen returned an unexpected response.', response.status); }
  if (!response.ok) throw new ApiError(typeof data?.error === 'string' ? data.error : 'Lassen refused this request.', response.status);
  return data;
}

// Capture one origin-bound grant for the lifetime of the local MCP process.
// A login in another terminal cannot silently retarget a running assistant.
// Neither the credential nor a generic request or mutation function escapes.
export function openMcpAccount() {
  const session = localSession();
  return {
    status: () => api(session, 'session'),
    account: () => api(session, resources.account.get),
    assistant: () => api(session, resources.assistant.get),
    calendarRevision: () => api(session, resources['calendar-revision'].get),
    integrations: () => api(session, resources.integrations.get),
    planIntegrations: change => api(session, actions['integrations-plan'], 'POST', change),
    async calendarLink(company, provider) {
      const result = await api(session, actions['calendar-connect'], 'POST', { provider });
      const expected = new URL('/api/cli/calendar-consent', session.origin);
      expected.searchParams.set('provider', provider);
      expected.searchParams.set('company', company);
      if (provider === 'composio') expected.searchParams.set('scopeMode', 'events_only');
      if (result.url !== expected.href) throw new Error('Check the calendar and connected business again.');
      return expected.href;
    },
  };
}

function openBrowser(url) {
  const command = process.platform === 'darwin' ? ['open', url]
    : process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url]
      : ['xdg-open', url];
  try {
    Bun.spawn(command, { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' }).unref();
  } catch { /* The URL is also shown for remote/headless use. */ }
}

async function login(args) {
  if (new Set(args).size !== args.length || args.some(arg => !['--no-open', '--read-only', '--calls'].includes(arg))) {
    throw new CliUsageError('Use lassen login [--no-open] [--read-only] [--calls].');
  }
  const calls = args.includes('--calls');
  const scope = args.includes('--read-only') ? 'read' : 'setup';
  const issued = Date.now();
  const session = { origin: serverOrigin(), token: `atc_${scope}_${issued}_${randomBytes(32).toString('base64url')}` };
  const digest = createHash('sha256').update(session.token).digest('hex');
  const url = new URL('/api/cli/authorize', session.origin);
  url.searchParams.set('request', `${scope}.${issued}.${digest}`);
  if (calls) url.searchParams.set('calls', '1');
  process.stderr.write(`Open ${url.href}\nApprove access, then enter the code from your browser: `);
  const input = createInterface({ input: process.stdin, terminal: false });
  const deadline = setTimeout(() => input.close(), Math.max(0, issued + APPROVAL_WINDOW_MS - Date.now()));
  if (!args.includes('--no-open')) openBrowser(url.href);
  try {
    for await (const line of input) {
      let approval;
      try {
        approval = await api(session, 'session', 'POST', { code: line.trim().toUpperCase() });
      } catch (error) {
        if (!(error instanceof ApiError) || ![400, 403].includes(error.status)) throw error;
        process.stderr.write(`${error.message}\nEnter the code from your browser: `);
        continue;
      }
      saveSession(session);
      if (calls && approval.callResults !== true) {
        process.stderr.write('Connected without call results. To request access again, run lassen login --calls and open the link it prints.\n');
      }
      return approval;
    }
  } finally {
    clearTimeout(deadline);
    input.close();
  }
  throw new Error('Login ended before a code was confirmed. Run lassen login again.');
}

function operationFor(resource, method) {
  if (!Object.hasOwn(resources, resource)) throw new CliUsageError(`Choose a resource: ${Object.keys(resources).join(', ')}.`);
  const operation = resources[resource][method];
  if (!operation) throw new CliUsageError(`Use an action to configure ${resource}. Run lassen --help for the list.`);
  return operation;
}

const assistantFields = ['greeting', 'instructions', 'voice', 'economyVoice', 'transfers', 'timezone'];

async function assistantForPatch(session, patch) {
  if (Object.keys(patch).some(key => ![...assistantFields, 'companyId', 'revision'].includes(key))
    || !assistantFields.some(field => Object.hasOwn(patch, field))) {
    throw new Error('Provide at least one receptionist field: ' + assistantFields.join(', ') + '.');
  }
  const current = await api(session, 'assistant');
  if (patch.companyId !== undefined && patch.companyId !== current.companyId) {
    throw new Error('The receptionist file belongs to another business.');
  }
  if (patch.revision !== undefined && patch.revision !== current.revision) {
    throw new Error('The receptionist changed. Read its settings again before applying.');
  }
  const normalized = { ...patch };
  if (Object.hasOwn(patch, 'greeting')) normalized.greeting = parseReceptionistText(patch.greeting, 'greeting', GREETING_LIMIT, true);
  if (Object.hasOwn(patch, 'instructions')) normalized.instructions = parseReceptionistText(patch.instructions, 'instructions', INSTRUCTIONS_LIMIT, false);
  return { current, normalized };
}

async function updateAssistant(session, input) {
  const { current, normalized: patch } = await assistantForPatch(session, input);
  if (assistantFields.every(field => !Object.hasOwn(patch, field) ||
    JSON.stringify(patch[field]) === JSON.stringify(current[field]))) {
    return { changed: false, settings: current };
  }
  const settings = await api(session, 'assistant', 'PUT', {
    greeting: current.greeting, instructions: current.instructions, ...patch,
    companyId: current.companyId, revision: current.revision,
  });
  return { changed: true, settings };
}

export async function setResource(session, resource, body) {
  if (resource === 'assistant') return updateAssistant(session, body);
  if (body.companyId !== undefined) {
    const account = await api(session, 'account');
    if (body.companyId !== account.business.id) throw new Error('The setup file belongs to another business.');
  }
  const path = operationFor(resource, 'set');
  if (resource === 'integrations') {
    const current = await api(session, path);
    body = {
      webhooks: current.webhooks,
      transferRules: current.transferRules,
      customFields: current.customFields,
      mcpServers: current.mcpServers,
      updatedAt: current.updatedAt,
      ...body,
    };
  }
  return api(session, path, 'PUT', body);
}

const setupResources = ['assistant', 'agents', 'integrations', 'calendar', 'calendar-numbers', 'sms', 'texts'];

function changesTo(fields, current, patch) {
  const changes = {};
  for (const field of fields) {
    if (!Object.hasOwn(patch, field)) continue;
    const before = current[field] ?? null;
    const after = patch[field];
    if (JSON.stringify(before) !== JSON.stringify(after)) changes[field] = { before, after };
  }
  return changes;
}

function displayHours(hours) {
  const clock = minutes => String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
  const week = parseWeeklyHours(hours);
  return Object.fromEntries(WEEKDAYS.map(day => [
    day, week[day].map(range => clock(range.start) + '–' + clock(range.end)),
  ]));
}

async function planCalendar(session, patch, warnings) {
  const state = await api(session, resources.calendar.get);
  const current = state.destination;
  if (patch.expectedRevision !== undefined && patch.expectedRevision !== current.revision) {
    throw new Error('Booking settings changed. Read the calendar and review a new draft.');
  }
  const builtIn = !patch.mode || patch.mode === 'lassen';
  const enabling = patch.mode === 'lassen' ? patch.enabled !== false : patch.enabled === true;
  const selected = state.calendars?.find(item => item.id === patch.calendarId);
  if (builtIn && patch.calendarId) {
    if (!selected || (patch.provider && patch.provider !== state.connection?.provider)) {
      warnings.push('Connect the provider and confirm the selected writable calendar before applying.');
    } else if (patch.timezone !== undefined && timezoneIsValid(selected.timezone) && patch.timezone !== selected.timezone) {
      throw new Error('The calendar time zone is ' + selected.timezone + '. Review the hours in that zone before applying.');
    }
  }
  if ((enabling || patch.mode === 'external') && !state.email.verified && !patch.useAccountEmail) {
    warnings.push('Verify the reply-to email before enabling bookings.');
  }
  const changes = changesTo(['mode', 'provider', 'calendarId', 'timezone', 'serviceName', 'durationMinutes',
    'bufferBeforeMinutes', 'bufferAfterMinutes', 'minNoticeMinutes', 'horizonDays'], {
    ...current, timezone: state.resolvedDestination.timezone, provider: state.resolvedDestination.provider,
    calendarId: state.resolvedDestination.calendarId,
  }, { ...patch, ...(builtIn && { mode: enabling ? 'lassen' : 'off' }) });
  if (patch.weeklyHours !== undefined) {
    const before = displayHours(current.weeklyHours);
    const after = displayHours(patch.weeklyHours);
    const closing = WEEKDAYS.filter(day => before[day].length && !after[day].length);
    if (closing.length) warnings.push('These days will close: ' + closing.join(', ') + '.');
    changes.weeklyHours = {
      beforeTimezone: state.resolvedDestination.timezone, before,
      afterTimezone: (builtIn && selected?.timezone) || patch.timezone || current.timezone, after,
    };
  }
  return changes;
}

async function setupPlan(session, account, steps, definition) {
  // Only the owner's CLI sees the current text. Never dump credentials or arbitrary integration payloads.
  const changes = {};
  const warnings = [];
  if (definition.assistant) {
    const { current, normalized } = await assistantForPatch(session, definition.assistant);
    changes.assistant = changesTo(assistantFields, current, normalized);
    if (changes.assistant.instructions?.after === '') warnings.push('This will clear the existing receptionist instructions.');
  }
  if (definition.calendar) changes.calendar = await planCalendar(session, definition.calendar, warnings);
  if (definition.integrations) {
    const plan = await api(session, actions['integrations-plan'], 'POST', definition.integrations);
    changes.integrations = plan.changes;
    warnings.push(...plan.warnings);
  }
  const other = steps.filter(step => !Object.hasOwn(changes, step));
  if (other.length) warnings.push('Review these sections in the setup file: ' + other.join(', ') + '.');
  return { business: account.business, steps, account, changes, warnings };
}

async function setup(session, mode, definition) {
  const steps = setupResources.filter(resource => Object.hasOwn(definition, resource));
  if (typeof definition.businessId !== 'string' || !steps.length ||
    Object.keys(definition).some(key => key !== 'businessId' && !setupResources.includes(key))) {
    throw new Error(`Provide the businessId and at least one setup section: ${setupResources.join(', ')}.`);
  }
  for (const step of steps) {
    const data = definition[step];
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error(`The ${step} setup must be a JSON object.`);
    }
    if (data.companyId !== undefined && data.companyId !== definition.businessId) {
      throw new Error('The setup file belongs to another business.');
    }
  }
  const account = await api(session, 'account');
  if (definition.businessId !== account.business.id) throw new Error('The setup file belongs to another business.');
  if (mode === 'plan') return setupPlan(session, account, steps, definition);

  const completed = [];
  for (const resource of steps) {
    try {
      await setResource(session, resource, definition[resource]);
      completed.push(resource);
    } catch (error) {
      error.completed = completed;
      error.failedStep = resource;
      throw error;
    }
  }
  return { business: account.business, completed };
}

const callFilters = { '--limit': 'limit', '--since': 'since', '--before': 'before' };

// `get calls <id>` reads one call. Otherwise the server checks each filter.
function callsOperation(args) {
  const path = operationFor('calls', 'get');
  if (args.length === 1 && !args[0].startsWith('-')) return `${path}?${new URLSearchParams({ id: args[0] })}`;
  const query = new URLSearchParams();
  for (let index = 0; index < args.length; index += 2) {
    const [flag, value] = [args[index], args[index + 1]];
    if (!Object.hasOwn(callFilters, flag) || value === undefined || value.startsWith('--') || query.has(callFilters[flag])) {
      throw new CliUsageError('Use lassen get calls [<call-id>] or lassen get calls [--limit <1-50>] [--since <date>] [--before <call-id>].');
    }
    query.set(callFilters[flag], value);
  }
  return query.size ? `${path}?${query}` : path;
}

export async function accountCommand(command, args, readFile, readDraft) {
  if (command === 'login') return login(args);
  const [name, file] = args;
  let operation;
  if (command === 'setup' && args.length === 2 && ['plan', 'apply'].includes(name)) operation = 'setup';
  else if (command === 'get' && name === 'calls') operation = callsOperation(args.slice(1));
  else if (command === 'get' && name === 'calendar-calendars' && args.length === 2) {
    operation = `${operationFor(name, 'get')}?${new URLSearchParams({ id: file })}`;
  } else if (command === 'delete' && name === 'agent' && args.length === 2) {
    operation = `${resources.agents.delete}?${new URLSearchParams({ id: file })}`;
  } else if (command === 'delete' && name === 'phone-line' && args.length === 2) {
    operation = `${resources.phone.delete}?${new URLSearchParams({ id: file })}`;
  } else if (command === 'get' && name !== 'calendar-calendars' && args.length === 1) operation = operationFor(name, 'get');
  else if (command === 'set' && args.length === 2) operation = operationFor(name, 'set');
  else if (command === 'action' && args.length === 2 && Object.hasOwn(actions, name)) operation = actions[name];
  else if (!(['status', 'logout'].includes(command) && args.length === 0) && !(command === 'apply' && args.length === 1)) {
    throw new CliUsageError('Check the command and arguments with lassen --help.');
  }

  const session = localSession();
  if (command === 'status') return api(session, 'session');
  if (command === 'setup') return setup(session, name, readFile(file));
  if (command === 'logout') {
    try { await api(session, 'session', 'DELETE'); }
    catch (error) { if (!(error instanceof ApiError) || error.status !== 401) throw error; }
    if (localSession().token === session.token) unlinkSync(sessionPath);
    return { disconnected: true };
  }
  if (command === 'get') return api(session, operation);
  if (command === 'delete') return api(session, operation, 'DELETE');
  if (command === 'apply') {
    const { greeting, instructions } = readDraft(name);
    return updateAssistant(session, { greeting, instructions });
  }

  const body = readFile(file);
  if (command === 'set') return setResource(session, name, body);
  const requestId = process.env.LASSEN_REQUEST_ID || randomUUID();
  const needsBusinessId = ['account/checkout', 'account/plan', 'account/autotopup', 'phone/setup', 'phone/availability'].includes(operation);
  if (needsBusinessId || body.companyId !== undefined) {
    const account = await api(session, 'account');
    if (body.companyId !== undefined && body.companyId !== account.business.id) {
      throw new Error('The setup file belongs to another business.');
    }
    if (needsBusinessId) body.companyId = account.business.id;
  }
  const keyed = operation === 'account/checkout' || operation === 'account/plan';
  try {
    const result = await api(session, operation, 'POST', body, requestId);
    return keyed ? { ...result, requestId } : result;
  } catch (error) {
    if (keyed) error.requestId = requestId;
    throw error;
  }
}

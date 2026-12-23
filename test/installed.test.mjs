import { afterAll, beforeAll, test } from 'bun:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const root = mkdtempSync(join(tmpdir(), 'lassen-test-'));
const config = join(root, 'account');
const cli = join(root, 'bun/bin/lassen');
const env = {
  HOME: root, PATH: process.env.PATH, BUN_INSTALL: join(root, 'bun'),
  BUN_INSTALL_CACHE_DIR: join(root, 'cache'), LASSEN_CONFIG_DIR: config,
};

async function execute(command, ...args) {
  const child = Bun.spawn([command, ...args], { cwd: root, env, stdout: 'pipe', stderr: 'pipe' });
  const [code, out, err] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  return { code, out, err };
}

beforeAll(async () => {
  mkdirSync(config, { mode: 0o700 });
  const install = await execute(process.execPath, '--no-env-file', 'install', '--global',
    '--ignore-scripts', resolve('dist/lassen-cli.tgz'));
  assert.equal(install.code, 0, install.err);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

test('install the tarball, use offline commands and reject unrecognized input', async () => {
  const help = await execute(cli, '--help');
  assert.equal(help.code, 0, help.err);
  assert.match(help.out, /mcp\s+Serve read and planning tools/);
  const { out } = await execute(cli, 'init');
  const path = join(root, 'draft.json');
  writeFileSync(path, out);
  const validated = await execute(cli, 'validate', path);
  assert.equal(validated.code, 0, validated.err);
  assert.deepEqual(JSON.parse(validated.out), JSON.parse(out));
  writeFileSync(path, JSON.stringify({ ...JSON.parse(out), token: 'unexpected' }));
  assert.match((await execute(cli, 'validate', path)).err, /can only contain/);
  writeFileSync(path, Buffer.alloc(96 * 1024 + 1));
  assert.match((await execute(cli, 'validate', path)).err, /96 KiB/);
  assert.equal((await execute(cli, 'unknown')).code, 2);
  assert.match((await execute(cli, 'mcp')).err, /Run lassen login/);
});

test('the installed server pins one read grant, checks revisions and never saves a draft', async () => {
  const id = randomUUID();
  const token = 'atc_read_' + Date.now() + '_' + randomBytes(32).toString('base64url');
  let revoked = false;
  const requests = [];
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0,
    fetch(req) {
      requests.push(req.method + ' ' + new URL(req.url).pathname);
      if (req.headers.get('authorization') !== 'Bearer ' + token || revoked) {
        return Response.json({ error: 'Expired read grant' }, { status: 401 });
      }
      const business = { id, name: 'Example Repair' };
      switch (new URL(req.url).pathname) {
        case '/api/cli/session':
          return Response.json({ scope: 'read', expiresAt: new Date(Date.now() + 60000).toISOString(), business });
        case '/api/cli/account':
          return Response.json({ business, plan: 'premium', setup: { ready: true } });
        case '/api/cli/assistant':
          return Response.json({ companyId: id, revision: '3', appliedRevision: '3', timezone: null,
            instructions: 'private instructions', greeting: 'private greeting' });
        case '/api/cli/integrations':
          return Response.json({ transferRules: [{ id: 'billing', department: 'Billing', destination: '+18435550123' }],
            webhooks: [], customFields: [], mcpServers: [], updatedAt: null });
        case '/api/cli/integrations/plan':
          return Response.json({ companyId: id, updatedAt: null, warnings: ['Set your business hours.'],
            changes: { transferRules: { changed: [{ changes: { destination: { before: '+18435550123' } } }] } } });
        case '/api/cli/calls':
          return Response.json({ error: 'This CLI session cannot read call results.' }, { status: 403 });
        case '/api/cli/calendar/revision':
          return Response.json({ companyId: id, revision: '7' });
        default:
          return Response.json({ error: 'Unexpected request' }, { status: 400 });
      }
    },
  });
  const path = join(config, 'session.json');
  const origin = server.url.origin;
  env.LASSEN_ORIGIN = origin;
  const save = value => writeFileSync(path, JSON.stringify({ origin, token: value }), { mode: 0o600 });
  const client = new Client({ name: 'test', version: '1.0.0' });
  try {
    save(token);
    chmodSync(path, 0o644);
    assert.match((await execute(cli, 'status')).err, /must be private/);
    assert.equal(requests.length, 0);
    chmodSync(path, 0o600);
    await client.connect(new StdioClientTransport({ command: cli, args: ['mcp'], env, cwd: root }));
    assert.deepEqual((await client.listTools()).tools.map(t => t.name).sort(), [
      'get_lassen_business', 'get_lassen_calendar_link', 'prepare_lassen_booking', 'prepare_lassen_integrations',
      'prepare_lassen_receptionist',
    ]);
    const call = (name, args = {}) => client.callTool({ name, arguments: args });
    const initial = await call('get_lassen_business');
    assert.equal(initial.structuredContent.business.id, id);
    assert.ok(!JSON.stringify(initial).includes(token));
    assert.doesNotMatch(JSON.stringify(initial), /private (instructions|greeting)/);
    const clear = { businessId: id, revision: '3', instructions: '', timezone: null };
    const draft = await call('prepare_lassen_receptionist', clear);
    const setup = draft.structuredContent.setup;
    assert.equal(setup.assistant.instructions, '');
    const target = join(root, 'setup.json');
    writeFileSync(target, JSON.stringify(setup));
    const plan = await execute(cli, 'setup', 'plan', target);
    assert.equal(plan.code, 0, plan.err);
    assert.deepEqual(JSON.parse(plan.out).changes.assistant.instructions,
      { before: 'private instructions', after: '' });
    for (const mismatch of [{ revision: '2' }, { businessId: randomUUID() }]) {
      assert.ok((await call('prepare_lassen_receptionist', { ...clear, ...mismatch })).isError);
    }
    assert.ok((await call('get_lassen_calendar_link', { businessId: id, provider: 'google' })).isError);
    save('atc_read_' + Date.now() + '_' + randomBytes(32).toString('base64url'));
    const booking = {
      businessId: id, calendarId: 'primary', provider: 'google', timezone: 'America/New_York',
      serviceName: 'Repair', durationMinutes: 60, weeklyHours: { mon: [{ start: '23:00', end: '24:00' }] },
    };
    const hours = (await call('prepare_lassen_booking', booking)).structuredContent.setup.calendar;
    assert.equal(hours.expectedRevision, '7');
    assert.deepEqual(hours.weeklyHours.mon, [{ start: 1380, end: 1440 }]);
    assert.ok((await call('prepare_lassen_booking', { ...booking, durationMinutes: 90 })).isError);
    save(token);
    const team = { destination: '(843) 555-0188', condition: 'Invoices', schedule: 'always' };
    const teams = await call('prepare_lassen_integrations', { businessId: id,
      transfers: [{ department: 'billing', ...team }, { department: 'Service desk', ...team }] });
    assert.ok(!teams.isError, teams.content[0].text);
    assert.deepEqual(teams.structuredContent.setup.integrations.add.transferRules.map(rule => rule.id), ['billing', 'service-desk']);
    assert.deepEqual(teams.structuredContent.edits, ['Billing']);
    assert.ok(!JSON.stringify(teams).includes('+18435550123'), 'saved phone numbers stay out of the draft');
    const calls = await execute(cli, 'get', 'calls', '--limit', '5');
    assert.equal(calls.code, 1);
    assert.match(calls.err, /cannot read call results/);
    revoked = true;
    assert.ok((await call('get_lassen_business')).isError);
    assert.deepEqual([...new Set(requests.filter(request => !request.startsWith('GET ')))], ['POST /api/cli/integrations/plan']);
  } finally {
    await client.close();
    server.stop(true);
    rmSync(path, { force: true });
  }
}, 15000);

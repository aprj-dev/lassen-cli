#!/usr/bin/env bun
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { actions, resources } from './account-protocol.mjs';
import { accountCommand, CliUsageError } from './account.mjs';
import { DRAFT_VERSION, draftSchema, MAX_DRAFT_BYTES, parseDraftFile } from './draft.mjs';

const usage = `Lassen CLI

  login [--no-open] [--read-only] [--calls]
                                 Connect your lassen business in the browser.
                                 --calls requests separate approval to read call results.
  status                         Show the connected business and permissions.
  mcp                            Serve read and planning tools locally over stdio.
  get <resource>                 Read account setup state.
  get calendar-calendars <id>    List calendars on an external connection.
  get calls [<call-id>]          Read one call result or list calls with --limit <1-50>,
                                 --since <date> and --before <call-id>.
  delete agent <id>              Remove a draft agent without a phone number.
  delete phone-line <id>         Release or disconnect an additional phone line.
  apply <draft.json>             Apply a receptionist draft and report its revision.
  set <resource> <file.json>      Save a resource configuration.
  setup plan <file.json>         Check the target business and show planned changes.
  setup apply <file.json>        Apply the setup file and report completed steps.
  action <name> <file.json>       Run a setup operation.
  logout                         Revoke the local connection.

Resources: ${Object.keys(resources).join(', ')}
Actions: ${Object.keys(actions).join(', ')}

Offline draft commands

  init               Print an example receptionist draft as JSON.
  schema             Print the JSON Schema for receptionist drafts.
  validate <file>    Validate a draft and print normalized JSON.
  --help             Show this help.

Exit codes: 0 success, 1 request or file error, 2 usage error.`;

function readJsonBytes(path, parse) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error('Choose a regular JSON file.');
    const bytes = Buffer.alloc(MAX_DRAFT_BYTES + 1);
    let length = 0;
    while (length < bytes.length) {
      const read = readSync(fd, bytes, length, bytes.length - length);
      if (read === 0) break;
      length += read;
    }
    return parse(bytes.subarray(0, length));
  } finally {
    closeSync(fd);
  }
}

function readDraft(path) {
  return readJsonBytes(path, parseDraftFile);
}

function readConfig(path) {
  return readJsonBytes(path, bytes => {
    if (bytes.byteLength > MAX_DRAFT_BYTES) throw new Error('Use a JSON file of 96 KiB or less.');
    let value;
    try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { throw new Error('Choose a valid UTF-8 JSON file.'); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Choose a JSON object.');
    return value;
  });
}

const [command, path, ...extra] = Bun.argv.slice(2);
try {
  let result;
  if ((command === undefined || command === '--help') && path === undefined) {
    process.stdout.write(usage + '\n');
  } else if (command === 'mcp' && path === undefined) {
    const { serveAccountTools } = await import('../../src/cli/lassen-mcp.ts');
    serveAccountTools();
  } else if (command === 'init' && path === undefined) {
    result = {
      version: DRAFT_VERSION,
      greeting: 'Thank you for calling Example Business. I’m the AI receptionist. How can I help?',
      instructions: 'Take the caller’s name, callback number, and reason for calling. Offer a callback if you are unsure. Never invent prices or availability.',
    };
  } else if (command === 'schema' && path === undefined) {
    result = draftSchema;
  } else if (command === 'validate' && path && extra.length === 0) {
    result = readDraft(path);
  } else if (['login', 'status', 'get', 'apply', 'set', 'setup', 'action', 'delete', 'logout'].includes(command)) {
    result = await accountCommand(command, Bun.argv.slice(3), readConfig, readDraft);
  } else {
    process.stderr.write(usage + '\n');
    process.exitCode = 2;
  }
  if (result !== undefined) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} catch (error) {
  const fileError = error && typeof error === 'object' && 'code' in error;
  process.stderr.write(JSON.stringify({
    error: fileError ? 'Could not read the draft file.' : error.message,
    ...(error.requestId ? { requestId: error.requestId } : {}),
    ...(error.failedStep ? { completed: error.completed, failedStep: error.failedStep } : {}),
  }) + '\n');
  process.exitCode = error instanceof CliUsageError ? 2 : 1;
}

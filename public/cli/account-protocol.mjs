export const DEFAULT_ORIGIN = 'https://lassen.site';
export const APPROVAL_WINDOW_MS = 10 * 60_000;
export const APPROVAL_CODE_LENGTH = 20;
export const TOKEN_PATTERN = /^atc_(read|setup)_(\d{13})_([A-Za-z0-9_-]{43})$/;

/** @param {string} value */
export function approvalRequest(value) {
  const match = /^(read|setup)\.(\d{13})\.([a-f0-9]{64})$/.exec(value);
  if (!match) return null;
  const [, scope, issued, digest] = match;
  return { scope, issuedAt: Number(issued), digest };
}

// The same allowlist drives client routing and the authenticated server gateway.
export const resources = {
  account: { get: 'account' },
  agents: { get: 'agents', set: 'agents', delete: 'agents' },
  assistant: { get: 'assistant', set: 'assistant' },
  phone: { get: 'phone', delete: 'phone' },
  'area-codes': { get: 'phone/availability' },
  twilio: { get: 'twilio' },
  'twilio-numbers': { get: 'twilio/numbers' },
  calendar: { get: 'calendar', set: 'calendar/settings' },
  'calendar-revision': { get: 'calendar/revision' },
  'calendar-calendars': { get: 'calendar/external-calendars' },
  'calendar-numbers': { set: 'calendar/numbers' },
  integrations: { get: 'integrations', set: 'integrations' },
  sms: { get: 'sms', set: 'sms' },
  texts: { get: 'texts', set: 'texts' },
  autotopup: { get: 'autotopup' },
  // Needs its own owner approval: `lassen login --calls`.
  calls: { get: 'calls' },
};

export const actions = {
  'agent-create': 'agents',
  architect: 'agents/architect',
  'mcp-discover': 'integrations/mcp-discover',
  'integrations-plan': 'integrations/plan',
  'calendar-disconnect': 'calendar/external-disconnect',
  'phone-setup': 'phone/setup',
  'phone-availability': 'phone/availability',
  'phone-line-add': 'phone/lines',
  'phone-line-update': 'phone/lines/update',
  'twilio-connect': 'twilio/connect',
  'twilio-numbers': 'twilio/numbers',
  'twilio-disconnect': 'twilio/disconnect',
  'calendar-connect': 'calendar/connect',
  'calendar-verify-email': 'calendar/email',
  'choose-plan': 'account/plan',
  checkout: 'account/checkout',
  autotopup: 'account/autotopup',
  'test-assistant': 'assistant/test',
};

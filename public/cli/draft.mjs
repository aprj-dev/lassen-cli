export const MAX_DRAFT_BYTES = 96 * 1024;
export const DRAFT_VERSION = 1;
export const GREETING_LIMIT = 2000;
export const INSTRUCTIONS_LIMIT = 12000;

const allowedText = /^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]*$/u;
const greetingText = /\S/u;

export const draftSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'Lassen receptionist draft',
  type: 'object',
  required: ['version', 'greeting', 'instructions'],
  additionalProperties: false,
  properties: {
    version: { const: DRAFT_VERSION },
    greeting: {
      type: 'string',
      maxLength: GREETING_LIMIT,
      allOf: [{ pattern: allowedText.source }, { pattern: greetingText.source }],
    },
    instructions: { type: 'string', maxLength: INSTRUCTIONS_LIMIT, pattern: allowedText.source },
  },
};

/** @param {unknown} value @param {string} label @param {number} maximum @param {boolean} required */
export function parseReceptionistText(value, label, maximum, required) {
  if (typeof value !== 'string' || value.length > maximum || !allowedText.test(value)
    || (required && !greetingText.test(value))) {
    throw new Error(`Check ${label}.`);
  }
  return value.trim();
}

/** @param {ArrayBuffer | Uint8Array} bytes */
export function parseDraftFile(bytes) {
  if (bytes.byteLength > MAX_DRAFT_BYTES) throw new Error('Choose a Lassen draft of 96 KiB or less.');

  /** @type {unknown} */
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new Error('Choose a valid UTF-8 JSON draft.');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The draft must be a JSON object.');
  }
  if (!('version' in value) || value.version !== DRAFT_VERSION) {
    throw new Error('Use a Lassen draft with version 1.');
  }
  if (Object.keys(value).some(key => !draftSchema.required.includes(key))) {
    throw new Error('A draft can only contain version, greeting, and instructions.');
  }
  return {
    version: DRAFT_VERSION,
    greeting: parseReceptionistText('greeting' in value ? value.greeting : null, 'the greeting', GREETING_LIMIT, true),
    instructions: parseReceptionistText('instructions' in value ? value.instructions : null, 'the business instructions', INSTRUCTIONS_LIMIT, false),
  };
}

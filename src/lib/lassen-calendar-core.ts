export type CalendarProvider = 'google' | 'microsoft';
export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export type TimeRange = Readonly<{ start: number; end: number }>;
export type WeeklyHours = Readonly<Record<Weekday, readonly TimeRange[]>>;

export type AppointmentSettings = Readonly<{
  timezone: string;
  serviceName: string;
  durationMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  minNoticeMinutes: number;
  horizonDays: number;
  weeklyHours: WeeklyHours;
}>;

export const WEEKDAYS: readonly Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export const PROVIDERS: readonly CalendarProvider[] = ['google', 'microsoft'];
export const MAX_HORIZON_DAYS = 365;
export const MAX_DURATION_MINUTES = 240;
export const MAX_BUFFER_MINUTES = 120;
export const MAX_NOTICE_MINUTES = 10080;

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\r\n]/;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Check the submitted details.');
  return value as Record<string, unknown>;
}

function text(value: unknown, name: string, max: number, optional = false): string {
  if (value === undefined && optional) return '';
  if (typeof value !== 'string') throw new Error(`Enter ${name}.`);
  const trimmed = value.trim();
  if ((!optional && !trimmed) || trimmed.length > max || CONTROL.test(trimmed)) throw new Error(`Check ${name}.`);
  return trimmed;
}

function integer(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be between ${min} and ${max}.`);
  }
  return value;
}

export function parseClock(value: unknown, name: string): number {
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || value < 0 || value > 1439) throw new Error(`Enter ${name} as 24-hour time.`);
    return value;
  }
  if (typeof value !== 'string') throw new Error(`Enter ${name}.`);
  const match = /^([01][0-9]|2[0-3]):([0-5][0-9])$/.exec(value);
  if (!match) throw new Error(`Enter ${name} as 24-hour time.`);
  return Number(match[1]) * 60 + Number(match[2]);
}

export function timezoneIsValid(value: unknown): value is string {
  if (typeof value !== 'string' || value.length < 1 || value.length > 100) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(new Date(0));
    return true;
  } catch { return false; }
}

export function parseTimezone(value: unknown): string {
  if (!timezoneIsValid(value)) throw new Error('Choose a valid IANA timezone such as America/New_York.');
  return value;
}

export function parseWeeklyHours(value: unknown): WeeklyHours {
  const input = record(value);
  const output = {} as Record<Weekday, TimeRange[]>;
  const keys = Object.keys(input);
  if (keys.some(key => !WEEKDAYS.includes(key as Weekday))) throw new Error('Check your weekly hours.');
  for (const day of WEEKDAYS) {
    const ranges = input[day] ?? [];
    if (!Array.isArray(ranges) || ranges.length > 4) throw new Error('Use at most four hour ranges per day.');
    const parsed: TimeRange[] = [];
    for (const range of ranges) {
      const row = record(range);
      const start = parseClock(row.start, 'a start time');
      // Only the exclusive end of a daily range can be the following midnight.
      const end = row.end === '24:00' || row.end === 1440 ? 1440 : parseClock(row.end, 'an end time');
      if (end <= start) throw new Error('Each daily end time must be after its start time.');
      parsed.push({ start, end });
    }
    parsed.sort((a, b) => a.start - b.start);
    for (let i = 1; i < parsed.length; i++) {
      if (parsed[i].start < parsed[i - 1].end) throw new Error('Daily hour ranges cannot overlap.');
    }
    output[day] = parsed;
  }
  return Object.freeze(output);
}

export function parseAppointmentSettings(value: unknown): AppointmentSettings {
  const body = record(value);
  return Object.freeze({
    timezone: parseTimezone(body.timezone ?? body.calendarTimezone),
    serviceName: text(body.serviceName, 'a service name', 120),
    durationMinutes: integer(body.durationMinutes, 'Appointment length', 5, MAX_DURATION_MINUTES),
    bufferBeforeMinutes: integer(body.bufferBeforeMinutes ?? 0, 'Buffer before', 0, MAX_BUFFER_MINUTES),
    bufferAfterMinutes: integer(body.bufferAfterMinutes ?? 0, 'Buffer after', 0, MAX_BUFFER_MINUTES),
    minNoticeMinutes: integer(body.minNoticeMinutes ?? 120, 'Minimum notice', 0, MAX_NOTICE_MINUTES),
    horizonDays: integer(body.horizonDays ?? 30, 'Booking horizon', 1, MAX_HORIZON_DAYS),
    weeklyHours: parseWeeklyHours(body.weeklyHours),
  });
}

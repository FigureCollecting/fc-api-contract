// The checks of an error report (report.proto). One validator, so the app that sends a report and
// the server that logs it agree on which reports are valid, and on the rule id a broken one names.

import type { ClientReport, SubmitRequest } from './gen/coordinator/v1/report_pb.js';
import { ReportConnectCode, ReportDevice, ReportErrorClass, ReportKind, ReportRoute } from './gen/coordinator/v1/report_pb.js';
import { isTraceId } from './origin-trace.js';

export const MAX_REPORT_FRAMES = 10;
export const MAX_REPORT_TRACES = 8;
export const MAX_REPORT_REPEATS = 999;
/** How far `minute` may be before the server's clock: 15 days, in minutes. */
export const REPORT_MINUTE_PAST = 15 * 24 * 60;
/** How far `minute` may be after the server's clock (a device clock running ahead): 1 day, in minutes. */
export const REPORT_MINUTE_FUTURE = 24 * 60;
const MAX_FRAME_POSITION = 9_999_999;

/**
 * The log keys of a report, frozen: `report_` + each ClientReport field name (report_id once), then
 * the server's own `report_rule` (a rejected report's rule id) and `report_limit` (which limit).
 */
export const REPORT_LOG_KEYS = Object.freeze([
  'report_id',
  'report_kind',
  'report_error_class',
  'report_connect_code',
  'report_http_status',
  'report_route',
  'report_frames',
  'report_traces',
  'report_build_id',
  'report_online',
  'report_device',
  'report_minute',
  'report_repeats',
  'report_rule',
  'report_limit',
] as const);

/** Every rule id validateSubmitRequest() and validateClientReport() can return, in the order they check them. */
export const REPORT_RULES = Object.freeze([
  'report.missing',
  'report.unknown_field',
  'report_id.shape',
  'report_id.all_digits',
  'kind.unset',
  'kind.unknown',
  'error_class.unset',
  'error_class.unknown',
  'connect_code.unset',
  'connect_code.unknown',
  'http_status.range',
  'route.unset',
  'route.unknown',
  'frames.count',
  'frames.asset',
  'frames.line',
  'frames.col',
  'traces.count',
  'traces.form',
  'build_id.shape',
  'device.unset',
  'device.unknown',
  'minute.window',
  'repeats.range',
] as const);
export type ReportRule = (typeof REPORT_RULES)[number];

const REPORT_ID = /^R[0-9A-HJKMNP-TV-Z]{8}$/;
const ALL_DIGITS = /^R[0-9]{8}$/;
const ASSET = /^assets\/[A-Za-z0-9_]{1,30}-[A-Za-z0-9_-]{8}\.js$/;
const BUILD_ID = /^(sha-[0-9a-f]{7}(-next)?|dev)$/;
/** Crockford base32: digits and letters without I, L, O and U. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Whether `value` is a well-formed report_id: R, 8 Crockford base32 characters, at least one a letter. */
export function isReportId(value: unknown): value is string {
  return typeof value === 'string' && REPORT_ID.test(value) && !ALL_DIGITS.test(value);
}

/**
 * A new report_id from a CSPRNG. An all-digit body is drawn again. `random` fills its argument with
 * random bytes; it defaults to the platform's crypto.getRandomValues and exists for tests.
 */
export function mintReportId(
  random: (buf: Uint8Array<ArrayBuffer>) => Uint8Array = (buf) => globalThis.crypto.getRandomValues(buf),
): string {
  for (;;) {
    // 32 symbols: the low 5 bits of a uniform byte are uniform.
    const body = Array.from(random(new Uint8Array(8)), (b) => ALPHABET[b & 31]).join('');
    const id = `R${body}`;
    if (!ALL_DIGITS.test(id)) return id;
  }
}

const isUint = (v: unknown, min: number, max: number) => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const enumValues = (e: object) => new Set(Object.values(e).filter((v): v is number => typeof v === 'number'));
const KINDS = enumValues(ReportKind);
const ERROR_CLASSES = enumValues(ReportErrorClass);
const CONNECT_CODES = enumValues(ReportConnectCode);
const ROUTES = enumValues(ReportRoute);
const DEVICES = enumValues(ReportDevice);

/** `unset` for the zero value, `unknown` for any value the enum does not have, else null. */
function enumRule<F extends string>(field: F, value: unknown, known: Set<number>): `${F}.unset` | `${F}.unknown` | null {
  if (value === 0) return `${field}.unset`;
  return typeof value === 'number' && known.has(value) ? null : `${field}.unknown`;
}

/** Whether a decoded message kept fields its schema does not have (binary keeps them in $unknown). */
const hasUnknown = (message: unknown) => {
  const unknown = (message as { $unknown?: unknown } | null | undefined)?.$unknown;
  return Array.isArray(unknown) && unknown.length > 0;
};

/**
 * Checks a whole SubmitRequest: an unknown field on the request itself, then validateClientReport()
 * on its report. This is the check the server runs on every request.
 */
export function validateSubmitRequest(request: SubmitRequest | undefined, nowMs: number = Date.now()): ReportRule | null {
  if (request === undefined || request === null) return 'report.missing';
  if (hasUnknown(request)) return 'report.unknown_field';
  return validateClientReport(request.report, nowMs);
}

/**
 * Checks a report against every rule of report.proto. Returns null when it is valid, else the id of
 * the first broken rule (REPORT_RULES): an unknown field on the report or any frame first, then each
 * field in field-number order. Never throws on anything a decode produces. `nowMs` is the clock
 * `minute` is judged against.
 */
export function validateClientReport(report: ClientReport | undefined, nowMs: number = Date.now()): ReportRule | null {
  if (report === undefined || report === null) return 'report.missing';
  const r = report as unknown as Record<string, unknown>;
  if (hasUnknown(r) || (Array.isArray(r.frames) && (r.frames as unknown[]).some(hasUnknown))) return 'report.unknown_field';

  if (typeof r.reportId !== 'string' || !REPORT_ID.test(r.reportId)) return 'report_id.shape';
  if (ALL_DIGITS.test(r.reportId)) return 'report_id.all_digits';
  const kind = enumRule('kind', r.kind, KINDS);
  if (kind) return kind;
  const errorClass = enumRule('error_class', r.errorClass, ERROR_CLASSES);
  if (errorClass) return errorClass;
  const connectCode = enumRule('connect_code', r.connectCode, CONNECT_CODES);
  if (connectCode) return connectCode;
  if (!(r.httpStatus === 0 || isUint(r.httpStatus, 100, 599))) return 'http_status.range';
  const route = enumRule('route', r.route, ROUTES);
  if (route) return route;

  if (!Array.isArray(r.frames) || r.frames.length > MAX_REPORT_FRAMES) return 'frames.count';
  for (const frame of r.frames as unknown[]) {
    const f = (frame ?? {}) as Record<string, unknown>;
    if (typeof f.asset !== 'string' || !ASSET.test(f.asset)) return 'frames.asset';
    if (!isUint(f.line, 1, MAX_FRAME_POSITION)) return 'frames.line';
    if (!isUint(f.col, 1, MAX_FRAME_POSITION)) return 'frames.col';
  }

  if (!Array.isArray(r.traces) || r.traces.length > MAX_REPORT_TRACES) return 'traces.count';
  if (!(r.traces as unknown[]).every(isTraceId)) return 'traces.form';

  if (typeof r.buildId !== 'string' || !BUILD_ID.test(r.buildId)) return 'build_id.shape';
  const device = enumRule('device', r.device, DEVICES);
  if (device) return device;

  // Written so that a clock that is not a number (NaN) fails the check rather than passing it.
  const ahead = (r.minute as number) - Math.floor(nowMs / 60_000);
  if (!isUint(r.minute, 1, 0xffff_ffff) || !(ahead >= -REPORT_MINUTE_PAST && ahead <= REPORT_MINUTE_FUTURE)) return 'minute.window';
  if (!isUint(r.repeats, 0, MAX_REPORT_REPEATS)) return 'repeats.range';
  return null;
}

/** The 13 field values of an accepted report's log line, keyed as REPORT_LOG_KEYS. */
export type ReportLogFields = {
  report_id: string;
  report_kind: string;
  report_error_class: string;
  report_connect_code: string;
  report_http_status: number;
  report_route: string;
  report_frames: string;
  report_traces: string;
  report_build_id: string;
  report_online: boolean;
  report_device: string;
  report_minute: number;
  report_repeats: number;
};

/** An enum value's name without its prefix (`SYNC_PASS`); the number as text if it has no name. */
const enumName = (e: Record<number, string>, value: number) => e[value] ?? String(value);

/**
 * The field values of the log line the server writes for an accepted report (README: Error reports),
 * exactly as they are logged: enums by name without prefix, each list as one compact JSON string,
 * frames as `{asset, line, col}` objects. Built field by field, so nothing else of the message (its
 * type name, an unknown field) can reach the line. Call it only on a report validateClientReport()
 * accepted.
 */
export function reportLogFields(report: ClientReport): ReportLogFields {
  return {
    report_id: report.reportId,
    report_kind: enumName(ReportKind, report.kind),
    report_error_class: enumName(ReportErrorClass, report.errorClass),
    report_connect_code: enumName(ReportConnectCode, report.connectCode),
    report_http_status: report.httpStatus,
    report_route: enumName(ReportRoute, report.route),
    report_frames: JSON.stringify(report.frames.map(({ asset, line, col }) => ({ asset, line, col }))),
    report_traces: JSON.stringify([...report.traces]),
    report_build_id: report.buildId,
    report_online: report.online,
    report_device: enumName(ReportDevice, report.device),
    report_minute: report.minute,
    report_repeats: report.repeats,
  };
}

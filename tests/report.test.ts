import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScalarType, create, fromBinary, fromJson, toBinary, toJsonString } from '@bufbuild/protobuf';
import { BinaryWriter, WireType } from '@bufbuild/protobuf/wire';
import {
  ClientReportSchema,
  MAX_REPORT_FRAMES,
  MAX_REPORT_REPEATS,
  MAX_REPORT_TRACES,
  REPORT_LOG_KEYS,
  REPORT_MINUTE_FUTURE,
  REPORT_MINUTE_PAST,
  REPORT_RULES,
  ReportConnectCode,
  ReportDevice,
  ReportErrorClass,
  ReportFrameSchema,
  ReportKind,
  ReportRoute,
  ReportService,
  SubmitRequestSchema,
  SubmitResponseSchema,
  isReportId,
  mintReportId,
  reportLogFields,
  validateClientReport,
  validateSubmitRequest,
  type ClientReport,
} from '../src/index.js';

const NOW_MS = Date.UTC(2026, 11, 14, 12, 0, 0);
const NOW_MINUTE = Math.floor(NOW_MS / 60_000);

type ReportFields = Partial<Omit<ClientReport, '$typeName' | '$unknown'>>;

const valid = (over: ReportFields = {}): ClientReport =>
  create(ClientReportSchema, {
    reportId: 'R7K2M9QX4',
    kind: ReportKind.SYNC_PASS,
    errorClass: ReportErrorClass.PROTOCOL_ERROR,
    connectCode: ReportConnectCode.NONE,
    httpStatus: 0,
    route: ReportRoute.COLLECTION,
    frames: [{ asset: 'assets/index-CytBImef.js', line: 1, col: 48213 }],
    traces: ['4bf92f3577b34da6a3ce929d0e0e4736'],
    buildId: 'sha-e774239',
    online: true,
    device: ReportDevice.IOS_SAFARI,
    minute: NOW_MINUTE,
    repeats: 0,
    ...over,
  });

describe('ReportService', () => {
  it('exposes Submit, and its response is empty', () => {
    expect(ReportService.typeName).toBe('coordinator.v1.ReportService');
    expect(Object.keys(ReportService.method)).toEqual(['submit']);
    expect(ReportService.method.submit.input).toBe(SubmitRequestSchema);
    expect(ReportService.method.submit.output).toBe(SubmitResponseSchema);
    expect(SubmitResponseSchema.fields).toHaveLength(0);
    expect(SubmitRequestSchema.fields.map((f) => [f.name, f.number])).toEqual([['report', 1]]);
  });
});

// The field set is pinned. An added, renamed or renumbered field fails here until this list, the
// README log key table and the report.proto field table are edited together.
describe('ClientReport field set', () => {
  it('lists every field number and name of ClientReport and ReportFrame', () => {
    expect(ClientReportSchema.fields.map((f) => [f.number, f.name])).toEqual([
      [1, 'report_id'],
      [2, 'kind'],
      [3, 'error_class'],
      [4, 'connect_code'],
      [5, 'http_status'],
      [6, 'route'],
      [7, 'frames'],
      [8, 'traces'],
      [9, 'build_id'],
      [10, 'online'],
      [11, 'device'],
      [12, 'minute'],
      [13, 'repeats'],
    ]);
    expect(ReportFrameSchema.fields.map((f) => [f.number, f.name])).toEqual([
      [1, 'asset'],
      [2, 'line'],
      [3, 'col'],
    ]);
  });

  it('has no string field but the four with a fixed shape: report_id, traces, build_id and a frame asset', () => {
    const strings = (fields: typeof ClientReportSchema.fields) =>
      fields.filter((f) => (f.fieldKind === 'scalar' || f.fieldKind === 'list') && f.scalar === ScalarType.STRING).map((f) => f.name);
    expect(strings(ClientReportSchema.fields)).toEqual(['report_id', 'traces', 'build_id']);
    expect(strings(ReportFrameSchema.fields)).toEqual(['asset']);
    // No map, bytes or nested free-form message anywhere.
    for (const f of [...ClientReportSchema.fields, ...ReportFrameSchema.fields]) {
      expect(f.fieldKind, f.name).not.toBe('map');
      if (f.fieldKind === 'scalar') expect(f.scalar, f.name).not.toBe(ScalarType.BYTES);
      if (f.fieldKind === 'message' || (f.fieldKind === 'list' && f.listKind === 'message')) expect(f.name).toBe('frames');
    }
  });

  it('freezes the 15 log keys: report_ + the field name (report_id once), then report_rule and report_limit', () => {
    expect(REPORT_LOG_KEYS).toEqual([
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
    ]);
    const fromFields = ClientReportSchema.fields.map((f) => (f.name === 'report_id' ? f.name : `report_${f.name}`));
    expect(REPORT_LOG_KEYS.slice(0, 13)).toEqual(fromFields);
    expect(Object.isFrozen(REPORT_LOG_KEYS)).toBe(true);
  });
});

describe('the report enums', () => {
  it('lists the kinds, with no DPOP_FETCH source', () => {
    expect(ReportKind).toMatchObject({ UNSPECIFIED: 0, WINDOW_ERROR: 1, UNHANDLED_REJECTION: 2, RENDER: 3, SYNC_PASS: 4, RPC: 5 });
    expect(Object.keys(ReportKind).filter((k) => Number.isNaN(Number(k)))).toHaveLength(6);
    expect(ReportKind).not.toHaveProperty('DPOP_FETCH');
  });

  it('lists the built-in error types, the app error classes, ProtocolError, ConnectError, DOMException and OTHER', () => {
    expect(ReportErrorClass).toMatchObject({
      UNSPECIFIED: 0,
      ERROR: 1,
      TYPE_ERROR: 2,
      RANGE_ERROR: 3,
      REFERENCE_ERROR: 4,
      SYNTAX_ERROR: 5,
      EVAL_ERROR: 6,
      URI_ERROR: 7,
      AGGREGATE_ERROR: 8,
      AUTH_REQUIRED_ERROR: 9,
      RELOAD_REQUIRED_ERROR: 10,
      NETWORK_ERROR: 11,
      LOGIN_ERROR: 12,
      ENROLMENT_ERROR: 13,
      PROTOCOL_ERROR: 14,
      CONNECT_ERROR: 15,
      DOM_EXCEPTION: 16,
      OTHER: 17,
    });
    expect(Object.keys(ReportErrorClass).filter((k) => Number.isNaN(Number(k)))).toHaveLength(18);
  });

  it('mirrors the Connect error codes by number (Connect protocol: canceled 1 .. unauthenticated 16), plus NONE', () => {
    expect(ReportConnectCode).toMatchObject({
      UNSPECIFIED: 0,
      CANCELED: 1,
      UNKNOWN: 2,
      INVALID_ARGUMENT: 3,
      DEADLINE_EXCEEDED: 4,
      NOT_FOUND: 5,
      ALREADY_EXISTS: 6,
      PERMISSION_DENIED: 7,
      RESOURCE_EXHAUSTED: 8,
      FAILED_PRECONDITION: 9,
      ABORTED: 10,
      OUT_OF_RANGE: 11,
      UNIMPLEMENTED: 12,
      INTERNAL: 13,
      UNAVAILABLE: 14,
      DATA_LOSS: 15,
      UNAUTHENTICATED: 16,
      NONE: 17,
    });
    expect(Object.keys(ReportConnectCode).filter((k) => Number.isNaN(Number(k)))).toHaveLength(18);
  });

  it('lists the app routes and the devices, each with OTHER', () => {
    expect(ReportRoute).toMatchObject({
      UNSPECIFIED: 0,
      COLLECTION: 1,
      DISCOVER: 2,
      STATS: 3,
      PROFILE: 4,
      SETTINGS: 5,
      IMPORT: 6,
      REVIEW: 7,
      PRIVACY: 8,
      CALLBACK: 9,
      FIGURE: 10,
      OTHER: 11,
    });
    expect(Object.keys(ReportRoute).filter((k) => Number.isNaN(Number(k)))).toHaveLength(12);
    expect(ReportDevice).toMatchObject({ UNSPECIFIED: 0, IOS_SAFARI: 1, ANDROID_CHROME: 2, DESKTOP: 3, OTHER: 4 });
    expect(Object.keys(ReportDevice).filter((k) => Number.isNaN(Number(k)))).toHaveLength(5);
  });
});

describe('validateClientReport', () => {
  it('returns null for a valid report', () => {
    expect(validateClientReport(valid(), NOW_MS)).toBeNull();
  });

  it('names report.missing when the request carries no report', () => {
    expect(validateClientReport(undefined, NOW_MS)).toBe('report.missing');
    expect(validateClientReport(fromJson(SubmitRequestSchema, {}).report, NOW_MS)).toBe('report.missing');
    expect(validateClientReport(null as unknown as ClientReport, NOW_MS)).toBe('report.missing');
    expect(validateSubmitRequest(undefined, NOW_MS)).toBe('report.missing');
    expect(validateSubmitRequest(null as unknown as undefined, NOW_MS)).toBe('report.missing');
    expect(validateSubmitRequest(fromJson(SubmitRequestSchema, {}), NOW_MS)).toBe('report.missing');
  });

  it('defaults now to the clock', () => {
    expect(validateClientReport(valid({ minute: Math.floor(Date.now() / 60_000) }))).toBeNull();
    expect(validateClientReport(valid({ minute: NOW_MINUTE - 10 * REPORT_MINUTE_PAST }))).toBe('minute.window');
    expect(validateSubmitRequest(create(SubmitRequestSchema, { report: valid({ minute: Math.floor(Date.now() / 60_000) }) }))).toBeNull();
  });

  it('allows minute 15 days back and 1 day ahead of now, and nothing past either', () => {
    expect(validateClientReport(valid({ minute: NOW_MINUTE - REPORT_MINUTE_PAST }), NOW_MS)).toBeNull();
    expect(validateClientReport(valid({ minute: NOW_MINUTE - REPORT_MINUTE_PAST - 1 }), NOW_MS)).toBe('minute.window');
    expect(validateClientReport(valid({ minute: NOW_MINUTE + REPORT_MINUTE_FUTURE }), NOW_MS)).toBeNull();
    expect(validateClientReport(valid({ minute: NOW_MINUTE + REPORT_MINUTE_FUTURE + 1 }), NOW_MS)).toBe('minute.window');
  });

  it('fails closed on a clock that is not a number', () => {
    for (const now of [NaN, Infinity, 'x' as unknown as number]) {
      expect(validateClientReport(valid({ minute: 1 }), now)).toBe('minute.window');
      expect(validateClientReport(valid({ minute: 0xffff_ffff }), now)).toBe('minute.window');
      expect(validateClientReport(valid(), now)).toBe('minute.window');
    }
  });

  it.each([
    ['report_id', { reportId: '' }, 'report_id.shape'],
    ['report_id', { reportId: 'R12345678' }, 'report_id.all_digits'],
    ['kind', { kind: ReportKind.UNSPECIFIED }, 'kind.unset'],
    ['kind', { kind: 99 as ReportKind }, 'kind.unknown'],
    ['error_class', { errorClass: ReportErrorClass.UNSPECIFIED }, 'error_class.unset'],
    ['error_class', { errorClass: 99 as ReportErrorClass }, 'error_class.unknown'],
    ['connect_code', { connectCode: ReportConnectCode.UNSPECIFIED }, 'connect_code.unset'],
    ['connect_code', { connectCode: 99 as ReportConnectCode }, 'connect_code.unknown'],
    ['http_status', { httpStatus: 99 }, 'http_status.range'],
    ['route', { route: ReportRoute.UNSPECIFIED }, 'route.unset'],
    ['route', { route: -1 as ReportRoute }, 'route.unknown'],
    ['frames', { frames: Array.from({ length: 11 }, () => create(ReportFrameSchema, { asset: 'assets/index-CytBImef.js', line: 1, col: 1 })) }, 'frames.count'],
    ['frames', { frames: [create(ReportFrameSchema, { asset: 'index.js', line: 1, col: 1 })] }, 'frames.asset'],
    ['frames', { frames: [create(ReportFrameSchema, { asset: 'assets/index-CytBImef.js', line: 0, col: 1 })] }, 'frames.line'],
    ['frames', { frames: [create(ReportFrameSchema, { asset: 'assets/index-CytBImef.js', line: 1, col: 10_000_000 })] }, 'frames.col'],
    ['traces', { traces: Array.from({ length: 9 }, (_, i) => `${'a'.repeat(31)}${i}`) }, 'traces.count'],
    ['traces', { traces: ['0'.repeat(32)] }, 'traces.form'],
    ['build_id', { buildId: 'sha-E774239' }, 'build_id.shape'],
    ['device', { device: ReportDevice.UNSPECIFIED }, 'device.unset'],
    ['device', { device: 5 as ReportDevice }, 'device.unknown'],
    ['minute', { minute: 0 }, 'minute.window'],
    ['repeats', { repeats: MAX_REPORT_REPEATS + 1 }, 'repeats.range'],
  ])('%s: %j is %s', (_field, over, rule) => {
    expect(validateClientReport(valid(over as ReportFields), NOW_MS)).toBe(rule);
  });

  it('names the first broken field in field-number order when several are broken', () => {
    expect(validateClientReport(valid({ reportId: 'x', repeats: 5000, kind: ReportKind.UNSPECIFIED }), NOW_MS)).toBe('report_id.shape');
    expect(validateClientReport(valid({ device: ReportDevice.UNSPECIFIED, httpStatus: 700 }), NOW_MS)).toBe('http_status.range');
  });

  it('lists every rule it can return in REPORT_RULES, in field-number order, frozen', () => {
    expect(REPORT_RULES).toEqual([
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
    ]);
    expect(Object.isFrozen(REPORT_RULES)).toBe(true);
  });

  it('states the bounds as constants', () => {
    expect(MAX_REPORT_FRAMES).toBe(10);
    expect(MAX_REPORT_TRACES).toBe(8);
    expect(MAX_REPORT_REPEATS).toBe(999);
    expect(REPORT_MINUTE_PAST).toBe(15 * 24 * 60);
    expect(REPORT_MINUTE_FUTURE).toBe(24 * 60);
  });

  it('treats a value of the wrong runtime type as a broken field, never a throw', () => {
    const odd = (over: Record<string, unknown>) => ({ ...valid(), ...over }) as unknown as ClientReport;
    expect(validateClientReport(odd({ reportId: 42 }), NOW_MS)).toBe('report_id.shape');
    expect(validateClientReport(odd({ kind: 'SYNC_PASS' }), NOW_MS)).toBe('kind.unknown');
    expect(validateClientReport(odd({ httpStatus: 200.5 }), NOW_MS)).toBe('http_status.range');
    expect(validateClientReport(odd({ frames: 'assets/index-CytBImef.js' }), NOW_MS)).toBe('frames.count');
    expect(validateClientReport(odd({ frames: [null] }), NOW_MS)).toBe('frames.asset');
    expect(validateClientReport(odd({ frames: [{ asset: 'assets/index-CytBImef.js', line: '1', col: 1 }] }), NOW_MS)).toBe('frames.line');
    expect(validateClientReport(odd({ traces: '4bf92f3577b34da6a3ce929d0e0e4736' }), NOW_MS)).toBe('traces.count');
    expect(validateClientReport(odd({ buildId: undefined }), NOW_MS)).toBe('build_id.shape');
    expect(validateClientReport(odd({ minute: NaN }), NOW_MS)).toBe('minute.window');
    expect(validateClientReport(odd({ repeats: -1 }), NOW_MS)).toBe('repeats.range');
  });
});

// The worst case a valid report can be.
describe('the largest valid report', () => {
  const longest = (i: number) => `assets/${String(i).padEnd(30, 'N')}-AbCd_-12.js`;
  const max = valid({
    reportId: 'RZZZZZZZZ',
    kind: ReportKind.UNHANDLED_REJECTION,
    errorClass: ReportErrorClass.RELOAD_REQUIRED_ERROR,
    connectCode: ReportConnectCode.FAILED_PRECONDITION,
    httpStatus: 599,
    route: ReportRoute.SETTINGS,
    frames: Array.from({ length: MAX_REPORT_FRAMES }, (_, i) => create(ReportFrameSchema, { asset: longest(i), line: 9_999_999, col: 9_999_999 })),
    traces: Array.from({ length: MAX_REPORT_TRACES }, (_, i) => `${'f'.repeat(31)}${i}`),
    buildId: 'sha-fffffff-next',
    device: ReportDevice.ANDROID_CHROME,
    minute: NOW_MINUTE + REPORT_MINUTE_FUTURE,
    repeats: MAX_REPORT_REPEATS,
  });

  it('is valid, with the longest asset name the shape allows', () => {
    expect(max.frames[0]!.asset).toHaveLength(49);
    expect(validateClientReport(max, NOW_MS)).toBeNull();
  });

  it('prints every field of its log line in at most 1000 characters (the log value cap)', () => {
    const line = reportLogFields(max);
    const lengths = Object.fromEntries(Object.entries(line).map(([k, v]) => [k, String(v).length]));
    console.info(`largest report log values: ${JSON.stringify(lengths)}`);
    for (const [key, n] of Object.entries(lengths)) expect(n, key).toBeLessThanOrEqual(1000);
    expect(lengths.report_frames).toBe(911);
    // A whole-message print would carry $typeName on every frame and pass the cap: the reason the
    // projection exists.
    expect(JSON.stringify(max.frames).length).toBeGreaterThan(1000);
  });

  it('encodes in at most 2 KB, binary and JSON', () => {
    const binary = toBinary(ClientReportSchema, max).length;
    const json = toJsonString(SubmitRequestSchema, create(SubmitRequestSchema, { report: max })).length;
    console.info(`largest report: binary=${binary} json=${json} bytes`);
    expect(binary).toBeLessThanOrEqual(2048);
    expect(json).toBeLessThanOrEqual(2048);
    expect(fromBinary(ClientReportSchema, toBinary(ClientReportSchema, max))).toEqual(max);
  });
});

describe('report ids', () => {
  it('isReportId accepts R and eight Crockford base32 characters with at least one letter', () => {
    expect(isReportId('R7K2M9QX4')).toBe(true);
    expect(isReportId('R1234567A')).toBe(true);
    expect(isReportId('RZZZZZZZZ')).toBe(true);
    expect(isReportId('R12345678')).toBe(false); // all digits: an 8-digit run reads as an EAN-8
    expect(isReportId('R7K2M9QX')).toBe(false);
    expect(isReportId('R7K2M9QX45')).toBe(false);
    expect(isReportId('r7K2M9QX4')).toBe(false);
    expect(isReportId('R7k2M9QX4')).toBe(false);
    for (const excluded of ['I', 'L', 'O', 'U']) expect(isReportId(`R7K2M9QX${excluded}`)).toBe(false);
    expect(isReportId('R7K2M9QX4\n')).toBe(false);
    expect(isReportId(undefined)).toBe(false);
    expect(isReportId(['R7K2M9QX4'])).toBe(false);
  });

  it('mints ids that pass isReportId and are never all digits', () => {
    const ids = Array.from({ length: 100_000 }, () => mintReportId());
    for (const id of ids) {
      if (!isReportId(id)) expect.fail(`minted ${id}`);
    }
    expect(ids.some((id) => /^R[0-9]{8}$/.test(id))).toBe(false);
    // 10^5 ids over 32^8 - 10^8 bodies: the expected number of repeated pairs is about 0.005, so more
    // than one repeat means the source is not uniform (a CSPRNG gives that with p < 2e-5).
    expect(ids.length - new Set(ids).size).toBeLessThanOrEqual(1);
  });

  it('uses every symbol of the alphabet in every position', () => {
    const ids = Array.from({ length: 4_000 }, () => mintReportId());
    for (let p = 1; p <= 8; p += 1) expect(new Set(ids.map((id) => id[p])).size, `position ${p}`).toBe(32);
  });

  it('redraws an all-digit body', () => {
    const draws = [new Uint8Array(8).fill(3), new Uint8Array([10, 0, 0, 0, 0, 0, 0, 0])];
    const random = (buf: Uint8Array) => {
      buf.set(draws.shift()!);
      return buf;
    };
    expect(mintReportId(random)).toBe('RA0000000');
    expect(draws).toHaveLength(0);
  });

  describe('its default source', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('is crypto.getRandomValues, one 8-byte draw per id', () => {
      const spy = vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(buf: T): T => {
        (buf as unknown as Uint8Array).set([10, 11, 12, 13, 14, 15, 16, 17]);
        return buf;
      });
      const random = vi.spyOn(Math, 'random');
      expect(mintReportId()).toBe('RABCDEFGH');
      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy.mock.calls[0]![0]).toBeInstanceOf(Uint8Array);
      expect((spy.mock.calls[0]![0] as Uint8Array).length).toBe(8);
      expect(random).not.toHaveBeenCalled();
    });
  });
});

// The log line of an accepted report, as the server writes it (README: Error reports).
describe('reportLogFields', () => {
  it('prints the 13 field keys in order: enums by name without prefix, lists as compact JSON', () => {
    const line = reportLogFields(
      valid({
        frames: [create(ReportFrameSchema, { asset: 'assets/index-CytBImef.js', line: 1, col: 48213 })],
        traces: ['4bf92f3577b34da6a3ce929d0e0e4736', '00000000000000000000000000000001'],
      }),
    );
    expect(Object.keys(line)).toEqual(REPORT_LOG_KEYS.slice(0, 13));
    expect(line).toEqual({
      report_id: 'R7K2M9QX4',
      report_kind: 'SYNC_PASS',
      report_error_class: 'PROTOCOL_ERROR',
      report_connect_code: 'NONE',
      report_http_status: 0,
      report_route: 'COLLECTION',
      report_frames: '[{"asset":"assets/index-CytBImef.js","line":1,"col":48213}]',
      report_traces: '["4bf92f3577b34da6a3ce929d0e0e4736","00000000000000000000000000000001"]',
      report_build_id: 'sha-e774239',
      report_online: true,
      report_device: 'IOS_SAFARI',
      report_minute: NOW_MINUTE,
      report_repeats: 0,
    });
  });

  it('prints empty lists as [] and never a frame field or an unknown field the frame was decoded with', () => {
    expect(reportLogFields(valid({ frames: [], traces: [] }))).toMatchObject({ report_frames: '[]', report_traces: '[]' });
    const frame = create(ReportFrameSchema, { asset: 'assets/index-CytBImef.js', line: 2, col: 3 });
    frame.$unknown = [{ no: 4, wireType: WireType.LengthDelimited, data: new TextEncoder().encode('collector@example.com') }];
    const printed = reportLogFields(valid({ frames: [frame] }));
    expect(printed.report_frames).toBe('[{"asset":"assets/index-CytBImef.js","line":2,"col":3}]');
    expect(JSON.stringify(printed)).not.toMatch(/typeName|unknown|collector/);
  });

  it('names every enum value by its name without prefix', () => {
    const named = (kind: ReportKind, errorClass: ReportErrorClass, connectCode: ReportConnectCode, route: ReportRoute, device: ReportDevice) =>
      reportLogFields(valid({ kind, errorClass, connectCode, route, device }));
    expect(named(ReportKind.RPC, ReportErrorClass.CONNECT_ERROR, ReportConnectCode.UNAUTHENTICATED, ReportRoute.FIGURE, ReportDevice.OTHER)).toMatchObject({
      report_kind: 'RPC',
      report_error_class: 'CONNECT_ERROR',
      report_connect_code: 'UNAUTHENTICATED',
      report_route: 'FIGURE',
      report_device: 'OTHER',
    });
    // A value the enum has no name for (never in an accepted report) prints as its number.
    expect(reportLogFields(valid({ kind: 99 as ReportKind })).report_kind).toBe('99');
  });
});

// Unknown fields over binary: protobuf-es keeps them in $unknown, and Connect's binary codec does too.
describe('unknown fields', () => {
  const email = 'collector@example.com';
  const lenField = (w: BinaryWriter, no: number, text: string) => w.tag(no, WireType.LengthDelimited).string(text);

  it('rejects a report carrying an unknown field, whatever its number', () => {
    for (const no of [14, 99, 536_870_911]) {
      const bytes = lenField(new BinaryWriter().raw(toBinary(ClientReportSchema, valid())), no, email).finish();
      const decoded = fromBinary(ClientReportSchema, bytes);
      expect(decoded.$unknown, String(no)).toHaveLength(1);
      expect(validateClientReport(decoded, NOW_MS), String(no)).toBe('report.unknown_field');
    }
  });

  it('rejects a frame carrying an unknown field', () => {
    const frame = lenField(new BinaryWriter().raw(toBinary(ReportFrameSchema, create(ReportFrameSchema, { asset: 'assets/index-CytBImef.js', line: 1, col: 1 }))), 4, email).finish();
    const report = new BinaryWriter().raw(toBinary(ClientReportSchema, valid({ frames: [] }))).tag(7, WireType.LengthDelimited).bytes(frame).finish();
    const decoded = fromBinary(ClientReportSchema, report);
    expect(decoded.frames[0]!.$unknown).toHaveLength(1);
    expect(validateClientReport(decoded, NOW_MS)).toBe('report.unknown_field');
  });

  it('rejects a request carrying an unknown field beside a valid report', () => {
    const request = create(SubmitRequestSchema, { report: valid() });
    const bytes = lenField(new BinaryWriter().raw(toBinary(SubmitRequestSchema, request)), 2, email).finish();
    const decoded = fromBinary(SubmitRequestSchema, bytes);
    expect(validateClientReport(decoded.report, NOW_MS)).toBeNull();
    expect(validateSubmitRequest(decoded, NOW_MS)).toBe('report.unknown_field');
    expect(validateSubmitRequest(request, NOW_MS)).toBeNull();
  });

  it('checks unknown fields before any field rule, and treats an empty $unknown as none', () => {
    const broken = valid({ reportId: 'x' });
    broken.$unknown = [{ no: 99, wireType: WireType.Varint, data: new Uint8Array([1]) }];
    expect(validateClientReport(broken, NOW_MS)).toBe('report.unknown_field');
    const empty = valid();
    empty.$unknown = [];
    expect(validateClientReport(empty, NOW_MS)).toBeNull();
  });
});

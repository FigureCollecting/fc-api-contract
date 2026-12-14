import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ScalarType, fromBinary, fromJson, toBinary, toJsonString, type JsonObject } from '@bufbuild/protobuf';
import { ClientReportSchema, REPORT_RULES, SubmitRequestSchema, validateClientReport, validateSubmitRequest } from '../src/index.js';

type Case = { name: string; rule?: string; with?: JsonObject; omit_report?: boolean };
type BinaryCase = { name: string; rule?: string; hex: string };
const read = (name: string) => JSON.parse(readFileSync(new URL(`../golden/${name}`, import.meta.url), 'utf8')) as unknown;
const vectors = read('report-vectors.json') as {
  now_ms: number;
  base: JsonObject;
  valid: Case[];
  invalid: Case[];
  binary: { valid: BinaryCase[]; invalid: BinaryCase[] };
};
const { canaries } = read('report-canaries.json') as { canaries: { name: string; value: string; repeat?: number }[] };

/** The SubmitRequest JSON body a case stands for. */
const body = (c: Case): JsonObject => (c.omit_report ? {} : { report: { ...vectors.base, ...c.with } });
/**
 * Decode the body as report.proto tells the server to (JSON with unknown keys rejected, stated here
 * because Connect's own default is to drop them) and validate the request.
 */
const judge = (json: JsonObject) => validateSubmitRequest(fromJson(SubmitRequestSchema, json, { ignoreUnknownFields: false }), vectors.now_ms);
const fromHex = (hex: string) => fromBinary(SubmitRequestSchema, Uint8Array.from(Buffer.from(hex, 'hex')));

const snake = (camel: string) => camel.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

describe('golden/report-vectors.json', () => {
  it('has a base that is itself valid', () => {
    expect(judge({ report: vectors.base })).toBeNull();
  });

  it.each(vectors.valid.map((c) => [c.name, c] as const))('valid: %s', (_name, c) => {
    expect(judge(body(c))).toBeNull();
    // The same report over binary is judged the same.
    const decoded = fromJson(SubmitRequestSchema, body(c));
    const viaBinary = fromBinary(SubmitRequestSchema, toBinary(SubmitRequestSchema, decoded));
    expect(validateClientReport(viaBinary.report, vectors.now_ms)).toBeNull();
  });

  it.each(vectors.invalid.map((c) => [c.name, c.rule, c] as const))('invalid: %s is %s', (_name, rule, c) => {
    expect(REPORT_RULES).toContain(rule);
    expect(judge(body(c))).toBe(rule);
    if (c.omit_report) return;
    // Exactly one field differs from the valid base, and the rule belongs to that field.
    const changed = Object.keys(c.with ?? {});
    expect(changed).toHaveLength(1);
    expect(rule!.split('.')[0]).toBe(snake(changed[0]!));
    const decoded = fromJson(SubmitRequestSchema, body(c));
    const viaBinary = fromBinary(SubmitRequestSchema, toBinary(SubmitRequestSchema, decoded));
    expect(validateClientReport(viaBinary.report, vectors.now_ms)).toBe(rule);
  });

  it('names every rule at least once', () => {
    const named = new Set([...vectors.invalid, ...vectors.binary.invalid].map((c) => c.rule));
    expect([...REPORT_RULES].filter((r) => !named.has(r))).toEqual([]);
  });

  it('gives every case a unique name', () => {
    const names = [...vectors.valid, ...vectors.invalid].map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    const binaryNames = [...vectors.binary.valid, ...vectors.binary.invalid].map((c) => c.name);
    expect(new Set(binaryNames).size).toBe(binaryNames.length);
  });
});

// Unknown fields only the binary format carries: the decoder keeps them in $unknown.
describe('golden/report-vectors.json: binary', () => {
  it.each(vectors.binary.valid.map((c) => [c.name, c] as const))('valid: %s', (_name, c) => {
    const decoded = fromHex(c.hex);
    expect(validateSubmitRequest(decoded, vectors.now_ms)).toBeNull();
    // The base, byte for byte.
    expect(toJsonString(SubmitRequestSchema, decoded)).toBe(toJsonString(SubmitRequestSchema, fromJson(SubmitRequestSchema, { report: vectors.base })));
  });

  it.each(vectors.binary.invalid.map((c) => [c.name, c.rule, c] as const))('invalid: %s is %s', (_name, rule, c) => {
    expect(REPORT_RULES).toContain(rule);
    const decoded = fromHex(c.hex);
    // The unknown field really carries the email, so a print of the message would carry it too.
    const unknown = [decoded.$unknown, decoded.report?.$unknown, ...(decoded.report?.frames ?? []).map((f) => f.$unknown)].flat().filter((u) => u !== undefined);
    expect(unknown).toHaveLength(1);
    expect(Buffer.from(unknown[0]!.data).toString('latin1')).toContain('collector@example.com');
    expect(validateSubmitRequest(decoded, vectors.now_ms)).toBe(rule);
    // Without the unknown field the request is valid: the unknown field is the only thing broken.
    const known = fromJson(SubmitRequestSchema, JSON.parse(toJsonString(SubmitRequestSchema, decoded)) as JsonObject);
    expect(validateSubmitRequest(known, vectors.now_ms)).toBeNull();
  });

  it('includes an unknown field on a frame after the first, so every frame is checked', () => {
    const late = vectors.binary.invalid.map((c) => fromHex(c.hex).report?.frames ?? []).filter((frames) => frames.findIndex((f) => f.$unknown?.length) > 0);
    expect(late).toHaveLength(1);
    expect(late[0]!.findIndex((f) => f.$unknown?.length)).toBe(9);
  });

  it('rejects an unknown field on the report or a frame with the report-level check alone', () => {
    for (const c of vectors.binary.invalid.filter((v) => !v.name.endsWith('on the request'))) {
      expect(validateClientReport(fromHex(c.hex).report, vectors.now_ms), c.name).toBe('report.unknown_field');
    }
  });
});

describe('golden/report-canaries.json', () => {
  const values = canaries.map((c) => [c.name, c.repeat ? c.value.repeat(c.repeat) : c.value] as const);
  const frame = { asset: 'assets/index-CytBImef.js', line: 1, col: 1 };
  const withField = (key: string, value: unknown): JsonObject => ({ report: { ...vectors.base, [key]: value } as JsonObject });

  it('includes the 1001-character value', () => {
    expect(values.some(([, v]) => v.length === 1001)).toBe(true);
  });

  describe.each(values)('%s', (_name, canary) => {
    it.each(['kind', 'errorClass', 'connectCode', 'route', 'device'])('cannot be decoded as the enum %s', (key) => {
      expect(() => fromJson(SubmitRequestSchema, withField(key, canary))).toThrow();
    });

    it.each(['httpStatus', 'minute', 'repeats'])('cannot be decoded as the number %s', (key) => {
      expect(() => fromJson(SubmitRequestSchema, withField(key, canary))).toThrow();
    });

    it.each(['line', 'col'])('cannot be decoded as a frame %s', (key) => {
      expect(() => fromJson(SubmitRequestSchema, withField('frames', [{ ...frame, [key]: canary }]))).toThrow();
    });

    it('cannot be decoded as the bool online', () => {
      expect(() => fromJson(SubmitRequestSchema, withField('online', canary))).toThrow();
    });

    it('cannot ride a key the contract does not have: rejected when unknown keys are rejected, dropped when they are ignored', () => {
      const withoutKey = withField('frames', [frame]);
      const keys = [withField('frames', [{ ...frame, function: canary }]), { ...withoutKey, message: canary }, { report: { ...(withoutKey.report as JsonObject), message: canary } }];
      for (const json of keys) {
        expect(() => fromJson(SubmitRequestSchema, json, { ignoreUnknownFields: false })).toThrow();
        // Connect's server default: the key is dropped and nothing of it is kept, so the request is
        // the one without the key. report.proto still tells the server to reject it.
        const dropped = fromJson(SubmitRequestSchema, json, { ignoreUnknownFields: true });
        expect(toBinary(SubmitRequestSchema, dropped)).toEqual(toBinary(SubmitRequestSchema, fromJson(SubmitRequestSchema, withoutKey)));
      }
    });

    it('is rejected in report_id, traces, build_id and a frame asset', () => {
      expect(judge(withField('reportId', canary))).toMatch(/^report_id\./);
      expect(judge(withField('traces', [canary]))).toBe('traces.form');
      expect(judge(withField('buildId', canary))).toBe('build_id.shape');
      expect(judge(withField('frames', [{ ...frame, asset: canary }]))).toBe('frames.asset');
      expect(judge(withField('frames', [{ ...frame, asset: `assets/index-CytBImef.js${canary}` }]))).toBe('frames.asset');
      // Put where the bundler's chunk name goes, a canary is rejected unless its characters fit a name.
      const fitsName = /^[A-Za-z0-9_]{1,30}$/.test(canary);
      expect(judge(withField('frames', [{ ...frame, asset: `assets/${canary}-CytBImef.js` }]))).toBe(fitsName ? null : 'frames.asset');
    });
  });

  it('fits an asset name only in its shape: the validator cannot tell a value made to look like one', () => {
    // A barcode is all digits, so it fits the name part as it is; an email, a figure name or a search
    // term fits once its other characters become underscores; a uuid or an EAN-8 fits the hash slot.
    // Only the client can keep runtime text out of asset, by sending only files the build emitted.
    const fit = values.filter(([, v]) => /^[A-Za-z0-9_]{1,30}$/.test(v)).map(([name]) => name);
    expect(fit).toEqual(['a JAN barcode']);
    for (const asset of [
      'assets/4549660123456-CytBImef.js',
      'assets/rem_wedding-AbCdEf12.js',
      'assets/collector_example_com-gmail_co.js',
      'assets/Hatsune_Miku_1_7_Scale_Figure-figure12.js',
      'assets/rem_wedding-5b0c7c7e.js',
      'assets/index-49123456.js',
      'assets/5b0c7c7e2f1d4c1e9a1b3c4d5e6f7a-8b000000.js',
    ]) {
      expect(judge(withField('frames', [{ ...frame, asset }])), asset).toBeNull();
    }
  });

  it('fits a trace id only in its shape: hex taken from an id or a barcode passes', () => {
    // isTraceId cannot tell these from a random trace id. Only the client can keep them out, by
    // sending only trace ids it minted itself for the signed-in account.
    const uuid = values.find(([name]) => name === 'a sub-shaped uuid')![1];
    const sub = values.find(([name]) => name === 'a sub-shaped 64-hex hash')![1];
    const jan = values.find(([name]) => name === 'a JAN barcode')![1];
    for (const trace of [uuid.replaceAll('-', ''), sub.slice(0, 32), sub.slice(32), jan.padStart(32, '0')]) {
      expect(trace).toMatch(/^[0-9a-f]{32}$/);
      expect(judge(withField('traces', [trace])), trace).toBeNull();
    }
  });

  it('fits a build id and a report id only in their shapes: hex or letters taken from data pass', () => {
    // The app sets build_id only from its build constant and report_id only from mintReportId().
    const sub = values.find(([name]) => name === 'a sub-shaped 64-hex hash')![1];
    expect(judge(withField('buildId', `sha-${sub.slice(0, 7)}`))).toBeNull();
    expect(judge(withField('reportId', 'R5B0C7C7E'))).toBeNull(); // the uuid canary's first characters
    expect(judge(withField('reportId', 'R4549660A'))).toBeNull(); // the JAN canary's first digits
  });

  it('has no string field outside the four the canaries are tried in', () => {
    // Pinned in report.test.ts too: a new string field must be added to this test.
    const strings = ClientReportSchema.fields.filter((f) => f.fieldKind !== 'message' && 'scalar' in f && f.scalar === ScalarType.STRING).map((f) => f.name);
    expect(strings).toEqual(['report_id', 'traces', 'build_id']);
  });
});

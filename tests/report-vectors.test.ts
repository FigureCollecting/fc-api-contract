import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ScalarType, fromBinary, fromJson, toBinary, type JsonObject } from '@bufbuild/protobuf';
import { ClientReportSchema, REPORT_RULES, SubmitRequestSchema, validateClientReport } from '../src/index.js';

type Case = { name: string; rule?: string; with?: JsonObject; omit_report?: boolean };
const read = (name: string) => JSON.parse(readFileSync(new URL(`../golden/${name}`, import.meta.url), 'utf8')) as unknown;
const vectors = read('report-vectors.json') as { now_ms: number; base: JsonObject; valid: Case[]; invalid: Case[] };
const { canaries } = read('report-canaries.json') as { canaries: { name: string; value: string; repeat?: number }[] };

/** The SubmitRequest JSON body a case stands for. */
const body = (c: Case): JsonObject => (c.omit_report ? {} : { report: { ...vectors.base, ...c.with } });
/** Decode the body as the server does (proto JSON, unknown keys rejected) and validate the report. */
const judge = (json: JsonObject) => validateClientReport(fromJson(SubmitRequestSchema, json).report, vectors.now_ms);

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
    const named = new Set(vectors.invalid.map((c) => c.rule));
    expect([...REPORT_RULES].filter((r) => !named.has(r))).toEqual([]);
  });

  it('gives every case a unique name', () => {
    const names = [...vectors.valid, ...vectors.invalid].map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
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

    it('cannot ride a key the contract does not have', () => {
      expect(() => fromJson(SubmitRequestSchema, withField('message', canary))).toThrow();
      expect(() => fromJson(SubmitRequestSchema, withField('frames', [{ ...frame, function: canary }]))).toThrow();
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
    // A barcode is all digits, so it fits the name part as it is; a search term fits once its spaces
    // become underscores. Only the client can keep runtime text out of asset (it takes the name from
    // the stack frame's own script URL, never from data).
    const fit = values.filter(([, v]) => /^[A-Za-z0-9_]{1,30}$/.test(v)).map(([name]) => name);
    expect(fit).toEqual(['a JAN barcode']);
    expect(judge(withField('frames', [{ ...frame, asset: 'assets/4549660123456-CytBImef.js' }]))).toBeNull();
    expect(judge(withField('frames', [{ ...frame, asset: 'assets/rem_wedding-AbCdEf12.js' }]))).toBeNull();
  });

  it('has no string field outside the four the canaries are tried in', () => {
    // Pinned in report.test.ts too: a new string field must be added to this test.
    const strings = ClientReportSchema.fields.filter((f) => f.fieldKind !== 'message' && 'scalar' in f && f.scalar === ScalarType.STRING).map((f) => f.name);
    expect(strings).toEqual(['report_id', 'traces', 'build_id']);
  });
});

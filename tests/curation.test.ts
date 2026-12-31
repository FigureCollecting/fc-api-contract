import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ScalarType, create, equals, fromBinary, fromJson, toBinary, toJson, type DescMessage, type JsonValue } from '@bufbuild/protobuf';
import {
  CurationService,
  GetCapabilitiesRequestSchema,
  GetCapabilitiesResponseSchema,
  GetHeightRequestSchema,
  GetHeightResponseSchema,
  HeightOrigin,
  HeightOriginSchema,
  HeightRecordSchema,
  ProductCardSchema,
  SetHeightRequestSchema,
  SetHeightResponseSchema,
  UndoHeightRequestSchema,
  UndoHeightResponseSchema,
  file_coordinator_v1_curation,
} from '../src/index.js';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');
const curation = read('proto/coordinator/v1/curation.proto');
const catalog = read('proto/coordinator/v1/catalog.proto');
const readme = read('README.md');
const pkg = JSON.parse(read('package.json')) as { exports: Record<string, string>; description: string };

const prose = (src: string) => src.replace(/^\s*\/\/ ?/gm, '').replace(/\s+/g, ' ').trim();
const decl = (src: string) => src.replace(/\/\/.*$/gm, '').replace(/\s+/g, ' ').trim();
const header = prose(curation.slice(0, curation.indexOf('syntax = "proto3";')));

// The comment lines directly above line `at`, as prose.
const above = (lines: string[], at: number) => {
  let top = at;
  while (/^\s*\/\//.test(lines[top - 1] ?? '')) top -= 1;
  return prose(lines.slice(top, at).join('\n'));
};
const messageComment = (message: string) => {
  const lines = curation.split('\n');
  const at = lines.indexOf(`message ${message} {`);
  expect(at, message).toBeGreaterThan(0);
  return above(lines, at);
};
const fieldComment = (message: string, field: string, src = curation) => {
  const lines = src.split('\n');
  const from = lines.indexOf(`message ${message} {`);
  expect(from, message).toBeGreaterThanOrEqual(0);
  const end = lines.findIndex((l, i) => i > from && l === '}');
  const at = lines.findIndex((l, i) => i > from && i < end && new RegExp(` ${field} = \\d+;$`).test(l));
  expect(at, `${message}.${field}`).toBeGreaterThan(0);
  return above(lines, at);
};

// name, number, type, explicit presence
const shape = (schema: DescMessage) =>
  schema.fields.map((f) => [
    f.name,
    f.number,
    f.fieldKind === 'scalar' ? f.scalar : f.fieldKind === 'enum' ? f.enum.typeName : f.fieldKind === 'message' ? f.message.typeName : f.fieldKind,
    f.proto.proto3Optional === true,
  ]);
const { STRING, UINT32, BOOL } = ScalarType;
const RECORD = 'coordinator.v1.HeightRecord';
const CARD = 'coordinator.v1.ProductCard';

const HEAD = '11111111-1111-4111-8111-111111111111';
const CHANGE = '22222222-2222-4222-8222-222222222222';
const REQUEST = '33333333-3333-4333-8333-333333333333';
const STATE = 'a'.repeat(64);
const record = { headId: HEAD, heightMm: 247, origin: HeightOrigin.CORRECTED, state: STATE, undoChangeId: CHANGE, changeId: CHANGE };

describe('CurationService (0.13.0): the surface', () => {
  it('has four unary methods with a request and a response of their own', () => {
    expect(CurationService.typeName).toBe('coordinator.v1.CurationService');
    expect(CurationService.methods.map((m) => [m.name, m.methodKind, m.input, m.output])).toEqual([
      ['GetCapabilities', 'unary', GetCapabilitiesRequestSchema, GetCapabilitiesResponseSchema],
      ['GetHeight', 'unary', GetHeightRequestSchema, GetHeightResponseSchema],
      ['SetHeight', 'unary', SetHeightRequestSchema, SetHeightResponseSchema],
      ['UndoHeight', 'unary', UndoHeightRequestSchema, UndoHeightResponseSchema],
    ]);
  });

  it.each<[string, DescMessage, unknown[]]>([
    ['GetCapabilitiesRequest', GetCapabilitiesRequestSchema, []],
    ['GetCapabilitiesResponse', GetCapabilitiesResponseSchema, [['can_correct_height', 1, BOOL, false]]],
    ['HeightRecord', HeightRecordSchema, [
      ['head_id', 1, STRING, false],
      ['height_mm', 2, UINT32, true],
      ['origin', 3, 'coordinator.v1.HeightOrigin', false],
      ['state', 4, STRING, false],
      ['undo_change_id', 5, STRING, false],
      ['change_id', 6, STRING, false],
    ]],
    ['GetHeightRequest', GetHeightRequestSchema, [['head_id', 1, STRING, false]]],
    ['GetHeightResponse', GetHeightResponseSchema, [['record', 1, RECORD, false]]],
    ['SetHeightRequest', SetHeightRequestSchema, [
      ['head_id', 1, STRING, false],
      ['height_mm', 2, UINT32, false],
      ['expected_state', 3, STRING, false],
      ['request_id', 4, STRING, false],
    ]],
    ['SetHeightResponse', SetHeightResponseSchema, [['record', 1, RECORD, false], ['card', 2, CARD, false]]],
    ['UndoHeightRequest', UndoHeightRequestSchema, [
      ['head_id', 1, STRING, false],
      ['change_id', 2, STRING, false],
      ['expected_state', 3, STRING, false],
      ['request_id', 4, STRING, false],
    ]],
    ['UndoHeightResponse', UndoHeightResponseSchema, [['record', 1, RECORD, false], ['card', 2, CARD, false]]],
  ])('%s: every field name, number, type and presence', (name, schema, expected) => {
    expect(schema.name).toBe(name);
    expect(shape(schema)).toEqual(expected);
  });

  it('declares nothing else, and HeightOrigin is UNSPECIFIED 0, NONE 1, LISTED 2, CORRECTED 3', () => {
    expect(file_coordinator_v1_curation.messages).toHaveLength(9);
    expect(file_coordinator_v1_curation.enums).toEqual([HeightOriginSchema]);
    expect(file_coordinator_v1_curation.services).toEqual([CurationService]);
    expect(HeightOriginSchema.values.map((v) => [v.name, v.number])).toEqual([
      ['HEIGHT_ORIGIN_UNSPECIFIED', 0],
      ['HEIGHT_ORIGIN_NONE', 1],
      ['HEIGHT_ORIGIN_LISTED', 2],
      ['HEIGHT_ORIGIN_CORRECTED', 3],
    ]);
  });

  it('lets no client say who it is: no message has a field for a person', () => {
    for (const m of file_coordinator_v1_curation.messages)
      for (const f of m.fields) expect(f.name, m.name).not.toMatch(/actor|sub$|user|person|account|email|name|token/);
    expect(header).toContain('The server takes the person from the signed-in session. No request has a field that names one, and none will be added.');
  });

  it('says height_mm for a height, never another word or unit', () => {
    const uints = [...decl(curation).matchAll(/uint32 (\w+) =/g)].map((m) => m[1]);
    expect(new Set(uints)).toEqual(new Set(['height_mm']));
    expect(decl(curation)).not.toMatch(/\b(mm|cm|height_cm|size_mm)\b/);
  });
});

describe('CurationService: values over the wire', () => {
  const roundTrip = (schema: DescMessage, init: Record<string, unknown>) => {
    const msg = create(schema, init);
    expect(equals(schema, msg, fromBinary(schema, toBinary(schema, msg)))).toBe(true);
    const json = toJson(schema, msg);
    expect(equals(schema, msg, fromJson(schema, json))).toBe(true);
    return json;
  };

  it('round-trips every request and response over binary and JSON', () => {
    const set = { headId: HEAD, heightMm: 247, expectedState: STATE, requestId: REQUEST };
    expect(roundTrip(SetHeightRequestSchema, set)).toEqual(set);
    const undo = { headId: HEAD, changeId: CHANGE, expectedState: STATE, requestId: REQUEST };
    expect(roundTrip(UndoHeightRequestSchema, undo)).toEqual(undo);
    expect(roundTrip(GetHeightRequestSchema, { headId: HEAD })).toEqual({ headId: HEAD });
    expect(roundTrip(GetHeightResponseSchema, { record })).toEqual({ record: { ...record, origin: 'HEIGHT_ORIGIN_CORRECTED' } });
    expect(roundTrip(GetCapabilitiesResponseSchema, { canCorrectHeight: true })).toEqual({ canCorrectHeight: true });
    for (const schema of [SetHeightResponseSchema, UndoHeightResponseSchema])
      expect(roundTrip(schema, { record, card: { headId: HEAD, heightMm: 247, heightCorrected: true } })).toMatchObject({ card: { heightCorrected: true } });
  });

  it('tells a saved change without a card from one with a card, and no height from a height', () => {
    const saved = fromBinary(SetHeightResponseSchema, toBinary(SetHeightResponseSchema, create(SetHeightResponseSchema, { record })));
    expect(saved.card).toBeUndefined();
    expect(saved.record?.changeId).toBe(CHANGE);
    const none = fromJson(HeightRecordSchema, { headId: HEAD, origin: 'HEIGHT_ORIGIN_NONE', state: STATE });
    expect([none.heightMm, none.undoChangeId, none.changeId]).toEqual([undefined, '', '']);
  });

  it('reads an empty capabilities answer as no', () => {
    expect(fromBinary(GetCapabilitiesResponseSchema, new Uint8Array()).canCorrectHeight).toBe(false);
  });
});

describe('ProductCard.height_corrected (0.13.0)', () => {
  it('is an optional bool at 18, the last field, and nothing shipped moved', () => {
    expect(shape(ProductCardSchema).at(-1)).toEqual(['height_corrected', 18, BOOL, true]);
    expect(ProductCardSchema.fields.map((f) => f.number)).toEqual(Array.from({ length: 18 }, (_, i) => i + 1));
  });

  it('is unset on a card from an older server, and true survives binary and JSON', () => {
    const older = fromBinary(ProductCardSchema, toBinary(ProductCardSchema, create(ProductCardSchema, { headId: HEAD, heightMm: 247 })));
    expect(older.heightCorrected).toBeUndefined();
    const card = create(ProductCardSchema, { headId: HEAD, heightMm: 247, heightCorrected: true });
    expect(fromBinary(ProductCardSchema, toBinary(ProductCardSchema, card)).heightCorrected).toBe(true);
    expect(toJson(ProductCardSchema, card)).toEqual({ headId: HEAD, heightMm: 247, heightCorrected: true } satisfies JsonValue);
  });

  it('says that the client draws exactly this height, and that the server never sends false', () => {
    const text = fieldComment('ProductCard', 'height_corrected', catalog);
    expect(text).toContain('The client then draws exactly height_mm and reads nothing into it: it does not take the number for centimetres and does not shrink the figure to what its picture allows.');
    expect(text).toContain('Unset otherwise, and always when height_mm is unset; the server never sends false.');
  });
});

// Each rule at the field it belongs to: [rule, where it stands, its words].
const RULES: [string, () => string, string][] = [
  ['refused means nothing written, never repaired', () => header, 'REFUSED means INVALID_ARGUMENT and nothing written. A refused value is never repaired: not trimmed, not rounded, not clamped.'],
  ['height_mm 1 to 2500', () => fieldComment('SetHeightRequest', 'height_mm'), 'REFUSED outside 1 to 2500; an unset field reads as 0 and is REFUSED too.'],
  ['an empty expected_state', () => fieldComment('SetHeightRequest', 'expected_state'), 'REFUSED when it is empty.'],
  ['change_id is a UUID', () => fieldComment('UndoHeightRequest', 'change_id'), 'REFUSED when it is not a UUID.'],
  ['an unknown product', () => header, 'NOT_FOUND head_id names no product. Never retry.'],
  ['a merged id is read as its survivor', () => fieldComment('GetHeightRequest', 'head_id'), 'The id of a product that was merged away is no error: the survivor is answered.'],
  ['a merged id is written as its survivor', () => fieldComment('SetHeightRequest', 'head_id'), 'The id of a product that was merged away is no error: the survivor is written and answered.'],
  ['an outdated state', () => fieldComment('SetHeightRequest', 'expected_state'), 'FAILED_PRECONDITION and nothing written. The client reads again and shows what stands there now; it never sends the change again by itself with the new state.'],
  ['a change that cannot be undone now', () => fieldComment('UndoHeightRequest', 'change_id'), 'FAILED_PRECONDITION and nothing written.'],
  ['a repeat with the same content', () => fieldComment('SetHeightRequest', 'request_id'), 'THE SAME request_id WITH THE SAME CONTENT writes nothing and answers with the change_id of the first time and the record of today.'],
  ['the same content is by the same person', () => fieldComment('SetHeightRequest', 'request_id'), 'the same RPC by the same person, the same product (a merged id and its survivor are the same) and every other field equal.'],
  ['a repeat with other content', () => fieldComment('SetHeightRequest', 'request_id'), 'THE SAME request_id WITH OTHER CONTENT is REFUSED.'],
  ['a repeated undo', () => fieldComment('UndoHeightRequest', 'request_id'), 'The same one with the same content writes nothing and answers with the change_id of the first time and the record of today; with other content it is REFUSED.'],
  ['a repeat is recognised before the state', () => messageComment('SetHeightRequest'), 'request_id: a repeat is answered here, before expected_state is looked at'],
  ['the same height again', () => messageComment('SetHeightRequest'), 'nothing is written and the answer is OK with an empty change_id.'],
  ['an empty change_id', () => fieldComment('HeightRecord', 'change_id'), 'An empty change_id is never a failure.'],
  ['retry only with the same request_id', () => header, 'Retry ONLY with the no answer at all same request_id and the same content'],
  ['an error on a repeat', () => header, 'This is said of this call only. After a lost answer, an error on the repeat does not say that the first call wrote nothing: read the height again before telling the person anything (GetHeight, or GetProducts after PERMISSION_DENIED).'],
  ['a repeat shows the height of today', () => fieldComment('HeightRecord', 'change_id'), 'On a repeat it says that the change was made, not that it still stands: show height_mm of this record, never the number that was typed.'],
  ['any other code', () => header, 'any other code UNKNOWN too. Not retried: read again with GetHeight.'],
  ['a missing card after a set', () => fieldComment('SetHeightResponse', 'card'), 'ABSENT WHEN IT COULD NOT BE READ, ALTHOUGH THE CHANGE WAS MADE: a missing card is not a failure.'],
  ['a missing card after an undo', () => fieldComment('UndoHeightResponse', 'card'), 'A missing card is not a failure.'],
  ['the right, on every call, one text', () => header, 'Everybody without an explicit yes, also when the question could not be answered, gets PERMISSION_DENIED with one fixed text, the same whatever the reason.'],
  ['the capabilities answer gives no right', () => header, 'GetCapabilities is only for showing the button: its answer gives nobody the right'],
  ['no answer means no', () => fieldComment('GetCapabilitiesResponse', 'can_correct_height'), 'True only on an explicit yes.'],
];

describe('curation.proto: the rules stand at their fields', () => {
  it.each(RULES)('%s', (_rule, where, words) => {
    expect(where()).toContain(words);
  });

  it('every field of a request that is checked says REFUSED', () => {
    for (const m of [GetHeightRequestSchema, SetHeightRequestSchema, UndoHeightRequestSchema])
      for (const f of m.fields) expect(fieldComment(m.name, f.name), `${m.name}.${f.name}`).toMatch(/REFUSED/);
  });
});

describe('the package around it', () => {
  it('ships and exports curation.proto and names the service', () => {
    expect(pkg.exports['./proto/coordinator/v1/curation.proto']).toBe('./proto/coordinator/v1/curation.proto');
    expect(pkg.description).toMatch(/CurationService/);
  });

  it('tells a client in the README what it must not read as a failure, and that a caret does not reach the version', () => {
    const text = prose(readme.slice(readme.indexOf('## Corrected heights'), readme.indexOf('## Two doctrines')));
    expect(text).toContain('(0.13.0, additive: a new file and field 18, nothing moved)');
    expect(text).toContain('an absent `card` (the change was made, read the card again)');
    expect(text).toContain('repeat only with the same `request_id`');
    expect(text).toContain('(`^0.12.0` stops before `0.13.0`)');
  });
});

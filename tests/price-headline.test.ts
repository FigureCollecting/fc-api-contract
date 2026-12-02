import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { create, equals, fromBinary, fromJson, toBinary, toJson, type JsonValue } from '@bufbuild/protobuf';
import { PriceHeadlineSchema, ProductCardSchema } from '../src/index.js';
import type { PriceHeadline } from '../src/index.js';
import { compareAmount, headlineVectors, shownAt, wellFormed, type HeadlineJson } from './support/price-headline-model.js';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');
const catalog = read('proto/coordinator/v1/catalog.proto');
const readme = read('README.md');
const pkg = JSON.parse(read('package.json')) as { exports: Record<string, string> };
const prose = (proto: string) => proto.replace(/^\s*(\/\/|\*) ?/gm, '').replace(/\s+/g, ' ');

const SURVIVOR = '5b0c7c7e-2f1d-4c1e-9a1b-3c4d5e6f7a8b';
const range: PriceHeadline = create(PriceHeadlineSchema, {
  fromAmount: '12800',
  fromCurrency: 'JPY',
  fromStore: 'amiami',
  toAmount: '129.99',
  toCurrency: 'USD',
  approxUsdFrom: '85.33',
  approxUsdTo: '129.99',
  fxMonth: '2026-11',
  asOf: '2026-12-01T09:00:00.000000Z',
  freshUntil: '2026-12-02T09:00:00.000000Z',
  storeCount: 3,
});

describe('PriceHeadline (0.11.0): the card\'s price, additive at ProductCard 17', () => {
  it('declares the eleven fields at 1 to 11, the three "to" fields optional and every amount a string', () => {
    expect(
      PriceHeadlineSchema.fields.map((f) => [f.name, f.number, f.fieldKind === 'scalar' ? f.scalar : f.fieldKind, f.proto.proto3Optional === true]),
    ).toEqual([
      ['from_amount', 1, 9, false],
      ['from_currency', 2, 9, false],
      ['from_store', 3, 9, false],
      ['to_amount', 4, 9, true],
      ['to_currency', 5, 9, true],
      ['approx_usd_from', 6, 9, false],
      ['approx_usd_to', 7, 9, true],
      ['fx_month', 8, 9, false],
      ['as_of', 9, 9, false],
      ['fresh_until', 10, 9, false],
      ['store_count', 11, 13, false],
    ]);
  });

  it('adds price_headline to ProductCard at 17 as an optional PriceHeadline, nothing shipped moved', () => {
    const f = ProductCardSchema.fields.find((x) => x.name === 'price_headline')!;
    expect([f.number, f.fieldKind]).toEqual([17, 'message']);
    expect(f.fieldKind === 'message' && f.message).toBe(PriceHeadlineSchema);
    expect(ProductCardSchema.fields.map((x) => x.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
  });

  it('round-trips a range headline on a card over binary and JSON, amounts unchanged as strings', () => {
    const card = create(ProductCardSchema, { headId: SURVIVOR, priceHeadline: range });
    const bin = fromBinary(ProductCardSchema, toBinary(ProductCardSchema, card));
    expect(bin.priceHeadline).toEqual(range);
    expect(equals(ProductCardSchema, card, fromJson(ProductCardSchema, toJson(ProductCardSchema, card)))).toBe(true);
    const exact = create(PriceHeadlineSchema, { ...range, fromAmount: '999999999999.99', approxUsdFrom: '0.01' });
    expect(fromBinary(PriceHeadlineSchema, toBinary(PriceHeadlineSchema, exact))).toEqual(exact);
  });

  it('decodes a card from an older server (no field 17) with no headline, and a from-only headline with no "to" fields', () => {
    const older = fromBinary(ProductCardSchema, toBinary(ProductCardSchema, create(ProductCardSchema, { headId: SURVIVOR })));
    expect(older.priceHeadline).toBeUndefined();
    const fromOnly = create(PriceHeadlineSchema, { ...range, toAmount: undefined, toCurrency: undefined, approxUsdTo: undefined });
    const json = toJson(PriceHeadlineSchema, fromOnly) as Record<string, JsonValue>;
    expect(Object.keys(json).filter((k) => k.startsWith('to') || k === 'approxUsdTo')).toEqual([]);
    const back = fromBinary(PriceHeadlineSchema, toBinary(PriceHeadlineSchema, fromOnly));
    expect([back.toAmount, back.toCurrency, back.approxUsdTo]).toEqual([undefined, undefined, undefined]);
  });
});

describe('golden/price-headline-vectors.json', () => {
  const cases = headlineVectors.cases;
  const named = (n: string) => cases.find((c) => c.name.startsWith(n));

  it('has the single edition, the range and the absent headline, each shown as stated', () => {
    expect(named('single edition')?.checks.some((k) => k.expect.shown === 'from')).toBe(true);
    expect(named('range')?.checks.some((k) => k.expect.shown === 'range')).toBe(true);
    expect(named('absent')?.headline).toBeNull();
    expect(named('absent')?.checks.every((k) => k.expect.shown === 'none')).toBe(true);
  });

  it('decodes every headline strictly as proto JSON and round-trips it over binary', () => {
    for (const c of cases.filter((k) => k.headline !== null)) {
      const msg = fromJson(PriceHeadlineSchema, c.headline as JsonValue);
      expect(equals(PriceHeadlineSchema, msg, fromBinary(PriceHeadlineSchema, toBinary(PriceHeadlineSchema, msg))), c.name).toBe(true);
      expect(toJson(PriceHeadlineSchema, msg), c.name).toEqual(c.headline);
    }
  });

  it('marks each headline well formed or not as the rules say, and shows each check as the reference reading does', () => {
    for (const c of cases) {
      expect(c.headline !== null && wellFormed(c.headline), c.name).toBe(c.wellFormed);
      expect(c.checks.length, c.name).toBeGreaterThan(0);
      for (const k of c.checks) expect(shownAt(c.headline, k.at), `${c.name} @ ${k.at}`).toEqual(k.expect);
    }
  });

  it('hides a headline at fresh_until and after, and shows it just before', () => {
    const c = named('stale offline')!;
    const until = Date.parse(c.headline!.freshUntil!);
    const at = (ms: number) => c.checks.find((k) => Date.parse(k.at) === ms);
    expect(at(until - 1)?.expect.shown).toBe('from');
    expect(at(until)?.expect.shown).toBe('none');
    expect(c.checks.some((k) => Date.parse(k.at) > until && k.expect.shown === 'none')).toBe(true);
  });

  it('covers each malformed shape a reader must treat as absent', () => {
    const bad = cases.filter((c) => c.headline !== null && !c.wellFormed).map((c) => c.name.replace(/^malformed: /, ''));
    for (const need of ['to_amount without approx_usd_to', 'approx_usd_to not above approx_usd_from', 'an exponent', 'a zero amount', 'fx_month 13', 'store_count 0', 'fresh_until not after as_of', 'as_of not canonical', 'currency in lowercase'])
      expect(bad.some((n) => n.startsWith(need)), need).toBe(true);
    for (const c of cases.filter((k) => k.headline !== null && !k.wellFormed)) for (const k of c.checks) expect(k.expect.shown, c.name).toBe('none');
  });

  it('has a range whose native currencies differ, ranked on approximate USD', () => {
    const c = named('range')!;
    expect(c.headline!.fromCurrency).not.toBe(c.headline!.toCurrency);
    expect(compareAmount(c.headline!.approxUsdTo!, c.headline!.approxUsdFrom!)).toBe(1);
  });
});

describe('reference reading: exact amount order', () => {
  it('orders decimal strings exactly, past float precision and across scales', () => {
    expect(compareAmount('999999999999.99', '999999999999.98')).toBe(1);
    expect(compareAmount('0.01', '0.010')).toBe(0);
    expect(compareAmount('9.5', '10')).toBe(-1);
    expect(compareAmount('10', '9.99')).toBe(1);
    expect(compareAmount('85.3', '85.33')).toBe(-1);
  });

  it('treats a headline missing a required field as not well formed', () => {
    const base: HeadlineJson = toJson(PriceHeadlineSchema, range) as HeadlineJson;
    for (const k of ['fromAmount', 'fromCurrency', 'fromStore', 'approxUsdFrom', 'fxMonth', 'asOf', 'freshUntil', 'storeCount'] as const) {
      const h = { ...base };
      delete h[k];
      expect(wellFormed(h), k).toBe(false);
    }
    expect(wellFormed({ ...base, fromStore: ' amiami' })).toBe(false);
    expect(wellFormed({ ...base, toCurrency: 'usd' })).toBe(false);
    expect(wellFormed(base)).toBe(true);
  });
});

describe('catalog.proto and README: the price headline', () => {
  const header = prose(catalog.slice(0, catalog.indexOf('syntax = "proto3";')));
  const doc = prose(catalog.slice(catalog.indexOf('// PriceHeadline — '), catalog.indexOf('uint32 store_count = 11;')));

  it('says in the header that prices are not entitlement-gated, a card is cached offline, and fresh_until bounds the headline', () => {
    expect(header).toContain('PRICES (0.11.0).');
    expect(header).toContain('Prices are not entitlement-gated, unlike inventory');
    expect(header).toContain('A card is cached on the phone, so a headline carries fresh_until, and a client never shows one at or after its fresh_until, online or offline.');
    expect(header).toContain('An absent price_headline means no confident price: never a stale or last-known one in its place.');
  });

  it('states the rule the headline carries and what a reader does with a malformed one', () => {
    expect(doc).toContain('the lowest price that is truly available, paid in full and confidently matched');
    expect(doc).toContain('the highest of the per-edition lowest prices, never the highest single offer');
    expect(doc).toContain('Never a range for a head whose own listing covers several editions it cannot tell apart.');
    expect(doc).toContain('Deposits never count; shipping and duty are never added.');
    expect(doc).toContain('fresh_until is the earliest instant at which the price read or the availability read behind X or Y leaves its freshness horizon');
    expect(doc).toContain('A reader that finds any rule below broken treats the whole headline as absent; it never repairs or guesses.');
    expect(doc).toContain('Amounts are decimal strings: digits, an optional point and digits, no sign, no exponent, no grouping, and above zero. A client never does float arithmetic on an amount it shows.');
    expect(doc).toContain('The server sends no headline whose fx_month is more than two months before the month of as_of.');
  });

  it('README names the field, the rule and the vectors, and package.json exports them', () => {
    const text = readme.replace(/\s+/g, ' ');
    expect(text).toContain('## Price headline');
    expect(text).toContain('`ProductCard.price_headline` (0.11.0, additive: field 17, a `PriceHeadline`, nothing moved)');
    expect(text).toContain('golden/price-headline-vectors.json');
    expect(pkg.exports['./golden/price-headline-vectors.json']).toBe('./golden/price-headline-vectors.json');
  });
});

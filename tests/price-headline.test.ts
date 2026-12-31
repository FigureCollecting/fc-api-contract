import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { create, equals, fromBinary, fromJson, toBinary, toJson, type JsonValue } from '@bufbuild/protobuf';
import { PriceHeadlineSchema, ProductCardSchema, parseVersion } from '../src/index.js';
import type { PriceHeadline } from '../src/index.js';
import { INSTANT, compareAmount, headlineVectors, shownAt, wellFormed, type HeadlineJson } from './support/price-headline-model.js';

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
  toStore: 'solaris',
  approxUsdFrom: '85.33',
  approxUsdTo: '129.99',
  fxMonth: '2026-11',
  asOf: '2026-12-01T09:00:00.000000Z',
  freshUntil: '2026-12-02T09:00:00.000000Z',
  storeCount: 3,
});

describe('PriceHeadline (0.10.0): the card\'s price, additive at ProductCard 17', () => {
  it('declares the twelve fields at 1 to 12, the four "to" fields optional and every amount a string', () => {
    expect(
      PriceHeadlineSchema.fields.map((f) => [f.name, f.number, f.fieldKind === 'scalar' ? f.scalar : f.fieldKind, f.proto.proto3Optional === true]),
    ).toEqual([
      ['from_amount', 1, 9, false],
      ['from_currency', 2, 9, false],
      ['from_store', 3, 9, false],
      ['to_amount', 4, 9, true],
      ['to_currency', 5, 9, true],
      ['to_store', 12, 9, true],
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
    expect(ProductCardSchema.fields.map((x) => x.number).filter((n) => n <= 17)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17]);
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
    const fromOnly = create(PriceHeadlineSchema, { ...range, toAmount: undefined, toCurrency: undefined, toStore: undefined, approxUsdTo: undefined });
    const json = toJson(PriceHeadlineSchema, fromOnly) as Record<string, JsonValue>;
    expect(Object.keys(json).filter((k) => k.startsWith('to') || k === 'approxUsdTo')).toEqual([]);
    const back = fromBinary(PriceHeadlineSchema, toBinary(PriceHeadlineSchema, fromOnly));
    expect([back.toAmount, back.toCurrency, back.toStore, back.approxUsdTo]).toEqual([undefined, undefined, undefined, undefined]);
  });
});

// Readers that each forgive one thing the contract does not, as the headline they act on, keyed by the
// golden case that must catch them. A consumer that makes the same mistake fails the same case.
type View = (h: HeadlineJson) => HeadlineJson;
type TextField = Exclude<keyof HeadlineJson, 'storeCount'>;
const on = (k: TextField, f: (s: string) => string): View => (h) => (h[k] === undefined ? h : { ...h, [k]: f(h[k]) });
const drop = (h: HeadlineJson, gone: (k: string, v: unknown) => boolean): HeadlineJson =>
  Object.fromEntries(Object.entries(h).filter(([k, v]) => !gone(k, v)));
const unexponent = (s: string) => (/e/i.test(s) ? String(Number(s)) : s);
const assumeZ = (s: string) => (s.endsWith('Z') ? s : `${s}Z`);
const micros = (ms: number) => new Date(ms).toISOString().replace('Z', '000Z');
const cents = (s: string) => Number(s).toFixed(2);
const LOOSE_READERS: Record<string, View> = {
  'limit of 30 days: shown with a three-week-old as_of': (h) => {
    const cap = micros(Date.parse(h.asOf!) + 72 * 3_600_000);
    return h.freshUntil! > cap ? { ...h, freshUntil: cap } : h;
  },
  'range past float precision: approx_usd_to one cent above': (h) => on('approxUsdTo', cents)(on('approxUsdFrom', cents)(h)),
  'malformed: a sign in from_amount': on('fromAmount', (s) => s.replace(/^-/, '')),
  'malformed: a trailing point in from_amount': on('fromAmount', (s) => s.replace(/\.$/, '')),
  'malformed: grouping in from_amount': on('fromAmount', (s) => s.replaceAll(',', '')),
  'malformed: a leading zero in from_amount': on('fromAmount', (s) => s.replace(/^0+(?=[0-9])/, '')),
  'malformed: from_amount empty (absent on the wire)': (h) => ({ fromAmount: '1', ...h }),
  'malformed: an exponent in to_amount': on('toAmount', unexponent),
  'malformed: an exponent in approx_usd_from, no to fields': on('approxUsdFrom', unexponent),
  'malformed: to_currency in lowercase': on('toCurrency', (s) => s.toUpperCase()),
  'malformed: to_amount without to_currency': (h) => (h.toAmount === undefined ? h : { toCurrency: 'USD', ...h }),
  'malformed: approx_usd_to without to_amount': (h) => (h.approxUsdTo === undefined ? h : { toAmount: h.approxUsdTo, ...h }),
  'malformed: the other to fields without to_store': (h) => (h.toAmount === undefined ? h : { toStore: 'solaris', ...h }),
  'malformed: to_store without the other to fields': (h) => (h.toAmount === undefined ? drop(h, (k) => k === 'toStore') : h),
  'malformed: to_store empty': on('toStore', (s) => s || 'solaris'),
  'malformed: the to fields set but empty': (h) => drop(h, (_k, v) => v === ''),
  'malformed: from_store empty (absent on the wire)': (h) => ({ fromStore: 'amiami', ...h }),
  'malformed: as_of without a zone': on('asOf', assumeZ),
  'malformed: fresh_until without a zone': on('freshUntil', assumeZ),
  'malformed: fresh_until with an offset': on('freshUntil', (s) => s.replace(/[+-][0-9]{2}:[0-9]{2}$/, 'Z')),
  'malformed: as_of on a day that does not exist': on('asOf', (s) => (INSTANT.test(s) ? micros(Date.parse(s)) : s)),
};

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

  it.each(Object.entries(LOOSE_READERS))('catches a reader that forgives: %s', (name, view) => {
    const caught = cases.filter((c) => c.headline !== null && c.checks.some((k) => !isDeepStrictEqual(shownAt(view(c.headline!), k.at), k.expect)));
    expect(caught.map((c) => c.name)).toContain(name);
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
    expect(wellFormed({ ...base, toStore: 'solaris ' })).toBe(false);
    expect(wellFormed(base)).toBe(true);
  });

  it('refuses an instant that does not exist, as parseVersion does', () => {
    const base: HeadlineJson = toJson(PriceHeadlineSchema, range) as HeadlineJson;
    for (const asOf of ['2026-02-30T09:00:00.000000Z', '2026-04-31T09:00:00.000000Z', '2026-11-30T24:00:00.000000Z']) {
      expect(parseVersion(asOf), asOf).toBeUndefined();
      expect(wellFormed({ ...base, asOf }), asOf).toBe(false);
    }
    expect(wellFormed({ ...base, freshUntil: '2027-02-30T09:00:00.000000Z' })).toBe(false);
  });
});

describe('catalog.proto and README: the price headline', () => {
  const header = prose(catalog.slice(0, catalog.indexOf('syntax = "proto3";')));
  const doc = prose(catalog.slice(catalog.indexOf('// PriceHeadline — '), catalog.indexOf('uint32 store_count = 11;')));

  it('says in the header that prices are not entitlement-gated, the age limit is the server\'s, and as_of and fresh_until carry it', () => {
    expect(header).toContain('PRICES (0.10.0).');
    expect(header).toContain('Prices are not entitlement-gated, unlike inventory.');
    expect(header).toContain('How old a price may be is the server\'s setting and can change: a client assumes no number of days.');
    expect(header).toContain('It shows the price\'s age from as_of, and never shows a headline at or after its fresh_until, online or offline.');
    expect(header).toContain('An absent price_headline means no confident price within that limit: the client shows none, never an older one it holds.');
  });

  it('promises no fixed age, no same headline for every viewer and no single place where prices are combined', () => {
    const all = `${prose(catalog)} ${readme.replace(/\s+/g, ' ')}`;
    for (const gone of ['fresh read', 'freshness horizon', 'last-known', 'never a stale one', 'every viewer is sent the same', 'the only place prices are combined', '72 hours', '72-hour', 'PRICES (0.11.0', 'PriceHeadline, 0.11.0', 'price_headline` (0.11.0', 'edition (0.11.0'])
      expect(all, gone).not.toContain(gone);
  });

  it('states the rule the headline carries and what a reader does with a malformed one', () => {
    expect(doc).toContain('the lowest price in new condition that is truly available, paid in full and confidently matched');
    expect(doc).toContain('orderable at its last read, with the price read and the availability read both within the server\'s age limit');
    expect(doc).toContain('it is sent only when approx_usd_to, as sent, is above approx_usd_from, so when the editions cost the same or round to the same US cent the to fields are absent and the card reads "from X".');
    expect(doc).toContain('to_amount, to_currency, to_store and approx_usd_to are all set or all unset');
    expect(doc).toContain('from_store is not empty, nor is to_store when set');
    expect(doc).toContain('The age a client shows is counted from it.');
    expect(doc).toContain('the highest of the per-edition lowest prices, never the highest single offer');
    expect(doc).toContain('Never a range for a head whose own listing covers several editions it cannot tell apart.');
    expect(doc).toContain('Deposits never count; shipping and duty are never added.');
    expect(doc).toContain('fresh_until is the earliest instant at which the price read or the availability read behind X or Y reaches the server\'s age limit');
    expect(doc).toContain('A reader that finds any rule below broken treats the whole headline as absent; it never repairs or guesses.');
    expect(doc).toContain('Amounts are decimal strings: digits, an optional point and digits, no zero before another digit of the whole part, no sign, no exponent, no grouping, and above zero. A client never does float arithmetic on an amount it shows.');
    expect(doc).toContain('The server sends no headline whose fx_month is more than two months before the month of as_of.');
  });

  it('README names the field, the rule and the vectors, and package.json exports them', () => {
    const text = readme.replace(/\s+/g, ' ');
    expect(text).toContain('## Price headline');
    expect(text).toContain('`ProductCard.price_headline` (0.10.0, additive: field 17, a `PriceHeadline`, nothing moved)');
    expect(text).toContain('golden/price-headline-vectors.json');
    expect(pkg.exports['./golden/price-headline-vectors.json']).toBe('./golden/price-headline-vectors.json');
  });
});

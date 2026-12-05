// golden/price-headline-vectors.json, typed, and a reference reading of catalog.proto PriceHeadline:
// which headlines are well formed, and what a client shows for one at a given instant.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseVersion } from '../../src/index.js';

// The proto JSON form of PriceHeadline (camelCase; an unset optional field is absent).
export interface HeadlineJson {
  fromAmount?: string;
  fromCurrency?: string;
  fromStore?: string;
  toAmount?: string;
  toCurrency?: string;
  toStore?: string;
  approxUsdFrom?: string;
  approxUsdTo?: string;
  fxMonth?: string;
  asOf?: string;
  freshUntil?: string;
  storeCount?: number;
}

export type Shown =
  | { shown: 'none' }
  | { shown: 'from'; approxUsdFrom: string }
  | { shown: 'range'; approxUsdFrom: string; approxUsdTo: string };

export interface HeadlineCase {
  name: string;
  headline: HeadlineJson | null;
  wellFormed: boolean;
  checks: { at: string; expect: Shown }[];
}

export interface HeadlineVectors {
  $comment: string;
  cases: HeadlineCase[];
}

export const AMOUNT = /^(0|[1-9][0-9]*)(\.[0-9]+)?$/;
export const CURRENCY = /^[A-Z]{3}$/;
export const FX_MONTH = /^[0-9]{4}-(0[1-9]|1[0-2])$/;
export const INSTANT = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{6}Z$/;

const positive = (s: string | undefined): s is string => s !== undefined && AMOUNT.test(s) && /[1-9]/.test(s);
const instant = (s: string | undefined): s is string => s !== undefined && INSTANT.test(s) && parseVersion(s) !== undefined;
const store = (s: string | undefined): s is string => s !== undefined && s !== '' && s.trim() === s;

// Exact comparison of two AMOUNT strings, never through a float.
export const compareAmount = (a: string, b: string): number => {
  const [ai, af = ''] = a.split('.') as [string, string?];
  const [bi, bf = ''] = b.split('.') as [string, string?];
  if (ai.length !== bi.length) return ai.length < bi.length ? -1 : 1;
  const width = Math.max(af.length, bf.length);
  const x = ai + af.padEnd(width, '0');
  const y = bi + bf.padEnd(width, '0');
  return x === y ? 0 : x < y ? -1 : 1;
};

// The rules a well-formed headline keeps; a reader treats one that breaks any of them as absent.
export const wellFormed = (h: HeadlineJson): boolean => {
  if (!positive(h.fromAmount) || !positive(h.approxUsdFrom)) return false;
  if (h.fromCurrency === undefined || !CURRENCY.test(h.fromCurrency)) return false;
  if (!store(h.fromStore)) return false;
  if (h.fxMonth === undefined || !FX_MONTH.test(h.fxMonth)) return false;
  if (!instant(h.asOf) || !instant(h.freshUntil) || Date.parse(h.freshUntil) <= Date.parse(h.asOf)) return false;
  if (h.storeCount === undefined || h.storeCount < 1) return false;
  const to = [h.toAmount, h.toCurrency, h.toStore, h.approxUsdTo];
  if (to.every((v) => v === undefined)) return true;
  if (to.some((v) => v === undefined)) return false;
  if (!positive(h.toAmount) || !CURRENCY.test(h.toCurrency!) || !store(h.toStore) || !positive(h.approxUsdTo)) return false;
  return compareAmount(h.approxUsdTo, h.approxUsdFrom) > 0;
};

export const shownAt = (h: HeadlineJson | null, at: string): Shown => {
  if (h === null || !wellFormed(h)) return { shown: 'none' };
  if (Date.parse(at) >= Date.parse(h.freshUntil!)) return { shown: 'none' };
  if (h.approxUsdTo !== undefined) return { shown: 'range', approxUsdFrom: h.approxUsdFrom!, approxUsdTo: h.approxUsdTo };
  return { shown: 'from', approxUsdFrom: h.approxUsdFrom! };
};

export const headlineVectors = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../golden/price-headline-vectors.json', import.meta.url)), 'utf8'),
) as HeadlineVectors;

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { OLD_CATALOG_DESC, OLD_CATALOG_SHA256, oldMessage, oldMessageNames } from './support/catalog-v0.10.0.js';
import { describe, expect, it } from 'vitest';
import { ScalarType, create, equals, fromBinary, fromJson, toBinary, toJson, type DescField } from '@bufbuild/protobuf';
import {
  CatalogService,
  ContactBandSchema,
  ImageMaskSchema,
  ImageTierSchema,
  KnownImageListSchema,
  ProductImageSchema,
  ProductImagesSchema,
  file_coordinator_v1_catalog,
  GetProductImagesRequestSchema,
  GetProductImagesResponseSchema,
  GetProductsRequestSchema,
  GetProductsResponseSchema,
  CardTextSchema,
  ProductCardSchema,
  ProductKind,
  ProductKindSchema,
  SearchProductsRequestSchema,
  SearchProductsResponseSchema,
  type KnownImageList,
} from '../src/index.js';

const SURVIVOR = '5b0c7c7e-2f1d-4c1e-9a1b-3c4d5e6f7a8b';
const MERGED = '1d2e3f40-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const AS_OF = '2026-09-14T11:30:00.123456Z';

const card = {
  headId: SURVIVOR,
  requestedAs: [{ ref: { case: 'headId' as const, value: MERGED } }],
  title: { value: 'Hatsune Miku 1/7 Symphony 2025', asOf: AS_OF },
  manufacturer: { value: 'Good Smile Company', asOf: AS_OF },
  series: { value: 'Character Vocal Series', asOf: AS_OF },
  character: { value: 'Hatsune Miku', asOf: AS_OF },
  scale: { value: '1/7', asOf: AS_OF },
  releaseYm: { value: '2026-08', asOf: AS_OF },
  gtin14s: ['04580590212345'],
  contentLevel: { value: 'general', asOf: AS_OF },
  derivativeIds: ['a'.repeat(64)],
};

describe('CatalogService', () => {
  it('exposes GetProducts, GetProductImages and SearchProducts', () => {
    expect(CatalogService.typeName).toBe('coordinator.v1.CatalogService');
    expect(Object.keys(CatalogService.method).sort()).toEqual(['getProductImages', 'getProducts', 'searchProducts']);
    expect(CatalogService.method.getProducts.input).toBe(GetProductsRequestSchema);
    expect(CatalogService.method.getProducts.output).toBe(GetProductsResponseSchema);
  });
});

describe('GetProducts', () => {
  it('round-trips a mixed batch of refs with paging fields', () => {
    const msg = create(GetProductsRequestSchema, {
      refs: [
        { ref: { case: 'headId', value: SURVIVOR } },
        { ref: { case: 'gtin14', value: '04580590212345' } },
        { ref: { case: 'sourceItem', value: { site: 'mfc', nativeId: '1144' } } },
      ],
      pageSize: 50,
      pageToken: 'opaque',
    });
    const decoded = fromBinary(GetProductsRequestSchema, toBinary(GetProductsRequestSchema, msg));

    expect(equals(GetProductsRequestSchema, msg, decoded)).toBe(true);
    expect(decoded.refs.map((r) => r.ref.case)).toEqual(['headId', 'gtin14', 'sourceItem']);
  });

  it('round-trips a card that answers a redirected ref with the survivor', () => {
    const msg = create(ProductCardSchema, card);
    const decoded = fromJson(ProductCardSchema, toJson(ProductCardSchema, msg));

    expect(equals(ProductCardSchema, msg, decoded)).toBe(true);
    // The holding is keyed on the merged id; the card names the survivor and
    // echoes the ref it answers, which is how the client maps one to the other.
    expect(decoded.headId).toBe(SURVIVOR);
    expect(decoded.requestedAs[0]?.ref).toEqual({ case: 'headId', value: MERGED });
    expect(decoded.title?.asOf).toBe(AS_OF);
  });

  it('keeps an unknown field absent rather than empty', () => {
    const decoded = fromBinary(ProductCardSchema, toBinary(ProductCardSchema, create(ProductCardSchema, { headId: SURVIVOR })));

    expect(decoded.character).toBeUndefined();
    expect(decoded.contentLevel).toBeUndefined();
  });

  it('carries the physical dimensions in whole millimetres, unset when unknown', () => {
    const sized = create(ProductCardSchema, { ...card, heightMm: 470, widthMm: 250, depthMm: 210 });
    const decoded = fromBinary(ProductCardSchema, toBinary(ProductCardSchema, sized));
    expect([decoded.heightMm, decoded.widthMm, decoded.depthMm]).toEqual([470, 250, 210]);
    expect(equals(ProductCardSchema, sized, fromJson(ProductCardSchema, toJson(ProductCardSchema, sized)))).toBe(true);

    const unknown = fromBinary(ProductCardSchema, toBinary(ProductCardSchema, create(ProductCardSchema, card)));
    expect([unknown.heightMm, unknown.widthMm, unknown.depthMm]).toEqual([undefined, undefined, undefined]);
    const dims = ProductCardSchema.fields.filter((f) => /_mm$/.test(f.name));
    expect(dims.map((f) => [f.name, f.number, f.scalar, f.proto.proto3Optional])).toEqual([
      ['height_mm', 12, ScalarType.UINT32, true],
      ['width_mm', 13, ScalarType.UINT32, true],
      ['depth_mm', 14, ScalarType.UINT32, true],
    ]);
  });

  it('carries the product kind and the source\'s category, both unset when unknown (FIGURES-ONLY-1)', () => {
    const goods = create(ProductCardSchema, { ...card, kind: ProductKind.GOODS, category: { value: 'Linens', asOf: AS_OF } });
    const decoded = fromBinary(ProductCardSchema, toBinary(ProductCardSchema, goods));
    expect(decoded.kind).toBe(ProductKind.GOODS);
    expect(decoded.category).toEqual(expect.objectContaining({ value: 'Linens', asOf: AS_OF }));
    expect(equals(ProductCardSchema, goods, fromJson(ProductCardSchema, toJson(ProductCardSchema, goods)))).toBe(true);

    // an older writer's card, or one the spine could not classify: both absent, never a default
    const unknown = fromBinary(ProductCardSchema, toBinary(ProductCardSchema, create(ProductCardSchema, card)));
    expect(unknown.kind).toBeUndefined();
    expect(unknown.category).toBeUndefined();
  });

  it('declares kind as an optional enum at 15 and category as a CardText at 16, additive after the dimensions', () => {
    const kind = ProductCardSchema.fields.find((f) => f.name === 'kind')!;
    expect([kind.number, kind.fieldKind, kind.proto.proto3Optional]).toEqual([15, 'enum', true]);
    expect(kind.enum).toBe(ProductKindSchema);
    const category = ProductCardSchema.fields.find((f) => f.name === 'category')!;
    expect([category.number, category.fieldKind]).toEqual([16, 'message']);
    expect(category.message).toBe(CardTextSchema);
    // nothing already shipped moved
    expect(ProductCardSchema.fields.filter((f) => f.number <= 14).map((f) => [f.name, f.number])).toEqual([
      ['head_id', 1], ['requested_as', 2], ['title', 3], ['manufacturer', 4], ['series', 5], ['character', 6], ['scale', 7], ['release_ym', 8],
      ['gtin14s', 9], ['content_level', 10], ['derivative_ids', 11], ['height_mm', 12], ['width_mm', 13], ['depth_mm', 14],
    ]);
  });

  it('names the kinds: unspecified, figure, goods, media, at 0 to 3', () => {
    expect(ProductKindSchema.values.map((v) => [v.name, v.number])).toEqual([
      ['PRODUCT_KIND_UNSPECIFIED', 0],
      ['PRODUCT_KIND_FIGURE', 1],
      ['PRODUCT_KIND_GOODS', 2],
      ['PRODUCT_KIND_MEDIA', 3],
    ]);
    expect([ProductKind.UNSPECIFIED, ProductKind.FIGURE, ProductKind.GOODS, ProductKind.MEDIA]).toEqual([0, 1, 2, 3]);
  });

  it('survives a kind from a newer server as the raw number (proto3 enums are open)', () => {
    const newer = fromBinary(ProductCardSchema, toBinary(ProductCardSchema, create(ProductCardSchema, { ...card, kind: 99 as ProductKind })));
    expect(newer.kind).toBe(99);
  });

  it('documents what an unset kind means and where the category comes from', () => {
    const text = readFileSync(new URL('../proto/coordinator/v1/catalog.proto', import.meta.url), 'utf8');
    expect(text).toMatch(/enum ProductKind/);
    expect(text).toMatch(/Unset means unknown[\s\S]*shows the product as a figure/i);
    expect(text).toMatch(/source's own category name/i);
  });

  it('carries no inventory field on the card', () => {
    const names = ProductCardSchema.fields.map((f) => f.name);
    expect(names.some((n) => /inventory|stock|quantity/i.test(n))).toBe(false);
  });

  it('round-trips a page with the first-page unresolved list and a continuation', () => {
    const msg = create(GetProductsResponseSchema, {
      products: [card],
      unresolved: [{ ref: { case: 'gtin14', value: '00000000000000' } }],
      nextPageToken: 'next',
    });
    const decoded = fromBinary(GetProductsResponseSchema, toBinary(GetProductsResponseSchema, msg));

    expect(equals(GetProductsResponseSchema, msg, decoded)).toBe(true);
    expect(decoded.nextPageToken).toBe('next');
    expect(decoded.unresolved).toHaveLength(1);
  });
});

describe('GetProductImages', () => {
  it('round-trips derivative refs only', () => {
    const req = create(GetProductImagesRequestSchema, { headIds: [SURVIVOR], pageSize: 0, pageToken: '' });
    expect(equals(GetProductImagesRequestSchema, req, fromBinary(GetProductImagesRequestSchema, toBinary(GetProductImagesRequestSchema, req)))).toBe(true);

    const res = create(GetProductImagesResponseSchema, {
      products: [{
        headId: SURVIVOR,
        images: [{ derivativeId: 'b'.repeat(64), role: 'primary', primary: true, contentType: 'image/webp', width: 800, height: 1200, url: '' }],
      }],
      nextPageToken: '',
    });
    const decoded = fromBinary(GetProductImagesResponseSchema, toBinary(GetProductImagesResponseSchema, res));

    expect(equals(GetProductImagesResponseSchema, res, decoded)).toBe(true);
    const imageFields = GetProductImagesResponseSchema.fields[0]!.message!.fields[1]!.message!.fields.map((f) => f.name);
    expect(imageFields.some((n) => /original|capture|object_key/i.test(n))).toBe(false);
  });

  it('round-trips the mask reference and the grounding fields, all optional', () => {
    const full = create(ProductImageSchema, {
      derivativeId: 'b'.repeat(64),
      role: 'primary',
      primary: true,
      contentType: 'image/webp',
      width: 600,
      height: 800,
      url: 'https://images.figurecollecting.com/d/bb',
      mask: { maskId: 'c'.repeat(64), contentType: 'image/png', url: 'https://images.figurecollecting.com/m/cc' },
      bottomMarginFrac: 0.08,
      contactBand: { centerXFrac: 0.42, widthFrac: 0.31 },
      thumbhash: new Uint8Array([0x1b, 0x08, 0x06, 0x0d, 0x82, 0x77, 0x87, 0x78]),
      dominantColor: '#112233',
    });
    for (const decoded of [
      fromBinary(ProductImageSchema, toBinary(ProductImageSchema, full)),
      fromJson(ProductImageSchema, toJson(ProductImageSchema, full)),
    ]) {
      expect(equals(ProductImageSchema, full, decoded)).toBe(true);
      expect(decoded.bottomMarginFrac).toBe(0.08);
      expect(decoded.contactBand).toMatchObject({ centerXFrac: 0.42, widthFrac: 0.31 });
      expect(decoded.mask?.maskId).toBe('c'.repeat(64));
    }

    const bare = fromBinary(ProductImageSchema, toBinary(ProductImageSchema, create(ProductImageSchema, { derivativeId: 'b'.repeat(64) })));
    expect(bare.mask).toBeUndefined();
    expect(bare.bottomMarginFrac).toBeUndefined();
    expect(bare.contactBand).toBeUndefined();
    expect(bare.thumbhash).toHaveLength(0);
    expect(bare.dominantColor).toBe('');

    // A zero margin is a measurement (the figure touches the bottom edge), so it survives the wire.
    const grounded = fromBinary(ProductImageSchema, toBinary(ProductImageSchema, create(ProductImageSchema, { bottomMarginFrac: 0 })));
    expect(grounded.bottomMarginFrac).toBe(0);
  });

  it('adds the image fields on new numbers only', () => {
    const numbers = Object.fromEntries(ProductImageSchema.fields.map((f) => [f.name, f.number]));
    expect(numbers).toEqual({
      derivative_id: 1, role: 2, primary: 3, content_type: 4, width: 5, height: 6, url: 7,
      mask: 8, bottom_margin_frac: 9, contact_band: 10, thumbhash: 11, dominant_color: 12, tiers: 13,
    });
    expect(ImageMaskSchema.fields.map((f) => [f.name, f.number])).toEqual([['mask_id', 1], ['content_type', 2], ['url', 3], ['tiers', 4]]);
    expect(ContactBandSchema.fields.map((f) => [f.name, f.scalar])).toEqual([
      ['center_x_frac', ScalarType.DOUBLE],
      ['width_frac', ScalarType.DOUBLE],
    ]);
  });
});

describe('ImageTier (0.8.0): the sized tiers of a derivative and of its mask', () => {
  const sha = (fill: number) => new Uint8Array(32).fill(fill);
  const tier = (edge: number, fill: number, w: number, h: number, bytes = 0) => ({ longEdgePx: edge, sha256: sha(fill), width: w, height: h, bytes });

  it('declares long_edge_px, sha256, width, height and bytes at 1 to 5, each a plain scalar', () => {
    expect(ImageTierSchema.typeName).toBe('coordinator.v1.ImageTier');
    expect(ImageTierSchema.fields.map((f) => [f.name, f.number, f.fieldKind, f.scalar, f.proto.proto3Optional])).toEqual([
      ['long_edge_px', 1, 'scalar', ScalarType.UINT32, false],
      ['sha256', 2, 'scalar', ScalarType.BYTES, false],
      ['width', 3, 'scalar', ScalarType.UINT32, false],
      ['height', 4, 'scalar', ScalarType.UINT32, false],
      ['bytes', 5, 'scalar', ScalarType.UINT32, false],
    ]);
  });

  it('names no URL and no media type: the address is the raw sha-256 and every tier is WebP', () => {
    expect(ImageTierSchema.fields.some((f) => /url|mime|content_type|_id$/i.test(f.name))).toBe(false);
  });

  it('adds ProductImage.tiers at 13 and ImageMask.tiers at 4, both a repeated ImageTier', () => {
    for (const [schema, number] of [[ProductImageSchema, 13], [ImageMaskSchema, 4]] as const) {
      const f = schema.fields.find((k) => k.name === 'tiers')!;
      expect([f.number, f.fieldKind, f.fieldKind === 'list' ? f.listKind : undefined], schema.typeName).toEqual([number, 'list', 'message']);
      expect(f.fieldKind === 'list' ? f.message : undefined, schema.typeName).toBe(ImageTierSchema);
    }
  });

  it('round-trips an image\'s tiers and its mask\'s tiers, in order, over binary and JSON', () => {
    const image = create(ProductImageSchema, {
      derivativeId: 'b'.repeat(64),
      width: 600,
      height: 850,
      url: 'https://images.figurecollecting.com/d/' + 'b'.repeat(64),
      tiers: [tier(256, 1, 181, 256, 9_120), tier(512, 2, 361, 512, 30_311), tier(850, 3, 600, 850)],
      mask: { maskId: 'c'.repeat(64), url: 'https://images.figurecollecting.com/d/' + 'c'.repeat(64), tiers: [tier(256, 4, 181, 256, 3_002)] },
    });
    for (const decoded of [
      fromBinary(ProductImageSchema, toBinary(ProductImageSchema, image)),
      fromJson(ProductImageSchema, toJson(ProductImageSchema, image)),
    ]) {
      expect(equals(ProductImageSchema, image, decoded)).toBe(true);
      expect(decoded.tiers.map((t) => [t.longEdgePx, t.width, t.height, t.bytes])).toEqual([[256, 181, 256, 9_120], [512, 361, 512, 30_311], [850, 600, 850, 0]]);
      expect(decoded.tiers.map((t) => t.sha256)).toEqual([sha(1), sha(2), sha(3)]);
      expect(decoded.mask?.tiers.map((t) => [t.longEdgePx, t.width, t.height])).toEqual([[256, 181, 256]]);
    }
  });

  it('decodes an image sent without tiers (an older server, or not minted yet) with none, so the client draws url as before', () => {
    const decoded = fromBinary(ProductImageSchema, toBinary(ProductImageSchema, create(ProductImageSchema, {
      derivativeId: 'b'.repeat(64),
      mask: { maskId: 'c'.repeat(64) },
    })));
    expect(decoded.tiers).toEqual([]);
    expect(decoded.mask?.tiers).toEqual([]);
  });
});

describe('Image list versions (0.11.0): known, version and unchanged_head_ids, additive', () => {
  const field = (schema: { fields: readonly { name: string }[] }, name: string) => schema.fields.find((f) => f.name === name) as DescField;
  const OTHER = '9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';

  it('adds GetProductImagesRequest.known at 4, a repeated KnownImageList, after the fields already shipped', () => {
    expect(GetProductImagesRequestSchema.fields.map((f) => [f.name, f.number])).toEqual([['head_ids', 1], ['page_size', 2], ['page_token', 3], ['known', 4]]);
    const known = field(GetProductImagesRequestSchema, 'known');
    expect([known.fieldKind, known.fieldKind === 'list' ? known.listKind : undefined]).toEqual(['list', 'message']);
    expect(known.fieldKind === 'list' ? known.message : undefined).toBe(KnownImageListSchema);
  });

  it('declares KnownImageList as head_id 1 and version 2, both plain strings', () => {
    const entry: KnownImageList = create(KnownImageListSchema, { headId: SURVIVOR, version: '1.x' });
    expect([entry.headId, entry.version]).toEqual([SURVIVOR, '1.x']);
    expect(KnownImageListSchema.typeName).toBe('coordinator.v1.KnownImageList');
    expect(KnownImageListSchema.fields.map((f) => [f.name, f.number, f.fieldKind, f.scalar, f.proto.proto3Optional])).toEqual([
      ['head_id', 1, 'scalar', ScalarType.STRING, false],
      ['version', 2, 'scalar', ScalarType.STRING, false],
    ]);
  });

  it('adds ProductImages.version at 3, a plain string, and GetProductImagesResponse.unchanged_head_ids at 3, a repeated string', () => {
    expect(ProductImagesSchema.fields.map((f) => [f.name, f.number])).toEqual([['head_id', 1], ['images', 2], ['version', 3]]);
    const version = field(ProductImagesSchema, 'version');
    expect([version.fieldKind, version.fieldKind === 'scalar' ? version.scalar : undefined, version.proto.proto3Optional]).toEqual(['scalar', ScalarType.STRING, false]);
    expect(GetProductImagesResponseSchema.fields.map((f) => [f.name, f.number])).toEqual([['products', 1], ['next_page_token', 2], ['unchanged_head_ids', 3]]);
    const unchanged = field(GetProductImagesResponseSchema, 'unchanged_head_ids');
    expect([unchanged.fieldKind, unchanged.fieldKind === 'list' ? unchanged.listKind : undefined, unchanged.fieldKind === 'list' ? unchanged.scalar : undefined]).toEqual(['list', 'scalar', ScalarType.STRING]);
  });

  it('declares KnownImageList last, so every message already shipped keeps its place in the generated descriptor', () => {
    expect(file_coordinator_v1_catalog.messages.map((m) => m.name)).toEqual([
      'ProductRef', 'SourceItem', 'CardText', 'ProductCard', 'PriceHeadline', 'GetProductsRequest', 'GetProductsResponse',
      'GetProductImagesRequest', 'GetProductImagesResponse', 'ProductImages', 'ProductImage', 'ImageMask', 'ContactBand',
      'SearchProductsRequest', 'SearchProductsResponse', 'ImageTier', 'KnownImageList',
    ]);
  });

  it('round-trips a versioned request and a page with a version and unchanged heads, over binary and JSON', () => {
    const req = create(GetProductImagesRequestSchema, {
      headIds: [SURVIVOR, OTHER],
      pageSize: 200,
      pageToken: 'opaque',
      known: [{ headId: SURVIVOR, version: '1.AAECAwQFBgcICQoLDA0ODw' }, { headId: OTHER, version: '1.Dw4NDAsKCQgHBgUEAwIBAA' }],
    });
    const res = create(GetProductImagesResponseSchema, {
      products: [{ headId: SURVIVOR, images: [{ derivativeId: 'b'.repeat(64), primary: true }], version: '1.ZmZmZmZmZmZmZmZmZmZmZg' }],
      unchangedHeadIds: [OTHER],
      nextPageToken: '',
    });
    for (const [schema, msg] of [[GetProductImagesRequestSchema, req], [GetProductImagesResponseSchema, res]] as const) {
      const s = schema as typeof GetProductImagesResponseSchema;
      const m = msg as typeof res;
      expect(equals(s, m, fromBinary(s, toBinary(s, m))), s.typeName).toBe(true);
      expect(equals(s, m, fromJson(s, toJson(s, m))), s.typeName).toBe(true);
    }
    expect(toJson(GetProductImagesRequestSchema, req)).toMatchObject({ known: [{ headId: SURVIVOR, version: '1.AAECAwQFBgcICQoLDA0ODw' }, { headId: OTHER }] });
    expect(toJson(GetProductImagesResponseSchema, res)).toMatchObject({ products: [{ headId: SURVIVOR, version: '1.ZmZmZmZmZmZmZmZmZmZmZg' }], unchangedHeadIds: [OTHER] });
  });

});

describe('Image list versions, rule G: mixed builds against the v0.10.0 descriptor as shipped', () => {
  // The OLD build is v0.10.0's own generated descriptor (tests/support), not the
  // new schema with fields left unset, so these pass only if the new fields are
  // really additive on the wire.
  type Plain = Record<string, unknown>;
  const OLD_REQ = oldMessage('GetProductImagesRequest');
  const OLD_RES = oldMessage('GetProductImagesResponse');
  const OTHER = '9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
  const LENIENT = { ignoreUnknownFields: true };
  const newRequest = () => create(GetProductImagesRequestSchema, {
    headIds: [SURVIVOR, OTHER], pageSize: 200, pageToken: 'opaque', known: [{ headId: OTHER, version: '1.Dw4NDAsKCQgHBgUEAwIBAA' }],
  });
  const newResponse = () => create(GetProductImagesResponseSchema, {
    products: [{ headId: SURVIVOR, images: [{ derivativeId: 'b'.repeat(64), primary: true, width: 600 }], version: '1.ZmZmZmZmZmZmZmZmZmZmZg' }],
    unchangedHeadIds: [OTHER],
    nextPageToken: 'next',
  });
  const oldView = (m: Plain) => {
    const products = (m.products as Plain[] | undefined)?.map((p) => ({
      headId: p.headId,
      images: (p.images as Plain[]).map((i) => [i.derivativeId, i.primary, i.width]),
      version: p.version,
    }));
    return { headIds: m.headIds, pageSize: m.pageSize, pageToken: m.pageToken, known: m.known, products, nextPageToken: m.nextPageToken, unchangedHeadIds: m.unchangedHeadIds };
  };

  it('uses the v0.10.0 descriptor verbatim: its hash, its messages, and none of the new fields', () => {
    expect(createHash('sha256').update(OLD_CATALOG_DESC).digest('hex')).toBe(OLD_CATALOG_SHA256);
    expect(oldMessageNames()).not.toContain('KnownImageList');
    expect(OLD_REQ.fields.map((f) => f.name)).toEqual(['head_ids', 'page_size', 'page_token']);
    expect(OLD_RES.fields.map((f) => f.name)).toEqual(['products', 'next_page_token']);
    expect(oldMessage('ProductImages').fields.map((f) => f.name)).toEqual(['head_id', 'images']);
  });

  it('an OLD server reads a new request with known, over binary and lenient JSON, as the plain request it always served', () => {
    const req = newRequest();
    for (const decoded of [
      fromBinary(OLD_REQ, toBinary(GetProductImagesRequestSchema, req)) as unknown as Plain,
      fromJson(OLD_REQ, toJson(GetProductImagesRequestSchema, req), LENIENT) as unknown as Plain,
    ]) {
      expect(oldView(decoded)).toMatchObject({ headIds: [SURVIVOR, OTHER], pageSize: 200, pageToken: 'opaque', known: undefined });
    }
  });

  it('an OLD client reads a new page, over binary and lenient JSON, with every image intact and the new fields ignored', () => {
    const res = newResponse();
    for (const decoded of [
      fromBinary(OLD_RES, toBinary(GetProductImagesResponseSchema, res)) as unknown as Plain,
      fromJson(OLD_RES, toJson(GetProductImagesResponseSchema, res), LENIENT) as unknown as Plain,
    ]) {
      expect(oldView(decoded)).toEqual(expect.objectContaining({
        products: [{ headId: SURVIVOR, images: [['b'.repeat(64), true, 600]], version: undefined }],
        nextPageToken: 'next',
        unchangedHeadIds: undefined,
      }));
    }
  });

  it('a NEW client reads an OLD server\'s page as no versions and nothing unchanged, and an OLD request as no known (versioned mode off)', () => {
    const oldPage = create(OLD_RES, { products: [{ headId: SURVIVOR, images: [{ derivativeId: 'b'.repeat(64), primary: true }] }], nextPageToken: '' } as never);
    for (const decoded of [
      fromBinary(GetProductImagesResponseSchema, toBinary(OLD_RES, oldPage)),
      fromJson(GetProductImagesResponseSchema, toJson(OLD_RES, oldPage)),
    ]) {
      expect(decoded.products.map((p) => [p.headId, p.images.length, p.version])).toEqual([[SURVIVOR, 1, '']]);
      expect(decoded.unchangedHeadIds).toEqual([]);
    }
    const oldReq = create(OLD_REQ, { headIds: [SURVIVOR], pageSize: 50 } as never);
    expect(fromBinary(GetProductImagesRequestSchema, toBinary(OLD_REQ, oldReq)).known).toEqual([]);
  });

  it('pins the known limit: a STRICT JSON reader (protobuf-es default) of the old build rejects the new fields, so rule G rests on Connect\'s lenient parse', () => {
    expect(() => fromJson(OLD_REQ, toJson(GetProductImagesRequestSchema, newRequest()))).toThrow(/known/);
    expect(() => fromJson(OLD_RES, toJson(GetProductImagesResponseSchema, newResponse()))).toThrow(/version|unchanged/);
  });
});

describe('SearchProducts', () => {
  it('round-trips a query page', () => {
    const req = create(SearchProductsRequestSchema, { query: 'nendoroid miku', pageSize: 50, pageToken: '' });
    expect(equals(SearchProductsRequestSchema, req, fromJson(SearchProductsRequestSchema, toJson(SearchProductsRequestSchema, req)))).toBe(true);

    const res = create(SearchProductsResponseSchema, { products: [card], nextPageToken: 'k' });
    expect(equals(SearchProductsResponseSchema, res, fromBinary(SearchProductsResponseSchema, toBinary(SearchProductsResponseSchema, res)))).toBe(true);
  });
});

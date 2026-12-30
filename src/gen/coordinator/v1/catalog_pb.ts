// ============================================================================
// coordinator.v1 — the catalog read path for the client.
//
//   fc-mobile ──Connect-Web/TLS──► coordinator.v1.CatalogService
//                                       │ mints the entitlement assertion
//                                       │ SERVER-SIDE, per call
//                                       ▼
//                                  read.v1.SpineRead  (mesh, gRPC + mTLS)
//
// The spine answers with JSON text carrying every winning claim. This service
// does NOT pass that blob through, unlike CompareService. It maps it onto a
// small typed ProductCard through an explicit allowlist, because a card is
// cached on the phone and replayed offline: an unknown key or an image URL
// that names an original must never reach the device, and bytes already on a
// phone cannot be revoked.
//
// INVENTORY. ProductCard carries no inventory_level, in 0.2.0 or by default
// later. Inventory magnitude is an entitlement-gated claim (Ross, 2026-09-08:
// persist, gate delivery) and a card is offline-cached display data. Stock
// for a product is read through CompareService, which carries it gated and
// names a withholding in coverage.redacted. The coordinator still mints the
// assertion on every spine call; entitlement is asserted at that hop, not on
// the card. A gated field added to the card later must bring a Coverage lift
// with it in the same change.
//
// ER REDIRECTS. A merged product id stays valid forever: the spine resolves
// it through the redirect chain to the survivor. A ProductCard therefore
// names the survivor in head_id and echoes, in requested_as, every ref from
// this request that resolved to it. The client's facets stay keyed on the
// ids they were written against (never re-keyed, sync.proto rule 6): a copy
// names its figure in occ/{occ}/head, and uf facets sit under the head_id
// they were written for. Both are displayed through requested_as. Two held
// ids in one request that merge into one survivor come back as ONE card
// naming both; sync.proto rule 6 says whose copies it counts, which head a
// new write uses and what a delete clears. A client that hydrates over
// several GetProducts calls groups cards by head_id across every call and
// page and unions their requested_as; the display, write-target and delete
// rules of sync.proto rule 6 apply to that union.
//
// DISPLAY RESTRICTIONS (Ross, 2026-09-26). By default every image and its
// mask are shown to every viewer: to a user in their own views and to anyone
// opening a link the user shared. A display restriction overrides that
// default for one image (every derivative of it), one product (a restriction
// on any id that resolves to a head covers that head's images) or one source
// (every image captured from that store; an image captured from several is
// covered by each). A subject matches an id without regard to ASCII case: A-Z
// matches a-z and no other character is case-folded. Restrictions are data,
// never code, and they only withhold: none grants anything, so every
// restriction that applies withholds what its scope names from the contexts
// its scope covers, whatever its level, and what a viewer is denied is the
// union of them. A restriction's scope says what it withholds and from which
// viewer context:
//
//   scope              withholds   from
//   no_display         the image   owner, share_link, anonymous
//   owner_views_only   the image   share_link, anonymous
//   no_share           the image   share_link, anonymous
//   no_mask            the mask    owner, share_link, anonymous
//
// no_share covers anonymous viewers too: a restriction against sharing
// cannot be bypassed by not signing in, and anonymous is the weakest context
// (orchestrator ruling 2026-10-09). Only these four scopes and the levels
// image, product and source are valid, and a writer rejects any other, as it
// rejects a subject that is empty or begins or ends with white space; a
// restriction read with any other scope or level (a typo such as "no-share" or
// "Image", or a name such as "constructor") fails closed: an unrecognised
// scope withholds the image from every viewer context, and an unrecognised
// level applies when its subject matches the image's id, any id that resolves
// to its head or any of its sources.
//
// The viewer context is `owner` (the signed-in user in their own views:
// every CatalogService call), `share_link` (anyone opening a link the owner
// shared, signed in or not) or `anonymous` (no account and no link).
// Restrictions are evaluated in ONE place, where an image list is built for
// a viewer: the GetProductImages list, a ProductCard's derivative_ids and
// any share projection the contract adds, each with the viewer context of
// its call. A withheld image is absent, its mask with it; a withheld mask is
// unset and the fields derived from it are computed without it
// (ProductImage). The tiers of each are withheld with it (ImageTier). When
// the primary is withheld, the first image of the product
// shown to this caller, on whatever page it falls, is sent as the primary:
// `primary` is set and its role stays the one the spine gave it, since no role
// names the primary, so the list reads as if the withheld image never existed
// (orchestrator ruling 2026-10-09). A list the spine sends with no primary is
// sent with none.
//
// A denial is logged by the coordinator only when an evaluation withholds
// something the image has: the image, the viewer context and the
// restrictions that withheld it, each with its rule. Those are the ones that
// withhold the image when the image is withheld, else the ones that withhold
// its mask. An evaluation that withholds nothing, because no restriction
// applies, none covers the context or the image has no mask to withhold, is
// logged at debug level only (orchestrator ruling 2026-10-09).
//
// The caller is never told (orchestrator ruling 2026-10-09): unlike an
// entitlement withholding (CompareResponse.coverage.redacted), a display
// restriction is not named, and a list, its primary and its pages read as if
// a withheld image never existed. A client replaces a product's cached
// images with each fresh list and drops an image or mask the list no longer
// carries, since a restriction may have been added since. A head
// GetProductImages names unchanged has a fresh list too: the one the client
// holds with that version (LIST VERSIONS). A head it leaves out is absent,
// never unchanged.
// golden/display-vectors.json has the cases.
//
// PRICES (0.10.0). A card may carry price_headline: one price, or a range,
// for the product across every store the spine holds (PriceHeadline). Prices
// are not entitlement-gated, unlike inventory. How old a price may be is the
// server's setting and can change: a client assumes no number of days. It
// shows the price's age from as_of, and never shows a headline at or after
// its fresh_until, online or offline. An absent price_headline means no
// confident price within that limit: the client shows none, never an older
// one it holds. The per-store prices stay on CompareService.
// golden/price-headline-vectors.json has the cases.
//
// LIST VERSIONS (0.11.0). GetProductImages can answer "unchanged" for a
// product whose image list the client already holds, so a client that
// re-reads its whole collection is sent only the lists that changed. This is
// a server-issued strong validator, in the manner of an HTTP ETag: the server
// issues a version with each whole list (ProductImages.version), the client
// keeps it with exactly that list and sends it back in
// GetProductImagesRequest.known, and the server names the head in
// GetProductImagesResponse.unchanged_head_ids only when the list it would
// send now has exactly that version. The rules:
//
//   A. A version is opaque: at most 64 printable ASCII characters (0x21 to
//      0x7E), compared byte for byte, never parsed and never computed by a
//      client. The server sets it on a head only when the head's WHOLE list
//      for this caller is in this response: a head whose list spans pages
//      carries none on any page. A head that appears in products on more
//      than one page of a batch has no version the client may keep, whatever
//      a page carried: the client stores none for it and names it in no
//      known. An empty version means none. A server may
//      leave any head without one; the client then holds no version for
//      that list and names it in no known. Versions are issued with or
//      without known, so a client that holds none can start.
//   B. VERSIONED MODE only when the request carries known (at least one
//      entry; orchestrator ruling 2026-12-14): without it the server pages
//      exactly as before 0.11.0, and a head may span pages whatever its
//      size. With known, the server cuts pages only between heads, and
//      splits a head across pages only when its list is too large for one
//      response; a split head carries no version. page_size stays the most
//      image rows a page carries, with known or without: a head is too large
//      for one response when its list has more image rows than the page size
//      (page_size after the server's default and cap), and only then is it
//      split. A head whose current
//      version equals its known version is named in unchanged_head_ids, on
//      exactly one page of the batch, and its images are not sent: it is in
//      products on no page of the batch. So with known a page may carry
//      fewer image rows than page_size, or no products at all, and still
//      have a next_page_token.
//   C. ABSENCE IS NEVER UNCHANGED. A head absent from both products and
//      unchanged_head_ids on every page of a complete batch means what it
//      meant before 0.11.0: it has no image this caller may be shown, and
//      the client drops every image it holds for it, whatever version it
//      holds. A client never reads absence as unchanged, and a server never
//      leaves out a head to mean unchanged. A head with no image this caller
//      may be shown has no version and is never named unchanged. Only a
//      complete batch, every page followed until next_page_token is empty,
//      is an answer: a batch that fails or is abandoned part way is no
//      answer, and the client changes nothing it holds.
//   D. A head is named unchanged only when known names it with exactly that
//      version and the list the server would send this caller now has that
//      version. Unchanged means the list the client holds with that version
//      IS the fresh list, every image of it kept. unchanged_head_ids names a
//      head exactly as ProductImages.head_id names it: the head the requested
//      id resolves to (ER REDIRECTS), which is the id the client sent when it
//      names heads as ProductCard.head_id does. A known entry whose head_id
//      resolves to another head (a merged id) is never answered unchanged:
//      that head is answered in full. An answer that names a
//      head unchanged although known did not name it, or names a head both
//      unchanged and in products, is a fault: the client treats the batch
//      as failed and changes nothing it holds.
//   E. The version is computed over the list exactly as THIS caller is sent
//      it (DISPLAY RESTRICTIONS), after every withholding: never over a
//      withheld image or mask, and never over anything the caller is not
//      sent. Any change to what this caller would be sent, an image added,
//      withheld or reordered, the primary promoted, a mask withheld or any
//      field of an image, gives a different version, so a restriction added
//      since a client stored its list is never answered unchanged. Two lists
//      for one head with the same version are the same list, byte for byte
//      as sent; how the server derives a version (a collision-resistant
//      hash) is its own and may change, which only costs a full resend. A
//      client stores a version only with the list it came with, from the
//      same response, and sends it back only while it holds that list.
//   F. known has at most 200 entries, each naming a head in head_ids,
//      exactly as head_ids names it, at most once, with a version of 1 to 64
//      printable ASCII characters; anything else is INVALID_ARGUMENT before
//      any spine call. A client sends the same known with every page of a
//      batch.
//   G. MIXED BUILDS. A server built before 0.11.0 ignores known and answers
//      in full, with no version and no unchanged_head_ids: nothing is
//      unchanged. A client built before 0.11.0 sends no known, so it is
//      never named an unchanged head, and it ignores version.
// ============================================================================

// @generated by protoc-gen-es v2.15.0 with parameter "target=ts,import_extension=js"
// @generated from file coordinator/v1/catalog.proto (package coordinator.v1, syntax proto3)
/* eslint-disable */

import type { GenEnum, GenFile, GenMessage, GenService } from "@bufbuild/protobuf/codegenv2";
import { enumDesc, fileDesc, messageDesc, serviceDesc } from "@bufbuild/protobuf/codegenv2";
import type { Message } from "@bufbuild/protobuf";

/**
 * Describes the file coordinator/v1/catalog.proto.
 */
export const file_coordinator_v1_catalog: GenFile = /*@__PURE__*/
  fileDesc("Chxjb29yZGluYXRvci92MS9jYXRhbG9nLnByb3RvEg5jb29yZGluYXRvci52MSJrCgpQcm9kdWN0UmVmEhEKB2hlYWRfaWQYASABKAlIABIQCgZndGluMTQYAiABKAlIABIxCgtzb3VyY2VfaXRlbRgDIAEoCzIaLmNvb3JkaW5hdG9yLnYxLlNvdXJjZUl0ZW1IAEIFCgNyZWYiLQoKU291cmNlSXRlbRIMCgRzaXRlGAEgASgJEhEKCW5hdGl2ZV9pZBgCIAEoCSIoCghDYXJkVGV4dBINCgV2YWx1ZRgBIAEoCRINCgVhc19vZhgCIAEoCSKHBgoLUHJvZHVjdENhcmQSDwoHaGVhZF9pZBgBIAEoCRIwCgxyZXF1ZXN0ZWRfYXMYAiADKAsyGi5jb29yZGluYXRvci52MS5Qcm9kdWN0UmVmEicKBXRpdGxlGAMgASgLMhguY29vcmRpbmF0b3IudjEuQ2FyZFRleHQSLgoMbWFudWZhY3R1cmVyGAQgASgLMhguY29vcmRpbmF0b3IudjEuQ2FyZFRleHQSKAoGc2VyaWVzGAUgASgLMhguY29vcmRpbmF0b3IudjEuQ2FyZFRleHQSKwoJY2hhcmFjdGVyGAYgASgLMhguY29vcmRpbmF0b3IudjEuQ2FyZFRleHQSJwoFc2NhbGUYByABKAsyGC5jb29yZGluYXRvci52MS5DYXJkVGV4dBIsCgpyZWxlYXNlX3ltGAggASgLMhguY29vcmRpbmF0b3IudjEuQ2FyZFRleHQSDwoHZ3RpbjE0cxgJIAMoCRIvCg1jb250ZW50X2xldmVsGAogASgLMhguY29vcmRpbmF0b3IudjEuQ2FyZFRleHQSFgoOZGVyaXZhdGl2ZV9pZHMYCyADKAkSFgoJaGVpZ2h0X21tGAwgASgNSACIAQESFQoId2lkdGhfbW0YDSABKA1IAYgBARIVCghkZXB0aF9tbRgOIAEoDUgCiAEBEi4KBGtpbmQYDyABKA4yGy5jb29yZGluYXRvci52MS5Qcm9kdWN0S2luZEgDiAEBEioKCGNhdGVnb3J5GBAgASgLMhguY29vcmRpbmF0b3IudjEuQ2FyZFRleHQSOgoOcHJpY2VfaGVhZGxpbmUYESABKAsyHS5jb29yZGluYXRvci52MS5QcmljZUhlYWRsaW5lSASIAQESHQoQaGVpZ2h0X2NvcnJlY3RlZBgSIAEoCEgFiAEBQgwKCl9oZWlnaHRfbW1CCwoJX3dpZHRoX21tQgsKCV9kZXB0aF9tbUIHCgVfa2luZEIRCg9fcHJpY2VfaGVhZGxpbmVCEwoRX2hlaWdodF9jb3JyZWN0ZWQi1QIKDVByaWNlSGVhZGxpbmUSEwoLZnJvbV9hbW91bnQYASABKAkSFQoNZnJvbV9jdXJyZW5jeRgCIAEoCRISCgpmcm9tX3N0b3JlGAMgASgJEhYKCXRvX2Ftb3VudBgEIAEoCUgAiAEBEhgKC3RvX2N1cnJlbmN5GAUgASgJSAGIAQESFQoIdG9fc3RvcmUYDCABKAlIAogBARIXCg9hcHByb3hfdXNkX2Zyb20YBiABKAkSGgoNYXBwcm94X3VzZF90bxgHIAEoCUgDiAEBEhAKCGZ4X21vbnRoGAggASgJEg0KBWFzX29mGAkgASgJEhMKC2ZyZXNoX3VudGlsGAogASgJEhMKC3N0b3JlX2NvdW50GAsgASgNQgwKCl90b19hbW91bnRCDgoMX3RvX2N1cnJlbmN5QgsKCV90b19zdG9yZUIQCg5fYXBwcm94X3VzZF90byJlChJHZXRQcm9kdWN0c1JlcXVlc3QSKAoEcmVmcxgBIAMoCzIaLmNvb3JkaW5hdG9yLnYxLlByb2R1Y3RSZWYSEQoJcGFnZV9zaXplGAIgASgNEhIKCnBhZ2VfdG9rZW4YAyABKAkijQEKE0dldFByb2R1Y3RzUmVzcG9uc2USLQoIcHJvZHVjdHMYASADKAsyGy5jb29yZGluYXRvci52MS5Qcm9kdWN0Q2FyZBIuCgp1bnJlc29sdmVkGAIgAygLMhouY29vcmRpbmF0b3IudjEuUHJvZHVjdFJlZhIXCg9uZXh0X3BhZ2VfdG9rZW4YAyABKAkigQEKF0dldFByb2R1Y3RJbWFnZXNSZXF1ZXN0EhAKCGhlYWRfaWRzGAEgAygJEhEKCXBhZ2Vfc2l6ZRgCIAEoDRISCgpwYWdlX3Rva2VuGAMgASgJEi0KBWtub3duGAQgAygLMh4uY29vcmRpbmF0b3IudjEuS25vd25JbWFnZUxpc3QigAEKGEdldFByb2R1Y3RJbWFnZXNSZXNwb25zZRIvCghwcm9kdWN0cxgBIAMoCzIdLmNvb3JkaW5hdG9yLnYxLlByb2R1Y3RJbWFnZXMSFwoPbmV4dF9wYWdlX3Rva2VuGAIgASgJEhoKEnVuY2hhbmdlZF9oZWFkX2lkcxgDIAMoCSJfCg1Qcm9kdWN0SW1hZ2VzEg8KB2hlYWRfaWQYASABKAkSLAoGaW1hZ2VzGAIgAygLMhwuY29vcmRpbmF0b3IudjEuUHJvZHVjdEltYWdlEg8KB3ZlcnNpb24YAyABKAki7wIKDFByb2R1Y3RJbWFnZRIVCg1kZXJpdmF0aXZlX2lkGAEgASgJEgwKBHJvbGUYAiABKAkSDwoHcHJpbWFyeRgDIAEoCBIUCgxjb250ZW50X3R5cGUYBCABKAkSDQoFd2lkdGgYBSABKA0SDgoGaGVpZ2h0GAYgASgNEgsKA3VybBgHIAEoCRInCgRtYXNrGAggASgLMhkuY29vcmRpbmF0b3IudjEuSW1hZ2VNYXNrEh8KEmJvdHRvbV9tYXJnaW5fZnJhYxgJIAEoAUgAiAEBEjEKDGNvbnRhY3RfYmFuZBgKIAEoCzIbLmNvb3JkaW5hdG9yLnYxLkNvbnRhY3RCYW5kEhEKCXRodW1iaGFzaBgLIAEoDBIWCg5kb21pbmFudF9jb2xvchgMIAEoCRIoCgV0aWVycxgNIAMoCzIZLmNvb3JkaW5hdG9yLnYxLkltYWdlVGllckIVChNfYm90dG9tX21hcmdpbl9mcmFjImkKCUltYWdlTWFzaxIPCgdtYXNrX2lkGAEgASgJEhQKDGNvbnRlbnRfdHlwZRgCIAEoCRILCgN1cmwYAyABKAkSKAoFdGllcnMYBCADKAsyGS5jb29yZGluYXRvci52MS5JbWFnZVRpZXIiOAoLQ29udGFjdEJhbmQSFQoNY2VudGVyX3hfZnJhYxgBIAEoARISCgp3aWR0aF9mcmFjGAIgASgBIk0KFVNlYXJjaFByb2R1Y3RzUmVxdWVzdBINCgVxdWVyeRgBIAEoCRIRCglwYWdlX3NpemUYAiABKA0SEgoKcGFnZV90b2tlbhgDIAEoCSJgChZTZWFyY2hQcm9kdWN0c1Jlc3BvbnNlEi0KCHByb2R1Y3RzGAEgAygLMhsuY29vcmRpbmF0b3IudjEuUHJvZHVjdENhcmQSFwoPbmV4dF9wYWdlX3Rva2VuGAIgASgJIl8KCUltYWdlVGllchIUCgxsb25nX2VkZ2VfcHgYASABKA0SDgoGc2hhMjU2GAIgASgMEg0KBXdpZHRoGAMgASgNEg4KBmhlaWdodBgEIAEoDRINCgVieXRlcxgFIAEoDSIyCg5Lbm93bkltYWdlTGlzdBIPCgdoZWFkX2lkGAEgASgJEg8KB3ZlcnNpb24YAiABKAkqdAoLUHJvZHVjdEtpbmQSHAoYUFJPRFVDVF9LSU5EX1VOU1BFQ0lGSUVEEAASFwoTUFJPRFVDVF9LSU5EX0ZJR1VSRRABEhYKElBST0RVQ1RfS0lORF9HT09EUxACEhYKElBST0RVQ1RfS0lORF9NRURJQRADMrACCg5DYXRhbG9nU2VydmljZRJWCgtHZXRQcm9kdWN0cxIiLmNvb3JkaW5hdG9yLnYxLkdldFByb2R1Y3RzUmVxdWVzdBojLmNvb3JkaW5hdG9yLnYxLkdldFByb2R1Y3RzUmVzcG9uc2USZQoQR2V0UHJvZHVjdEltYWdlcxInLmNvb3JkaW5hdG9yLnYxLkdldFByb2R1Y3RJbWFnZXNSZXF1ZXN0GiguY29vcmRpbmF0b3IudjEuR2V0UHJvZHVjdEltYWdlc1Jlc3BvbnNlEl8KDlNlYXJjaFByb2R1Y3RzEiUuY29vcmRpbmF0b3IudjEuU2VhcmNoUHJvZHVjdHNSZXF1ZXN0GiYuY29vcmRpbmF0b3IudjEuU2VhcmNoUHJvZHVjdHNSZXNwb25zZWIGcHJvdG8z");

/**
 * ---------------------------------------------------------------------------
 * ProductRef — one product, named one of three ways. A ref that matches
 * nothing is not an error; it comes back in GetProductsResponse.unresolved.
 * ---------------------------------------------------------------------------
 *
 * @generated from message coordinator.v1.ProductRef
 */
export type ProductRef = Message<"coordinator.v1.ProductRef"> & {
  /**
   * @generated from oneof coordinator.v1.ProductRef.ref
   */
  ref: {
    /**
     * A spine product id (lowercase dashed uuid), current or merged.
     *
     * @generated from field: string head_id = 1;
     */
    value: string;
    case: "headId";
  } | {
    /**
     * GS1 identifier (GTIN-14, zero-padded).
     *
     * @generated from field: string gtin14 = 2;
     */
    value: string;
    case: "gtin14";
  } | {
    /**
     * A store's own coordinates, e.g. ("mfc", "1144").
     *
     * @generated from field: coordinator.v1.SourceItem source_item = 3;
     */
    value: SourceItem;
    case: "sourceItem";
  } | { case: undefined; value?: undefined };
};

/**
 * Describes the message coordinator.v1.ProductRef.
 * Use `create(ProductRefSchema)` to create a new message.
 */
export const ProductRefSchema: GenMessage<ProductRef> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_catalog, 0);

/**
 * A store's site key and its native id for a record, verbatim.
 *
 * @generated from message coordinator.v1.SourceItem
 */
export type SourceItem = Message<"coordinator.v1.SourceItem"> & {
  /**
   * @generated from field: string site = 1;
   */
  site: string;

  /**
   * @generated from field: string native_id = 2;
   */
  nativeId: string;
};

/**
 * Describes the message coordinator.v1.SourceItem.
 * Use `create(SourceItemSchema)` to create a new message.
 */
export const SourceItemSchema: GenMessage<SourceItem> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_catalog, 1);

/**
 * ---------------------------------------------------------------------------
 * CardText — one display value and when the spine first observed it.
 *
 * Presence carries meaning: an absent CardText means the spine holds no value
 * for that field, so the client renders "unknown", never an empty string.
 * ---------------------------------------------------------------------------
 *
 * @generated from message coordinator.v1.CardText
 */
export type CardText = Message<"coordinator.v1.CardText"> & {
  /**
   * The value as the spine holds it, never empty when the message is set.
   *
   * @generated from field: string value = 1;
   */
  value: string;

  /**
   * The spine's as_of for the claim that supplied `value`, as a canonical
   * instant (UTC, six fractional digits). Display only, never a merge token.
   * Empty when the value came from a materialized column with no claim time.
   *
   * @generated from field: string as_of = 2;
   */
  asOf: string;
};

/**
 * Describes the message coordinator.v1.CardText.
 * Use `create(CardTextSchema)` to create a new message.
 */
export const CardTextSchema: GenMessage<CardText> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_catalog, 2);

/**
 * ---------------------------------------------------------------------------
 * ProductCard — the client-facing display record for one product.
 * ---------------------------------------------------------------------------
 *
 * @generated from message coordinator.v1.ProductCard
 */
export type ProductCard = Message<"coordinator.v1.ProductCard"> & {
  /**
   * The survivor: the cluster head the refs in requested_as resolved to.
   *
   * @generated from field: string head_id = 1;
   */
  headId: string;

  /**
   * The refs from THIS request that resolved to this card, as sent. Two refs
   * can name one product; a merged id names its survivor.
   *
   * @generated from field: repeated coordinator.v1.ProductRef requested_as = 2;
   */
  requestedAs: ProductRef[];

  /**
   * @generated from field: coordinator.v1.CardText title = 3;
   */
  title?: CardText | undefined;

  /**
   * @generated from field: coordinator.v1.CardText manufacturer = 4;
   */
  manufacturer?: CardText | undefined;

  /**
   * The origin series (the work), e.g. "Character Vocal Series".
   *
   * @generated from field: coordinator.v1.CardText series = 5;
   */
  series?: CardText | undefined;

  /**
   * @generated from field: coordinator.v1.CardText character = 6;
   */
  character?: CardText | undefined;

  /**
   * As the store states it, e.g. "1/7" or "Non-scale".
   *
   * @generated from field: coordinator.v1.CardText scale = 7;
   */
  scale?: CardText | undefined;

  /**
   * "YYYY-MM".
   *
   * @generated from field: coordinator.v1.CardText release_ym = 8;
   */
  releaseYm?: CardText | undefined;

  /**
   * Every GTIN-14 in the cluster, zero-padded. No as_of: identifiers are
   * facts about the product, not observations of it.
   *
   * @generated from field: repeated string gtin14s = 9;
   */
  gtin14s: string[];

  /**
   * The source's content level: general | intermediate | explicit |
   * controversial | nsfw | nsfw+ | unknown. Absent means the source has no
   * level concept. Treat `unknown` as the most restrictive.
   *
   * @generated from field: coordinator.v1.CardText content_level = 10;
   */
  contentLevel?: CardText | undefined;

  /**
   * Hex SHA-256 content addresses of display DERIVATIVES, primary first.
   * Never an original, never a URL; fetch refs come from GetProductImages.
   * Empty until derivatives exist. Only the derivatives shown to this caller,
   * the first of them in place of a withheld primary (DISPLAY RESTRICTIONS).
   *
   * @generated from field: repeated string derivative_ids = 11;
   */
  derivativeIds: string[];

  /**
   * The physical size of the product itself, the figure with its base, never
   * the box, in whole millimetres, rounded half up from the spine's value.
   * Unset means unknown, never 0. Height is the total height, base included;
   * width runs left to right and depth front to back as the figure faces the
   * viewer (MFC's L is depth). Whole millimetres are finer than any source
   * states a figure's size, and the client sizes and fits figures in them.
   *
   * @generated from field: optional uint32 height_mm = 12;
   */
  heightMm?: number | undefined;

  /**
   * @generated from field: optional uint32 width_mm = 13;
   */
  widthMm?: number | undefined;

  /**
   * @generated from field: optional uint32 depth_mm = 14;
   */
  depthMm?: number | undefined;

  /**
   * What the product is (ProductKind), as the coordinator derives it from the
   * source's own category. Unset means unknown (the spine holds no category, or
   * one the coordinator cannot place): a client then treats the product as it
   * did before this field existed and shows the product as a figure. Never
   * PRODUCT_KIND_UNSPECIFIED on the wire; absence is the unknown.
   *
   * @generated from field: optional coordinator.v1.ProductKind kind = 15;
   */
  kind?: ProductKind | undefined;

  /**
   * The source's own category name for the product, verbatim ("Prepainted",
   * "Linens"), with the spine's as_of for the claim: what `kind` was derived
   * from, for a client that wants to say it. Absent when the source states none.
   *
   * @generated from field: coordinator.v1.CardText category = 16;
   */
  category?: CardText | undefined;

  /**
   * The card's price (PriceHeadline, 0.10.0). PRICES above says what an absent
   * one means.
   *
   * @generated from field: optional coordinator.v1.PriceHeadline price_headline = 17;
   */
  priceHeadline?: PriceHeadline | undefined;

  /**
   * True when height_mm is a correction: a height a person entered, which wins
   * over every source (curation.proto, 0.13.0). The client then draws exactly
   * height_mm and reads nothing into it: it does not take the number for
   * centimetres and does not shrink the figure to what its picture allows.
   * Unset otherwise, and always when height_mm is unset; the server never sends
   * false. It says nothing about width_mm and depth_mm.
   *
   * @generated from field: optional bool height_corrected = 18;
   */
  heightCorrected?: boolean | undefined;
};

/**
 * Describes the message coordinator.v1.ProductCard.
 * Use `create(ProductCardSchema)` to create a new message.
 */
export const ProductCardSchema: GenMessage<ProductCard> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_catalog, 3);

/**
 * ---------------------------------------------------------------------------
 * PriceHeadline — the card's price: "from X", or "X to Y" for an entry with
 * more than one edition (0.10.0).
 *
 * X is the lowest price in new condition that is truly available, paid in full
 * and confidently matched, across every store of the head and every edition it
 * covers: orderable at its last read, with the price read and the availability
 * read both within the server's age limit, a full price (an early-bird or
 * promotional price counts, being a full price one can pay), from a store,
 * never a cataloguer, on an offer matched to this head with confidence.
 * Deposits never count; shipping and duty are never added. Y, sent only for an
 * entry with more than one edition, is the highest of the per-edition lowest
 * prices, never the highest single offer; it is sent only when approx_usd_to,
 * as sent, is above approx_usd_from, so when the editions cost the same or
 * round to the same US cent the to fields are absent and the card reads
 * "from X". Never a range for a head whose own listing covers several editions
 * it cannot tell apart. Offers are ranked on their approximate US dollar value;
 * the amounts sent are the offers' own, in the store's currency.
 *
 * A reader that finds any rule below broken treats the whole headline as
 * absent; it never repairs or guesses.
 * - Amounts are decimal strings: digits, an optional point and digits, no zero
 *   before another digit of the whole part, no sign, no exponent, no grouping,
 *   and above zero. A client never does float arithmetic on an amount it shows.
 * - Currencies are ISO 4217 codes, three capital letters.
 * - from_store is not empty, nor is to_store when set, and neither starts or
 *   ends with a space.
 * - to_amount, to_currency, to_store and approx_usd_to are all set or all
 *   unset, and when set approx_usd_to is above approx_usd_from.
 * - fx_month is "YYYY-MM"; as_of and fresh_until are canonical instants (UTC,
 *   six fractional digits, a date that exists), and fresh_until is after as_of.
 * - store_count is at least 1.
 * golden/price-headline-vectors.json has the cases.
 * ---------------------------------------------------------------------------
 *
 * @generated from message coordinator.v1.PriceHeadline
 */
export type PriceHeadline = Message<"coordinator.v1.PriceHeadline"> & {
  /**
   * X as the store states it, in from_currency, the currency of that offer.
   *
   * @generated from field: string from_amount = 1;
   */
  fromAmount: string;

  /**
   * @generated from field: string from_currency = 2;
   */
  fromCurrency: string;

  /**
   * The site key of the store X is from, as SourceItem.site names it.
   *
   * @generated from field: string from_store = 3;
   */
  fromStore: string;

  /**
   * Y as the store states it, in to_currency, the currency of that offer,
   * which may differ from from_currency. Unset unless the entry is a range.
   *
   * @generated from field: optional string to_amount = 4;
   */
  toAmount?: string | undefined;

  /**
   * @generated from field: optional string to_currency = 5;
   */
  toCurrency?: string | undefined;

  /**
   * The site key of the store Y is from, as from_store is for X; the two may
   * be the same store. Set exactly when to_amount is.
   *
   * @generated from field: optional string to_store = 12;
   */
  toStore?: string | undefined;

  /**
   * X and Y in US dollars at the fx_month rates: approximate, the value a
   * client sorts and filters on. approx_usd_to is set exactly when to_amount is.
   *
   * @generated from field: string approx_usd_from = 6;
   */
  approxUsdFrom: string;

  /**
   * @generated from field: optional string approx_usd_to = 7;
   */
  approxUsdTo?: string | undefined;

  /**
   * "YYYY-MM": the month of the reference rate table the approximate values
   * come from. The server sends no headline whose fx_month is more than two
   * months before the month of as_of.
   *
   * @generated from field: string fx_month = 8;
   */
  fxMonth: string;

  /**
   * The oldest instant the reads behind X and Y rest on. The age a client
   * shows is counted from it.
   *
   * @generated from field: string as_of = 9;
   */
  asOf: string;

  /**
   * fresh_until is the earliest instant at which the price read or the
   * availability read behind X or Y reaches the server's age limit. A client
   * does not show the headline at or after it, whatever else it holds; it
   * shows no price until a fresh card arrives.
   *
   * @generated from field: string fresh_until = 10;
   */
  freshUntil: string;

  /**
   * How many distinct stores had a price that counted, in any edition.
   *
   * @generated from field: uint32 store_count = 11;
   */
  storeCount: number;
};

/**
 * Describes the message coordinator.v1.PriceHeadline.
 * Use `create(PriceHeadlineSchema)` to create a new message.
 */
export const PriceHeadlineSchema: GenMessage<PriceHeadline> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_catalog, 4);

/**
 * ---------------------------------------------------------------------------
 * GetProducts — the cards for a batch of refs, one page at a time.
 *
 * PAGING. The client MUST follow next_page_token until it is empty. The
 * coordinator passes the spine's pages through one to one; the token is
 * opaque and bound to the ref list, so send the same refs with every page.
 * Products come back in the order of their first naming ref, deduplicated.
 * `unresolved` describes the batch and is returned on the first page only: a
 * client that appends pages must not append it again.
 * ---------------------------------------------------------------------------
 *
 * @generated from message coordinator.v1.GetProductsRequest
 */
export type GetProductsRequest = Message<"coordinator.v1.GetProductsRequest"> & {
  /**
   * At most 200 refs. More, or none, is INVALID_ARGUMENT before any spine
   * call; the batch is never truncated.
   *
   * @generated from field: repeated coordinator.v1.ProductRef refs = 1;
   */
  refs: ProductRef[];

  /**
   * 0 = the server default (currently 50), capped at 200. Both clamp
   * silently: read the page you were given, never assume its size.
   *
   * @generated from field: uint32 page_size = 2;
   */
  pageSize: number;

  /**
   * Empty for the first page, else the previous next_page_token.
   *
   * @generated from field: string page_token = 3;
   */
  pageToken: string;
};

/**
 * Describes the message coordinator.v1.GetProductsRequest.
 * Use `create(GetProductsRequestSchema)` to create a new message.
 */
export const GetProductsRequestSchema: GenMessage<GetProductsRequest> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_catalog, 5);

/**
 * @generated from message coordinator.v1.GetProductsResponse
 */
export type GetProductsResponse = Message<"coordinator.v1.GetProductsResponse"> & {
  /**
   * @generated from field: repeated coordinator.v1.ProductCard products = 1;
   */
  products: ProductCard[];

  /**
   * Refs that matched no product, as sent. First page only.
   *
   * @generated from field: repeated coordinator.v1.ProductRef unresolved = 2;
   */
  unresolved: ProductRef[];

  /**
   * Empty on the last page.
   *
   * @generated from field: string next_page_token = 3;
   */
  nextPageToken: string;
};

/**
 * Describes the message coordinator.v1.GetProductsResponse.
 * Use `create(GetProductsResponseSchema)` to create a new message.
 */
export const GetProductsResponseSchema: GenMessage<GetProductsResponse> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_catalog, 6);

/**
 * ---------------------------------------------------------------------------
 * GetProductImages — derivative refs for a batch of products.
 *
 * Pass head ids as ProductCard.head_id names them. Paging is over IMAGE
 * ROWS, not products, with the same token rules as GetProducts: follow
 * next_page_token until it is empty, and a product's images may span pages.
 * A product with no displayable derivative is simply absent, as is one whose
 * every image a display restriction withholds from this caller (DISPLAY
 * RESTRICTIONS). Withheld rows are dropped before the page is cut, so no page
 * is shorter for them. With known, pages are cut only between heads and a
 * head the client holds may be named in unchanged_head_ids instead of being
 * sent (LIST VERSIONS); a head absent from both is absent as above, never
 * unchanged.
 * ---------------------------------------------------------------------------
 *
 * @generated from message coordinator.v1.GetProductImagesRequest
 */
export type GetProductImagesRequest = Message<"coordinator.v1.GetProductImagesRequest"> & {
  /**
   * At most 200; more, or none, is INVALID_ARGUMENT.
   *
   * @generated from field: repeated string head_ids = 1;
   */
  headIds: string[];

  /**
   * 0 = the server default (currently 50), capped at 200.
   *
   * @generated from field: uint32 page_size = 2;
   */
  pageSize: number;

  /**
   * @generated from field: string page_token = 3;
   */
  pageToken: string;

  /**
   * The lists the client holds, each with the version it came with (LIST
   * VERSIONS). Rule F bounds it. Empty: the server pages as before 0.11.0
   * (rule B).
   *
   * @generated from field: repeated coordinator.v1.KnownImageList known = 4;
   */
  known: KnownImageList[];
};

/**
 * Describes the message coordinator.v1.GetProductImagesRequest.
 * Use `create(GetProductImagesRequestSchema)` to create a new message.
 */
export const GetProductImagesRequestSchema: GenMessage<GetProductImagesRequest> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_catalog, 7);

/**
 * @generated from message coordinator.v1.GetProductImagesResponse
 */
export type GetProductImagesResponse = Message<"coordinator.v1.GetProductImagesResponse"> & {
  /**
   * @generated from field: repeated coordinator.v1.ProductImages products = 1;
   */
  products: ProductImages[];

  /**
   * Empty on the last page.
   *
   * @generated from field: string next_page_token = 2;
   */
  nextPageToken: string;

  /**
   * Heads named in known whose list for this caller still has the known
   * version (LIST VERSIONS rule D), named as ProductImages.head_id names a
   * head: the client keeps the list it holds. A
   * head absent from both this and products is absent, never unchanged
   * (rule C).
   *
   * @generated from field: repeated string unchanged_head_ids = 3;
   */
  unchangedHeadIds: string[];
};

/**
 * Describes the message coordinator.v1.GetProductImagesResponse.
 * Use `create(GetProductImagesResponseSchema)` to create a new message.
 */
export const GetProductImagesResponseSchema: GenMessage<GetProductImagesResponse> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_catalog, 8);

/**
 * @generated from message coordinator.v1.ProductImages
 */
export type ProductImages = Message<"coordinator.v1.ProductImages"> & {
  /**
   * @generated from field: string head_id = 1;
   */
  headId: string;

  /**
   * Render order: the primary first, then the gallery by position. When the
   * primary is withheld from this caller, the first image shown is sent as
   * the primary (DISPLAY RESTRICTIONS).
   *
   * @generated from field: repeated coordinator.v1.ProductImage images = 2;
   */
  images: ProductImage[];

  /**
   * The version of this list as sent (LIST VERSIONS rule A). Empty when the
   * list spans pages or the server sets none.
   *
   * @generated from field: string version = 3;
   */
  version: string;
};

/**
 * Describes the message coordinator.v1.ProductImages.
 * Use `create(ProductImagesSchema)` to create a new message.
 */
export const ProductImagesSchema: GenMessage<ProductImages> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_catalog, 9);

/**
 * One derivative the client may show. The original's content address, its
 * object key and the capture that observed it are not on this surface.
 *
 * @generated from message coordinator.v1.ProductImage
 */
export type ProductImage = Message<"coordinator.v1.ProductImage"> & {
  /**
   * Hex SHA-256 of the derivative bytes: 64 lowercase hex characters.
   *
   * @generated from field: string derivative_id = 1;
   */
  derivativeId: string;

  /**
   * The spine's role for the image: "gallery", "other", "thumbnail", "user" or
   * "unknown". No role names the primary; only `primary` does, and the image
   * sent as the primary in place of a withheld one keeps its own role (DISPLAY
   * RESTRICTIONS).
   *
   * @generated from field: string role = 2;
   */
  role: string;

  /**
   * @generated from field: bool primary = 3;
   */
  primary: boolean;

  /**
   * e.g. "image/webp". Empty when unknown.
   *
   * @generated from field: string content_type = 4;
   */
  contentType: string;

  /**
   * Pixel dimensions; 0 when unknown.
   *
   * @generated from field: uint32 width = 5;
   */
  width: number;

  /**
   * @generated from field: uint32 height = 6;
   */
  height: number;

  /**
   * Content-addressed and immutable, so it may be cached forever. Empty when
   * no public media base is configured; the client shows a placeholder.
   *
   * @generated from field: string url = 7;
   */
  url: string;

  /**
   * The separate alpha mask for this derivative (Ross, 2026-09-26: masking
   * is a non-destructive, display-time overlay; the derivative is never cut
   * out). Unset when there is none or when a display restriction withholds
   * it from this caller (DISPLAY RESTRICTIONS).
   *
   * @generated from field: coordinator.v1.ImageMask mask = 8;
   */
  mask?: ImageMask | undefined;

  /**
   * GROUNDING, measured on the mask's alpha, or on the derivative's own
   * alpha when it has one, where opaque means alpha above 10 of 255. The
   * grounding fields, thumbhash and dominant_color describe the image as
   * THIS caller is shown it: when a display restriction withholds the mask
   * from the caller they are computed without it (the grounding fields on
   * the derivative's own alpha, else unset), so a withheld mask never
   * reaches the caller through a field derived from it.
   *
   * The fraction of the image's height that is transparent below its lowest
   * opaque row, 0 to 1: how far to lower the image so the figure stands on
   * the shelf. Unset when not measured; 0 is a measurement (the figure
   * touches the bottom edge).
   *
   * @generated from field: optional double bottom_margin_frac = 9;
   */
  bottomMarginFrac?: number | undefined;

  /**
   * Where the figure's base meets the shelf. Unset when not measured or when
   * no opaque row was found.
   *
   * @generated from field: coordinator.v1.ContactBand contact_band = 10;
   */
  contactBand?: ContactBand | undefined;

  /**
   * A ThumbHash (github.com/evanw/thumbhash) of the image as this caller is
   * shown it, the mask applied only when the caller is sent one: the
   * placeholder while it loads. Empty when unknown.
   *
   * @generated from field: bytes thumbhash = 11;
   */
  thumbhash: Uint8Array;

  /**
   * The dominant color of the image as this caller is shown it, as
   * "#rrggbb", lowercase. Empty when unknown.
   *
   * @generated from field: string dominant_color = 12;
   */
  dominantColor: string;

  /**
   * The derivative's tiers (ImageTier, 0.8.0), in strictly ascending
   * long_edge_px, at most 8. Empty when none is minted yet or when `url` is
   * empty; the client then draws `url`.
   *
   * @generated from field: repeated coordinator.v1.ImageTier tiers = 13;
   */
  tiers: ImageTier[];
};

/**
 * Describes the message coordinator.v1.ProductImage.
 * Use `create(ProductImageSchema)` to create a new message.
 */
export const ProductImageSchema: GenMessage<ProductImage> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_catalog, 10);

/**
 * An alpha mask the client composites over its derivative at display time.
 * Same pixel dimensions as its derivative.
 *
 * @generated from message coordinator.v1.ImageMask
 */
export type ImageMask = Message<"coordinator.v1.ImageMask"> & {
  /**
   * Hex SHA-256 of the mask bytes.
   *
   * @generated from field: string mask_id = 1;
   */
  maskId: string;

  /**
   * e.g. "image/png"; its alpha channel is the mask. Empty when unknown.
   *
   * @generated from field: string content_type = 2;
   */
  contentType: string;

  /**
   * Content-addressed and immutable, cached like ProductImage.url. Empty
   * when no public media base is configured.
   *
   * @generated from field: string url = 3;
   */
  url: string;

  /**
   * The mask's tiers (ImageTier, 0.8.0), masks themselves, in strictly
   * ascending long_edge_px, at most 8. They travel only inside the mask, so
   * whatever withholds the mask withholds them. Empty when none is minted yet
   * or when `url` is empty.
   *
   * @generated from field: repeated coordinator.v1.ImageTier tiers = 4;
   */
  tiers: ImageTier[];
};

/**
 * Describes the message coordinator.v1.ImageMask.
 * Use `create(ImageMaskSchema)` to create a new message.
 */
export const ImageMaskSchema: GenMessage<ImageMask> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_catalog, 11);

/**
 * The opaque pixels in the bottom contact band, the lowest 8 % of the image's
 * height ending at its lowest opaque row, as fractions of the image width.
 *
 * @generated from message coordinator.v1.ContactBand
 */
export type ContactBand = Message<"coordinator.v1.ContactBand"> & {
  /**
   * Horizontal centre of the band's opaque pixels, 0 to 1 from the left.
   *
   * @generated from field: double center_x_frac = 1;
   */
  centerXFrac: number;

  /**
   * Width of the band's opaque pixels, 0 to 1.
   *
   * @generated from field: double width_frac = 2;
   */
  widthFrac: number;
};

/**
 * Describes the message coordinator.v1.ContactBand.
 * Use `create(ContactBandSchema)` to create a new message.
 */
export const ContactBandSchema: GenMessage<ContactBand> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_catalog, 12);

/**
 * ---------------------------------------------------------------------------
 * SearchProducts — catalog-wide free-text search. Defined in 0.2.0 and
 * answered UNIMPLEMENTED until the spine's search read lands; filters arrive
 * as additive fields then.
 * ---------------------------------------------------------------------------
 *
 * @generated from message coordinator.v1.SearchProductsRequest
 */
export type SearchProductsRequest = Message<"coordinator.v1.SearchProductsRequest"> & {
  /**
   * Free text, Latin or kana. Empty is INVALID_ARGUMENT.
   *
   * @generated from field: string query = 1;
   */
  query: string;

  /**
   * 0 = the server default; capped at 50.
   *
   * @generated from field: uint32 page_size = 2;
   */
  pageSize: number;

  /**
   * Empty for the first page, else the previous next_page_token.
   *
   * @generated from field: string page_token = 3;
   */
  pageToken: string;
};

/**
 * Describes the message coordinator.v1.SearchProductsRequest.
 * Use `create(SearchProductsRequestSchema)` to create a new message.
 */
export const SearchProductsRequestSchema: GenMessage<SearchProductsRequest> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_catalog, 13);

/**
 * @generated from message coordinator.v1.SearchProductsResponse
 */
export type SearchProductsResponse = Message<"coordinator.v1.SearchProductsResponse"> & {
  /**
   * @generated from field: repeated coordinator.v1.ProductCard products = 1;
   */
  products: ProductCard[];

  /**
   * Empty on the last page.
   *
   * @generated from field: string next_page_token = 2;
   */
  nextPageToken: string;
};

/**
 * Describes the message coordinator.v1.SearchProductsResponse.
 * Use `create(SearchProductsResponseSchema)` to create a new message.
 */
export const SearchProductsResponseSchema: GenMessage<SearchProductsResponse> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_catalog, 14);

/**
 * ---------------------------------------------------------------------------
 * ImageTier — one sized tier (a rung) of a derivative or of its mask (0.8.0),
 * so a client decodes the size it needs rather than the full picture, and a
 * phone can keep the small ones offline. Carried by ProductImage.tiers and
 * ImageMask.tiers; declared last so the messages already shipped keep their
 * place in the generated descriptor.
 *
 * WHAT A TIER IS. A downscaled copy of its parent picture (the derivative or
 * its mask): the whole picture scaled uniformly so its long edge is
 * long_edge_px. NEVER UPSCALED: a tier is never past its parent's own long
 * edge. Never cropped, padded or rotated, so a tier has its parent's aspect
 * to within rounding, and every fraction measured on the full image (the
 * grounding fields) holds on every tier.
 *
 * WHAT IS ENFORCED. When the parent's size is known (ProductImage width and
 * height both above 0), each side of a tier is within 1 px of the parent's
 * side scaled to long_edge_px and ROUNDED, round(W * long_edge_px / L) for the
 * width, L being the parent's long edge, and no tier is past L. When the size
 * is 0 (unknown), ingest skips both checks, so neither is promised.
 *
 * THE LADDER. The rungs are those of 256, 512, 1,024 and 2,048 px below the
 * parent's own long edge, plus one at the parent's own size when that is at
 * most 2,048 px, so a parent has at most four tiers today and never two of
 * one size. The contract does not fix the ladder, only the rules here: a
 * tier's long edge is at most 4,096 px, and a smaller rung, or a larger one
 * up to that cap, can come later without a contract change. A client picks
 * by long_edge_px and never assumes a rung is present.
 *
 * A MASK'S TIERS ARE MASKS: images whose alpha channel is the mask, as the
 * full mask's is, scaled from the full mask and never re-predicted. A mask
 * tier is sized from the derivative's width and height. PAIR BY
 * long_edge_px: a mask tier and the derivative tier with the same
 * long_edge_px pair, and a client composites a derivative tier only with the
 * mask tier of the same long_edge_px. Their pixel sizes may differ (180x256
 * and 182x256 can both pass), so a client does not assume the same size.
 * Where the mask has no tier of that size yet, the client uses a size both
 * have, or the full derivative with the full mask.
 *
 * GEOMETRY NEVER COMES FROM A TIER: a client sizes the picture from
 * ProductImage width and height and the grounding fields, and stretches a
 * tier and its mask tier over that one box.
 *
 * TIERS HAVE NO STATUS OF THEIR OWN. They follow their parent: an image's
 * tiers are sent only with the image, and a mask's tiers travel only inside
 * its ImageMask, never beside the derivative's. So whatever withholds an
 * image withholds its tiers, and whatever withholds a mask withholds the
 * mask's tiers too (DISPLAY RESTRICTIONS; golden/display-vectors.json
 * `tiers` has the cases). A client that drops an image or a mask a fresh
 * list no longer carries drops their tiers with them.
 *
 * WHERE A TIER IS FETCHED. `url` is the public media base, a slash and the
 * derivative_id; a tier is served at that same base, a slash and the
 * lowercase hex of its sha256, content-addressed and immutable like `url`.
 * The address travels as raw bytes and no URL is sent, which keeps a list
 * small on a slow link. Tiers are sent only when the url of their image (or
 * mask) is. Every tier is WebP ('image/webp'), a mask's tier with the alpha
 * channel that is the mask.
 *
 * An image with no tiers (sent by a server built before 0.8.0, or not minted
 * yet) is drawn from `url` as before; a client built before 0.8.0 skips the
 * field and does the same.
 * ---------------------------------------------------------------------------
 *
 * @generated from message coordinator.v1.ImageTier
 */
export type ImageTier = Message<"coordinator.v1.ImageTier"> & {
  /**
   * The rung: the tier's long edge in pixels, max(width, height). Never 0,
   * never past the parent's own long edge and never over 4,096.
   *
   * @generated from field: uint32 long_edge_px = 1;
   */
  longEdgePx: number;

  /**
   * SHA-256 of the tier's bytes, raw (32 bytes): its content address on the
   * public media base (WHERE A TIER IS FETCHED). Its address, not its
   * identity: two parents may share the same tier bytes.
   *
   * @generated from field: bytes sha256 = 2;
   */
  sha256: Uint8Array;

  /**
   * The tier's pixel width and height.
   *
   * @generated from field: uint32 width = 3;
   */
  width: number;

  /**
   * @generated from field: uint32 height = 4;
   */
  height: number;

  /**
   * The tier's size at rest, in bytes: what lets a phone budget its offline
   * storage before a fetch. 0 = unknown, and a size the spine holds over
   * 4,294,967,295 (far past any 4,096 px WebP) is sent as unknown too.
   *
   * @generated from field: uint32 bytes = 5;
   */
  bytes: number;
};

/**
 * Describes the message coordinator.v1.ImageTier.
 * Use `create(ImageTierSchema)` to create a new message.
 */
export const ImageTierSchema: GenMessage<ImageTier> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_catalog, 15);

/**
 * ---------------------------------------------------------------------------
 * KnownImageList — one list the client holds and the version it came with
 * (LIST VERSIONS, 0.11.0). Declared last so the messages already shipped keep
 * their place in the generated descriptor.
 * ---------------------------------------------------------------------------
 *
 * @generated from message coordinator.v1.KnownImageList
 */
export type KnownImageList = Message<"coordinator.v1.KnownImageList"> & {
  /**
   * As GetProductImagesRequest.head_ids names the head.
   *
   * @generated from field: string head_id = 1;
   */
  headId: string;

  /**
   * ProductImages.version, exactly as it came with the list the client holds.
   *
   * @generated from field: string version = 2;
   */
  version: string;
};

/**
 * Describes the message coordinator.v1.KnownImageList.
 * Use `create(KnownImageListSchema)` to create a new message.
 */
export const KnownImageListSchema: GenMessage<KnownImageList> = /*@__PURE__*/
  messageDesc(file_coordinator_v1_catalog, 16);

/**
 * ---------------------------------------------------------------------------
 * ProductKind — what a product is, for the client's own use of it (0.5.0).
 *
 * The spine's source classifies every item under a category of its own (MFC:
 * Prepainted, Trading, Linens, On Walls, Video, ...); the coordinator maps that
 * category onto one of these. FIGURE is a thing to stand on a shelf. GOODS is
 * merchandise that is not shelved as a figure (a towel, a tapestry, a poster).
 * MEDIA is a recording or a book. A client that shelves figures (the case view)
 * shelves FIGURE and an unset kind, and leaves the rest to its lists.
 *
 * Additive: an older client never reads the field and shows everything as it
 * did. A newer server's value an older client has not heard of arrives as its
 * raw number (proto3 enums are open); treat one you do not know as unset.
 * ---------------------------------------------------------------------------
 *
 * @generated from enum coordinator.v1.ProductKind
 */
export enum ProductKind {
  /**
   * Never set on purpose: the card's `kind` is simply absent when unknown. The
   * zero value is what an enum decodes to when nothing was written.
   *
   * @generated from enum value: PRODUCT_KIND_UNSPECIFIED = 0;
   */
  UNSPECIFIED = 0,

  /**
   * @generated from enum value: PRODUCT_KIND_FIGURE = 1;
   */
  FIGURE = 1,

  /**
   * @generated from enum value: PRODUCT_KIND_GOODS = 2;
   */
  GOODS = 2,

  /**
   * @generated from enum value: PRODUCT_KIND_MEDIA = 3;
   */
  MEDIA = 3,
}

/**
 * Describes the enum coordinator.v1.ProductKind.
 */
export const ProductKindSchema: GenEnum<ProductKind> = /*@__PURE__*/
  enumDesc(file_coordinator_v1_catalog, 0);

/**
 * ---------------------------------------------------------------------------
 * CatalogService — READ-ONLY.
 *
 * ERROR CONTRACT:
 *   * an empty or oversized batch, a ref with no case set, or a page_token
 *     not issued for this batch -> INVALID_ARGUMENT, before any spine call.
 *   * missing or invalid OIDC token or DPoP proof -> UNAUTHENTICATED, as
 *     CompareService.
 *   * a ref that matches nothing -> OK, listed in `unresolved`.
 *   * the caller lacks an entitlement -> OK. Nothing on these messages is
 *     gated in 0.2.0.
 *   * a display restriction withholds an image or a mask from the caller ->
 *     OK, the image or mask absent and the restriction not named (DISPLAY
 *     RESTRICTIONS).
 *   * a known entry that breaks LIST VERSIONS rule F (more than 200 entries,
 *     a head_id not in head_ids, a duplicate, or a version empty, over 64
 *     characters or outside printable ASCII) -> INVALID_ARGUMENT, before any
 *     spine call.
 *   * spine unreachable -> UNAVAILABLE. Every call is a pure read and may be
 *     retried freely.
 *   * SearchProducts -> UNIMPLEMENTED until served.
 * ---------------------------------------------------------------------------
 *
 * @generated from service coordinator.v1.CatalogService
 */
export const CatalogService: GenService<{
  /**
   * @generated from rpc coordinator.v1.CatalogService.GetProducts
   */
  getProducts: {
    methodKind: "unary";
    input: typeof GetProductsRequestSchema;
    output: typeof GetProductsResponseSchema;
  },
  /**
   * @generated from rpc coordinator.v1.CatalogService.GetProductImages
   */
  getProductImages: {
    methodKind: "unary";
    input: typeof GetProductImagesRequestSchema;
    output: typeof GetProductImagesResponseSchema;
  },
  /**
   * @generated from rpc coordinator.v1.CatalogService.SearchProducts
   */
  searchProducts: {
    methodKind: "unary";
    input: typeof SearchProductsRequestSchema;
    output: typeof SearchProductsResponseSchema;
  },
}> = /*@__PURE__*/
  serviceDesc(file_coordinator_v1_catalog, 0);


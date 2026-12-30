# fc-api-contract

`coordinator.v1` — the **client-facing** wire contract served by `fc-coordinator` and consumed by
`fc-mobile`. Protos are the source of truth; TypeScript is generated from them, committed, and
published to GitHub Packages as `@figurecollecting/fc-api-contract`.

## What lives here, and what does not

| | |
|---|---|
| **Here** | Anything that crosses the wire between a client and the coordinator: request/response messages, the sync event, enums, service definitions. Generated, never hand-edited. |
| **`fc-shared`** | Hand-written, human-facing TypeScript: UI vocabulary, the api client shape, stores, helpers. Where it describes the same concept as a message here, it **re-exports** the generated type rather than redeclaring it — a redeclared type is how `figureDisplayMeta.ts` became a stale mirror. |
| **`fc-ingest-contract`** | The **spine** contract (`ingest.v1`, `read.v1`), spoken inside the mesh between the scraper, fc-aggregation and the coordinator. The coordinator depends on both packages: on the spine contract because it *calls* the spine, on this one because it *serves* the client. |

The package ships a few **hand-written helpers**, and only for grammars that are part of the wire
contract: the `version` token (`parseVersion`, `compareVersion`, `canonicalInstant`,
`canonicalVersion`, and the `Hlc` that mints tokens), the facet keys (`parseUserFacetKey`,
`parseServerFacetKey`, `buildFacetKey` and one builder per family, `parseCollectionRef`, and the
MFC import's `canonicalMfcId`, `mfcImportOccName` and `importOccIdFromMac`) and the origin trace id
(`isTraceId`). The coordinator and every client must order and validate these identically, so they
live next to the protos with shared test files, `golden/version-vectors.json`,
`golden/key-vectors.json` and `golden/import-vectors.json`. Convenience wrappers and UI helpers
still belong in `fc-shared`.

## The compatibility rule

**Additive only. Never rename a field. Never renumber a field. Never delete one.**

This is stricter than the spine contract's rule, and the reason is the consumer, not taste. The
spine's consumers are operator-deployed services that redeploy together, so `buf breaking
--use WIRE_JSON` — "can a new server and an old server still exchange bytes?" — is the right
question there.

This contract's consumers are **phones**. A PWA installed six months ago is still running its own
copy of these types and will not update because we shipped. Deleting a field does not break its
parser; unknown fields are skipped. It blanks a screen.

So the breaking check here runs buf's strictest category, `FILE`, which adds `FIELD_NO_DELETE`,
`ENUM_VALUE_NO_DELETE`, `MESSAGE_NO_DELETE` and `RPC_NO_DELETE` on top of everything `WIRE_JSON`
checks. (`WIRE_JSON` waves through a field or enum-value deletion once the number is reserved,
which is exactly how a careful author retires one.) The rule above is not a convention anyone has
to remember; CI enforces it.

The payload JSON Schemas get the same treatment, because `buf` cannot see them: a published schema
never gains a property (a new attribute is a new facet key, since every write replaces the whole
payload). `scripts/schema-growth.ts` (`npm run schema-growth`, in the contract job and before every
publish) compares each schema the previous `v*` tag published with the working tree: every keyword
must be unchanged at every depth except the annotations (`title`, `description`, `$comment`,
`examples`), which no validator reads, and `enum`, which may only grow. An `enum` gained where there
was none narrows what the schema accepts, so it is flagged too. So no property, pattern property or
subschema is added or removed, a closed object stays closed, and no type, bound, pattern or format
changes. A schema is removed only by retiring it by name in the script's `RETIRED_SCHEMAS`.

**The gate of record is the contract job on the PR**, where a break is cheap to fix. The publish
workflow re-runs the same check as belt and braces, because a tag can be cut from any commit and
an npm version is immutable once it exists. That second run is only meaningful because
`scripts/buf-breaking.sh` excludes tags pointing at `HEAD`: at tag-push time the highest `v*` tag
*is* the release being cut, so selecting it naively would compare a release against itself and
pass anything. The script also refuses to run in a shallow clone, where no tags are visible and
the skip path would otherwise report "first release" over a real break.

In practice:

- **Adding** a field, an enum value, a message or an RPC is always fine.
- **Retiring** a field means leaving it in place and ignoring it, or `reserved`-ing the number and
  the name so it can never be reused. A reused number makes an old app read the new field as the
  old one.
- **Changing meaning in place** is the one break `buf` cannot see. Repurposing `version` from an
  `as_of` token to a counter would pass every check and corrupt every phone in the field. Add a new
  field instead.
- Enum values that an old client has never heard of survive its decode as raw numbers (proto3 enums
  are open), which is what `*_UNSPECIFIED = 0` is for: it lets a client tell "not set" from
  "something newer than me".

## Layout

```
proto/coordinator/v1/compare.proto   Compare pass-through (spine read.v1, carried verbatim)
proto/coordinator/v1/sync.proto      SyncEvent + Delta / Push / Status, version and facet-key grammar
proto/coordinator/v1/catalog.proto   ProductCard reads: GetProducts / GetProductImages / SearchProducts
proto/coordinator/v1/import.proto    ImportMfcExport
proto/coordinator/v1/report.proto    ReportService.Submit: the app's error reports
proto/coordinator/v1/curation.proto  CurationService: correct the height of a product, and undo it
src/gen/                             generated TypeScript — COMMITTED, never hand-edited
src/index.ts                         re-export barrel
src/version.ts, src/hlc.ts           version grammar, comparator, HLC
src/sync-vocabulary.ts               facet-key grammar and builders, occurrence statuses, REJECTED reason codes
src/origin-trace.ts                  the form of SyncEvent.origin_trace (isTraceId)
src/report.ts                        validateClientReport, mintReportId, isReportId, the report log keys
golden/version-vectors.json          version cases every implementation tests against
golden/key-vectors.json              facet-key and MFC-id cases every implementation tests against
golden/import-vectors.json           replayed server scenarios, re-imports and review cases (R1-R8)
golden/display-vectors.json          display restriction cases: scope, level and viewer context
golden/photo-pick-vectors.json       photo pick pushes (valid, bad id, DELETE), what is shown, and last-writer-wins orders
golden/account-pref-vectors.json     theme, case look and recent searches: pushes and last-writer-wins orders per family
golden/price-headline-vectors.json   card price headlines: from, range, none, stale at fresh_until, malformed
golden/report-vectors.json           error reports: valid ones and one per broken rule, with its rule id
golden/report-canaries.json          user data no report field may carry
schemas/                             JSON Schemas for the facet payloads, one per family, closed forever
scripts/buf-breaking.sh              buf breaking against the previous v* tag
scripts/schema-growth.ts             no published payload schema gains a property
tests/                               codec round-trips and the invariants the comments claim
```

`src/gen` is committed on purpose. `fc-ingest-contract` gitignores its generated output; this repo
does not, because a wire-type change should be visible in a pull-request diff, and because CI can
then prove the committed output is what the protos actually produce (`npm run generate` followed by
`git diff --exit-code`). Generated code that only exists at publish time can be neither reviewed
nor drift-checked.

**Payloads cross the wire as JSON text, never `google.protobuf.Struct`.** `CompareResponse.result_json`
and `SyncEvent.payload` are strings. `ProductCard` is the one typed read: the coordinator maps the
spine's JSON onto it through an allowlist, because a card is cached on the phone and an unknown key
or an original's image URL must never reach it. Its values are still strings. `Struct` folds every JSON number to float64, which silently
corrupts a long product code or a trailing-zero price. Instants are raw ISO-8601 strings for the
same reason, never `google.protobuf.Timestamp`: PostgreSQL is the arbiter of meaning and the wire
carries the token it arbitrated. This is inherited verbatim from `read.v1`.

## The `version` token

`SyncEvent.version` is the merge token: a client applies an event when `version > local[facet_key]`.
That is a **string** comparison, so the spelling is part of the contract.

**Instant: UTC, a trailing `Z`, exactly six fractional digits** — `2026-09-14T11:30:00.123456Z`.
An offset spelling (`+09:00`) breaks the identity between lexicographic order and instant order
outright. Variable precision breaks it more quietly: PostgreSQL renders a zero fraction as
`...:00Z`, and `.` sorts below `Z`, so `2026-09-14T11:30:00Z` sorts *greater* than
`2026-09-14T11:30:00.000000Z` — one instant, two spellings, inverted.

**User-owned facets carry the HLC form** (0.2.0), `<instant>#<10-digit counter>#<32-hex device id>`:

```
2026-09-14T11:30:00.123456Z#0000000007#0f3a5c7e9b1d2f4a6c8e0b2d4f6a8c0e
```

The device id is the enrolled device's uuid, lowercase and dashless; the MFC import writes under the
reserved all-zero id. Every segment is fixed width, so bytewise order is version order and the
device id makes it total. Tokens in the grammar order the same under C, glibc and ICU collations,
but an out-of-grammar token (an uppercase or dashed device id) does not, so the server rejects one
before storing it and compares with `compareVersion()` or on a `TEXT COLLATE "C"` column, never
with `<` under a locale collation. The `Hlc` mints each edit above its facet's local version
(`tick(base)`), trusts the wall clock after a sleep and recovers from a clock jump through
`rebase()`. `sync.proto` rule 5 has the ordering table and the clock rules;
`golden/version-vectors.json` has the cases.

A grammar change passes `buf breaking`, so it is a semantic break buf cannot see. 0.2.0 made one
(0.1.0 sketched `<instant>#<counter>` with no device id) and it is safe only because no 0.1.0
`SyncService` consumer exists. The grammar is frozen from here: extend it only by a further
fixed-width suffix, never by a separate field.

## Facet keys and payloads

`sync.proto` rule 6 is the key table. A user's collection is **per copy**: each copy is an
occurrence (`occ/{occ}/head`, `/status`, `/collection`, `/disposal`, `/tag/{tag}`), a quantity is
the count of live copies, figure-level fields and tags live under `uf/{head_id}/…`, and
collections and tags have name facets (`coll/{kind}/{cid|default}/name`, `tag/{tag}/name`). The
server owns `occ/{occ}/origin` and the import's items (`imp/{site}/figure|held|change|align/{head_id}`
and the marker `imp/{site}/import`); a user answers an item with `res/{site}/{head_id}` and keeps the
import's preferences in `pref/{site}/import`. **The server decides** (`import.proto` THE SERVER
DECIDES): every pushed event carries the basis it was made on, a late edit is replayed where it
belongs, a change only MFC made is applied and listed with its undo, and conflicts, divergences,
held edits and what to change on MFC by hand come back as items the client shows right after the
import, once it has pulled the import's transaction. A late edit another device has already reacted to is held, a copy's head,
status, filing and disposal together, until the user keeps or drops it. Copies the import creates
get occ ids keyed by a secret only the coordinator holds. Every payload schema is closed and stays closed:
a new attribute is a new facet key, never a new property, because every write replaces the whole
payload and an older writer would drop a property it does not know.

A key change passes `buf breaking` too. **0.3.0 made one**: it retired 0.2.x's per-figure
`holding/{head_id}/status|count` grain for per-copy occurrences (a Push of a `holding/*` key is now
REJECTED `facet_key_not_user_owned`). It is safe only because no device had installed 0.2.x and no
import had run; 0.2.x is deprecated. `golden/key-vectors.json` and the vocabulary tests guard the
grammar: every valid key parses to exactly one family and builds back to itself.

## Display restrictions

**Display restrictions** (`catalog.proto` DISPLAY RESTRICTIONS, Ross 2026-09-26; orchestrator ruling
2026-10-09): every image and its mask are shown to every viewer by default, in a user's own views and
in the links they share. A restriction per image, product or source overrides that default with a
scope (`no_display`, `owner_views_only`, `no_share`, `no_mask`) and only ever withholds: every one
that applies withholds what its scope names (the union), whatever its level, and an unrecognised scope
or level fails closed. The coordinator evaluates them with the viewer context (`owner`, `share_link`,
`anonymous`) wherever it builds an image list, logs a denial only when one withheld something, and
never names one to the caller: a withheld primary is replaced by the first image shown, so a list
reads as if the withheld image never existed. 0.4.0 adds the rule and `golden/display-vectors.json`;
no field changed: the mask, the grounding fields and the physical dimensions shipped in 0.3.0.

## Image tiers

`ProductImage.tiers` and `ImageMask.tiers` (0.8.0, additive: fields 13 and 4, a repeated `ImageTier`, nothing
moved) carry downscaled copies of a derivative and of its mask, so a client decodes the size it needs. A tier is
the whole picture scaled to `long_edge_px`, never upscaled and never cropped, padded or rotated, so it keeps its
parent's aspect; the rungs are 256, 512, 1,024 and 2,048 px below the parent's long edge plus one at its own
size when that is at most 2,048 px (cap 4,096). A client composites a photo tier only with the mask tier of the
same `long_edge_px`. A tier has no status of its own: whatever withholds an image withholds its tiers, and mask
tiers travel inside the mask, so `no_mask` drops them (`golden/display-vectors.json` `tiers`). The address is
the raw `sha256`, fetched at the public media base like `url`; an image without tiers is drawn from `url`.

## Price headline

`ProductCard.price_headline` (0.10.0, additive: field 17, a `PriceHeadline`, nothing moved) is the card's
price: "from X", or "X to Y" for an entry with more than one edition. X is the lowest price in new condition
that is truly available, paid in full and confidently matched, across the head's stores and editions; Y is the
highest of the per-edition lowest prices and is sent, with its store, only when its US dollar value is above X's
to the cent. Amounts are decimal strings in the store's own currency, with approximate US dollar values for
sorting and filtering. Prices are not entitlement-gated. How old a price may be is the server's setting: a
client shows the price's age from `as_of` and never shows the headline at or after `fresh_until`, online or
offline. Absent means no confident price within that limit; a malformed headline reads as absent.
`golden/price-headline-vectors.json` has the cases.

## Image list versions

`GetProductImagesRequest.known`, `ProductImages.version` and `GetProductImagesResponse.unchanged_head_ids`
(0.11.0, additive: fields 4, 3 and 3, nothing moved) let a client re-read its collection's image lists and be
sent only the ones that changed. The server issues an opaque version with each whole list as this caller is
sent it; the client keeps it with that list and sends it back in `known`; the server names the head in
`unchanged_head_ids` only when the list it would send now has exactly that version, and cuts pages between heads
only when the request carries `known`. **Absence is never unchanged**: a head missing from both `products` and
`unchanged_head_ids` in a complete batch has no image this caller may be shown, as before. A server or client
built before 0.11.0 ignores the fields and answers or reads in full. `catalog.proto` LIST VERSIONS rules A to G
have the details; the version's form is the server's, so there are no golden vectors for it.

## Product kind

`ProductCard.kind` and `ProductCard.category` (0.5.0, additive: fields 15 and 16, an enum and nothing moved)
say what a product is, so a client can keep merchandise off its shelves. The spine's source files every item
under a category of its own (MFC: Prepainted, Trading, Linens, On Walls, Video, ...); `category` carries that
name verbatim and `kind` (`ProductKind`: `FIGURE`, `GOODS`, `MEDIA`) is the coordinator's reading of it. **Unset
means unknown**: the spine holds no category, or one the coordinator cannot place, and a client treats the
product as it did before the field existed, as a figure. A kind an older client has not heard of arrives as a raw
number (proto3 enums are open): treat it as unset.

## Figure labels and references

`uf/{head_id}/label` and `uf/{head_id}/refs` (0.6.0, additive: two new keys, no field and no existing schema
changed) serve a figure the catalogue has no product for: an unlicensed resin, a piece no store lists. The
writer mints the head (any lowercase uuid that is not a product id); `GetProducts` lists it in `unresolved`,
which is not an error; the label (`name`, and `maker`, `series`, `scale`, `edition` when known) is what the
figure is shown under while it has no card, and a card always wins. `refs` keeps up to ten http or https links
as the user wrote them, in RFC 3986 characters only, and nothing fetches them. Both schemas are closed: a
property added later is a new facet, never a new property of these.

## Photo pick

`photo/{head_id}/pick` (0.9.0, additive: one new key, no field and no existing schema changed) is the photo a
user chose to show for a figure ("Use for me"), synced like any other facet. Its payload names the image by its
`derivative_id`, as `ProductImage.derivative_id` carries it: 64 lowercase hex characters. It is never an
address, so nothing a device pushes is ever fetched and no host has to be checked. Last writer wins across
devices, and "use default" is a DELETE. A client shows a pick only while the figure's image list carries an
image with that id, and draws it from that entry (its tiers when it has them, else its url); otherwise it shows
the default as if there were no pick, so a pick never shows a withheld image. A pick by itself puts no figure in
the library. After an ER merge the newest pick event across the merged heads decides, a "use default" included,
so an older pick on an absorbed figure never comes back.
`golden/photo-pick-vectors.json` has the pushes (valid, bad shape, uppercase, wrong length, DELETE), what is
shown for a pick that is or is no longer in the list, the last-writer-wins orders and the merged cases.

## Account preferences

`pref/theme`, `pref/case` and `pref/recents` (0.9.0, additive: three new keys, no field and no existing schema changed)
join the photo pick as what belongs to the account, not to a device (Ross, 2026-11-21): the app theme, the look
of the display case and the recent searches, one key each per account. One rule for all four: last writer wins
per key by `version`, a value is replaced whole (two case looks or two lists of searches are never merged), and
a DELETE is the app's default. The case's tab order, the depth control's shape and the dismissed do-not-fit
list stay on the device and are not in the payload. A device that holds values from before 0.9.0 pushes each
once, after its first Delta, and only for a key the account has no event for. The server keeps only the latest
value of each of the three: a replaced value is erased, and a DELETE erases the stored one, so no history of
past searches is kept (`sync.proto` rule 6 RETENTION). A search is trimmed, not empty, at most 200 code points,
with no control character or lone surrogate. `golden/account-pref-vectors.json` has the pushes and the
last-writer-wins orders for each family.

## Origin trace

`SyncEvent.origin_trace` (0.7.0, additive: field 7, nothing moved and no payload schema changed) is a
random W3C trace id the client mints with an edit, one per user action, so a Push made hours later can be
traced back to the action that made the edit. It is Push only and diagnostic only: a missing or malformed
value is ignored and never rejected, and the server never stores or echoes it. It is not part of replay
identity: the server clears it before it records or compares a batch, so a retry that adds, changes or drops
it is still a replay. A server built before 0.7.0 drops the unknown field only over JSON (over binary it keeps
it and would compare it), so a client that sets it pushes JSON. `isTraceId()` checks the form, so the client
that mints the id and the server that logs it agree on which values are malformed.

## Error reports

`ReportService.Submit` (0.12.0, additive: a new file, nothing else moved) carries one `ClientReport`: what
failed in the app and where in its own bundled code, with the trace ids of the requests that led up to it.
It has no free text. Every field is an enum, a bounded number, a bool or a string of a fixed shape
(`report.proto` lists each bound), so a figure name, a search term, a barcode or an email has no free-text
field to ride in. `validateSubmitRequest()` is the one check, run by the app before it sends and by the server
on what it receives (`validateClientReport()` checks the report alone); it returns null or a rule id
from `REPORT_RULES`. A field the contract does not have is rejected (`report.unknown_field`) in JSON and
in binary, so the server decodes with `ignoreUnknownFields: false`, not Connect's lenient default.
`golden/report-vectors.json` holds a valid and an invalid case for every rule, binary bodies included,
and `golden/report-canaries.json` the user data no field may carry. `mintReportId()` draws a report id
from a CSPRNG; `isReportId()` checks one. A repeat of a report_id from the same signed-in device is answered OK and
logged once. A report stays valid for 16 days (the minute window). The server keeps each report_id it has seen
for at least 16 days while it runs; a restart or a second server process may log one repeat.

A shape check cannot tell a value made to fit a shape from a real one, so all four string fields rely on
the app. Letters or digits taken from data fit a report id, and hex taken from an id fits a build id, so
the app sets `report_id` only from `mintReportId()` and `build_id` only from its build constant. An
email, a figure name or a barcode can be made to fit an asset name, and a uuid or an EAN-8 its hash, so
the app sends only files its own build emitted. Hex taken from an id fits a trace id, so the app sends
only trace ids it minted itself for the signed-in account.

The validator is hand-written rather than protovalidate annotations. An annotated proto embeds
`buf/validate/validate.proto`: in `@bufbuild/protovalidate` 1.3.2 its descriptor module alone is
15,273 bytes with gzip -9 (85,367 raw), and the runtime's own modules another 50,297 bytes with gzip -9
before its CEL and RE2 dependencies, against an 8 KB budget for the app.

**Log keys (frozen).** The server writes an accepted report as one line whose keys are `report_` + the
field name, and two keys of its own. `report_id` is already prefixed, so it is not prefixed twice. Each
list is printed as one JSON string: `report_frames` as a list of `{"asset","line","col"}` objects,
`report_traces` as a list of trace ids. Enum values are logged by name without their prefix
(`SYNC_PASS`). `reportLogFields()` returns the 13 field values exactly as they are logged, so the line
is never a print of the message. A key is added only with a new field; none is renamed or reused. Type:
`s` string, `n` number, `b` bool.

| Key | Type | Value |
|---|---|---|
| `report_id` | s | `ClientReport.report_id` |
| `report_kind` | s | `kind` |
| `report_error_class` | s | `error_class` |
| `report_connect_code` | s | `connect_code` |
| `report_http_status` | n | `http_status` |
| `report_route` | s | `route` |
| `report_frames` | s | `frames`, one JSON string |
| `report_traces` | s | `traces`, one JSON string |
| `report_build_id` | s | `build_id` |
| `report_online` | b | `online` |
| `report_device` | s | `device` |
| `report_minute` | n | `minute` |
| `report_repeats` | n | `repeats` |
| `report_rule` | s | on a rejected report only: the rule id from `REPORT_RULES` |
| `report_limit` | s | on a limited report only: `device`, `account` or `global` |

`REPORT_LOG_KEYS` exports the same 15 keys in this order.

## Corrected heights

`CurationService` and `ProductCard.height_corrected` (0.13.0, additive: a new file and field 18, nothing moved)
let the few people who hold the right to correct sizes correct the height of a product, for every user, and take
the last change back. `curation.proto` states each rule at its field; what a client needs to know:

- **Draw it as typed.** When `height_corrected` is true, a person entered `height_mm`: the client draws exactly
  that height and reads nothing into it. The field is unset otherwise and never false on the wire.
- **The server knows who.** No request names a person. `GetCapabilities` is only for showing the button; the
  right is asked again on every call, and everybody without an explicit yes gets `PERMISSION_DENIED` with the
  same text whatever the reason.
- **One `request_id` per save, kept over every retry.** After `UNAVAILABLE`, `DEADLINE_EXCEEDED` or no answer at
  all the change may have been made: repeat only with the same `request_id`, which never makes it twice.
- **`FAILED_PRECONDITION` means it was changed elsewhere.** Nothing was written: read again with `GetHeight` and
  show what stands there now.
- **Not failures:** an absent `card` (the change was made, read the card again) and an empty `change_id` (the
  same height already stood there as a correction).

A caret does not reach a new minor version below 1.0.0 (`^0.12.0` stops before `0.13.0`), so a consumer raises
the version by hand.

## Two doctrines the messages encode

**The coordinator passes the spine's answer through; it does not re-derive it.**
`CompareResponse.coverage` lifts two facts out of `result_json` rather than computing them.
`redacted` names the facets withheld — same members, same order — so a client can branch on
redaction without parsing the blob. A caller lacking the `inventory_levels` entitlement gets a
**successful** response with the facet absent and named there. Absence is stated, never implied.
`semantics_rev` is the spine's `coverage.semanticsRev`, the stable hash of the orderability
semantics that produced the verdicts inside the blob. It is lifted for a specific reason: `FILE`
strictness protects this *envelope* and cannot see inside `result_json`, so `semanticsRev` is the
only signal a client gets that the spine changed how a verdict is derived.

`coverage` is a proto3 message field and therefore carries presence. Null-check it
(`res.coverage?.redacted`); a server that omits it decodes to `undefined`, not to an empty
`Coverage`.

## Local development

```bash
npm ci
npm run lint        # buf lint (STANDARD, no exceptions)
npm run breaking    # buf breaking vs the PREVIOUS v* tag; skips cleanly when there is none
npm run schema-growth  # no payload schema that tag published changed beyond annotations and enum growth
npm run generate    # regenerate src/gen from proto/ — commit the result
npm run typecheck
npm run build       # tsc -> dist/
npm test            # vitest
npm run test:ci     # vitest with coverage + the 85% gate
npm run verify      # everything above, in the order CI runs it
```

`npm ci` needs no registry token: this package depends only on public `@bufbuild` packages, never
on another `@figurecollecting` one.

## Release

1. Land the change on `develop` through a PR with CI green.
2. Bump `version` in `package.json` on `develop` (semver: a new message or field is a **minor**; a
   change that alters meaning should not be happening — see the compatibility rule).
3. Tag the commit `v<version>` and push the tag.
4. `publish.yml` runs on the tag: it verifies the tag matches `package.json`, then runs `buf lint`,
   the typecheck, the codegen-drift check, `buf breaking` against the previous tag, the build and
   the test suite — each as an explicit step ahead of the publish, so a red gate skips the publish.
   It then packs and publishes to `npm.pkg.github.com` with the ephemeral `GITHUB_TOKEN`.

Those steps are the gate. `prepublishOnly` is **not**: npm runs it on `npm publish` from a
directory, not on `npm pack` and not on `npm publish <tarball>`, which is the path CI takes. It is
still wired up, because a human publishing by hand from a checkout does get it.

**Releases from this repository carry no provenance attestation.** GitHub artifact attestations are
available for private repositories only on Enterprise Cloud; FigureCollecting is on the free plan
and this repo is private. The attest step is present but conditioned on the repository being
public, so provenance returns by itself if that ever changes. fc-shared attests successfully
because fc-shared is public — the shape does not transfer.

Publishing is **org-only**. On a fork the publish job is skipped, so a fork can never publish into
the `@figurecollecting` scope.

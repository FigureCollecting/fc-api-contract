import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../${rel}`, import.meta.url)), 'utf8');
const sync = read('proto/coordinator/v1/sync.proto');
const catalog = read('proto/coordinator/v1/catalog.proto');
const importProto = read('proto/coordinator/v1/import.proto');
const readme = read('README.md');
const displayScopes = () => (JSON.parse(read('golden/display-vectors.json')) as { scopes: Record<string, unknown> }).scopes;
const hlcSource = read('src/hlc.ts');
const vocabSource = read('src/sync-vocabulary.ts');
const genSync = read('src/gen/coordinator/v1/sync_pb.ts');
const pkg = JSON.parse(read('package.json')) as {
  version: string;
  files: string[];
  exports: Record<string, unknown>;
  description: string;
  scripts: Record<string, string>;
};

// Collapse comment markers and whitespace so a rule reflowed across lines still matches.
const prose = (proto: string) => proto.replace(/^\s*(\/\/|\*) ?/gm, '').replace(/\s+/g, ' ');
// The SyncService ERROR CONTRACT, one string per bullet, so an assertion cannot be met by a neighbouring entry.
const errorEntries = () =>
  prose(sync.slice(sync.indexOf('ERROR CONTRACT:') + 'ERROR CONTRACT:'.length, sync.indexOf('service SyncService {')))
    .replace(/ -{10,} ?$/, '')
    .split(' * ')
    .map((e) => e.trim())
    .filter((e) => e !== '');
const errorEntry = (start: string) => {
  const found = errorEntries().filter((e) => e.startsWith(start));
  expect(found, start).toHaveLength(1);
  return found[0]!;
};

describe('sync.proto', () => {
  it('says, where the merge rule is stated, that there is no exception: the import is decided on the server', () => {
    const header = prose(sync.slice(0, sync.indexOf('SEVEN RULES THIS SHAPE ENCODES')));
    expect(header).toMatch(/There is no exception: the MFC import is decided on the server, which places a late edit where it belongs by the basis it was made on \(rule 6, THE IMPORT, ON A CLIENT\), so a client only ever merges by LWW\./);
    for (const doc of [sync, importProto, readme]) expect(doc).not.toMatch(/IMPORT CROSSINGS|IMPORT CONFLICTS|ROW GRAIN|crosses an open edit/);
  });

  it('no longer tells a client to keep its losing payload under the server version', () => {
    expect(sync).not.toMatch(/whatever the outcome/);
    expect(prose(sync)).toMatch(/adopt `current` whole/i);
    expect(prose(sync)).toMatch(/never pair the server's version with the client's losing payload/i);
  });

  it('writes the version grammar and its ordering table into the comment', () => {
    const text = prose(sync);
    expect(text).toMatch(/<instant>#<10-digit counter>#<32-hex device id>/);
    expect(sync).toContain('2026-09-14T11:30:00.123456Z#0000000000#00000000000000000000000000000000');
    expect(text).toMatch(/lowercase, dashless uuid/i);
    expect(text).toMatch(/reserved all-zero device id/i);
    expect(text).toMatch(/COLLATE "C"/);
  });

  it('trusts the wall clock after a forward gap and recovers a jump through rebase', () => {
    const text = prose(sync);
    expect(text).toMatch(/clamped only when the offset looks suspect/i);
    expect(text).toMatch(/a sleep \(monotonic time stalls\) or a wall-clock jump/i);
    expect(text).toMatch(/calls Hlc\.rebase\(\), adopts `current` and re-mints with Hlc\.tick\(base\)/i);
    expect(text).toMatch(/never clamps a base or an observed token/i);
  });

  it('states the bound the Hlc keeps, and when only the server backs it', () => {
    const text = prose(sync);
    expect(text).toMatch(/once anchored and rebased, a tick never passes server-now plus the clamp \(assuming the client's monotonic time keeps server rate\) while the anchor is fresh and every earlier edit minted past the bound has been answered, or re-minted after a rebase if unpushed, and re-minted if REJECTED version_future or dropped, after a rebase if past the fresh Status sample, for any other code/i);
    expect(text).not.toMatch(/while the anchor is fresh \(bar a 1 us carry/i);
    const firstStatus = /the client calls Hlc\.rebase\(\) after each session's first Status \(a no-op when the clock is not ahead\)/i;
    expect(text).toMatch(firstStatus);
    expect(prose(hlcSource.slice(hlcSource.indexOf('Drop whatever the clock holds'), hlcSource.indexOf('rebase(): boolean')))).toMatch(/call it after each session's first Status \(a no-op when the clock is not ahead\)/i);
    expect(text).toMatch(/a stale anchor may tick past server-now plus the clamp, and the server's version_future check is the backstop only when the push precedes real time catching up/i);
    expect(text).not.toMatch(/version_future check catches a jump/i);
    expect(text).toMatch(/the offset restored from the last one/i);
    expect(text).toMatch(/a phone on automatic time keeps its offset near zero and is unaffected/i);
  });

  it('floors every tick at the Status sample and every edit at its facet\'s version', () => {
    const text = prose(sync);
    expect(text).toMatch(/never below that Status sample plus the monotonic time elapsed since it/i);
    expect(text).toMatch(/before minting any edit the client hands the facet's current local version to Hlc\.tick\(base\)/i);
    const rejected = prose(sync.slice(sync.indexOf('PUSH_OUTCOME_REVIEW = 4;'), sync.indexOf('PUSH_OUTCOME_REJECTED = 5;')));
    expect(rejected).toMatch(/re-mints with Hlc\.tick\(base\)/);
    expect(rejected).toMatch(/before minting any edit, not only a re-mint, the client hands Hlc\.tick the facet's current local version/i);
  });

  it('re-mints every unpushed edit past the new present after a rebase, not only the rejected one', () => {
    const text = prose(sync);
    expect(text).toMatch(/after any rebase, re-mint every unpushed edit past the new present, on its facet's server version/i);
    expect(text).toMatch(/a later edit on that facet takes the re-minted version as its base/i);
    const rejected = prose(sync.slice(sync.indexOf('PUSH_OUTCOME_REVIEW = 4;'), sync.indexOf('PUSH_OUTCOME_REJECTED = 5;')));
    expect(rejected).toMatch(/re-mints the same way, on its facet's server version, every other unpushed edit minted before the rebase whose version is past the new present/i);
    const rebaseDoc = prose(hlcSource.slice(hlcSource.indexOf('Drop whatever the clock holds'), hlcSource.indexOf('rebase(): boolean')));
    expect(rebaseDoc).toMatch(/after any rebase, re-mint every unpushed edit past the new present \(above snapshot\(\)\), on its facet's server version/i);
    expect(rebaseDoc).toMatch(/a later edit on that facet takes the re-minted version as its base/i);
  });

  it('says a tick past the bound carries later ticks past it, through the clock and as a base, until it is answered', () => {
    const text = prose(sync);
    expect(text).toMatch(/it holds the clock ahead, and as a base it lifts the next edit on its facet/i);
    expect(text).toMatch(/until real time overtakes it or it has been answered, or re-minted after a rebase if unpushed, and re-minted if REJECTED version_future or dropped, after a rebase if past the fresh Status sample, for any other code, later ticks may pass the bound even on a fresh anchor/i);
    expect(text).not.toMatch(/it is answered, and re-minted if REJECTED, later ticks/i);
  });

  it('states the precondition of the bound wherever the bound is stated, and leaves an unanswered push to its retry', () => {
    const precondition = /every earlier edit minted past the bound has been answered, or re-minted after a rebase if unpushed, and re-minted if REJECTED version_future or dropped, after a rebase if past the fresh Status sample, for any other code/i;
    const inFlight = /an edit pushed but not yet answered is not re-minted in place: its retry carries the same client_id/i;
    const untilAnswered = /until it is answered, later ticks on that facet, and through the clock every later tick, may pass the bound/i;
    const text = prose(sync);
    expect(text).toMatch(precondition);
    expect(text).toMatch(inFlight);
    expect(text).toMatch(untilAnswered);
    const rebaseDoc = prose(hlcSource.slice(hlcSource.indexOf('Drop whatever the clock holds'), hlcSource.indexOf('rebase(): boolean')));
    expect(rebaseDoc).toMatch(precondition);
    expect(rebaseDoc).toMatch(inFlight);
    expect(rebaseDoc).toMatch(untilAnswered);
  });

  it('answers a replayed client_id with each event\'s recorded outcome and reason, and `current` re-read at the replay', () => {
    const clientId = prose(sync.slice(sync.indexOf('message PushRequest {'), sync.indexOf('string client_id = 1;')));
    const duplicate = prose(sync.slice(sync.indexOf('PUSH_OUTCOME_APPLIED = 1;'), sync.indexOf('PUSH_OUTCOME_DUPLICATE = 2;')));
    const result = prose(sync.slice(sync.indexOf('message PushResult {'), sync.indexOf('SyncEvent current = 4;')));
    for (const text of [clientId, duplicate, result]) {
      expect(text).toMatch(/a replay \(same client_id, same events\) returns each event's recorded outcome and reason/i);
      expect(text).toMatch(/an event first APPLIED is answered DUPLICATE, one first REJECTED is REJECTED again with the same reason, one first STALE is STALE again, one first REVIEW is REVIEW again and one first HELD is HELD again/i);
      expect(text).toMatch(/`current` on every replayed user-owned result is the facet as the server holds it at the replay/i);
    }
    for (const text of [sync, genSync]) expect(text).not.toMatch(/byte-identical/i);
    expect(duplicate).toMatch(/DUPLICATE answers only an event that was written/i);
    expect(clientId).toMatch(/the same client_id with different events is INVALID_ARGUMENT/i);
    const errors = prose(sync.slice(sync.indexOf('ERROR CONTRACT:'), sync.indexOf('service SyncService {')));
    expect(errors).toMatch(/a client_id already recorded with different events -> INVALID_ARGUMENT/i);
  });

  it('states the client_id grammar, that anything else is INVALID_ARGUMENT, and that it is checked before the transaction', () => {
    const clientId = prose(sync.slice(sync.indexOf('message PushRequest {'), sync.indexOf('string client_id = 1;')));
    expect(clientId).toMatch(/1 to 128 characters, each printable ASCII 0x21-0x7E \(no space, control or non-ASCII character\); anything else is INVALID_ARGUMENT, checked before the transaction opens/i);
    expect(errorEntry('a client_id that is not')).toMatch(/^a client_id that is not 1 to 128 characters, each printable ASCII 0x21-0x7E -> INVALID_ARGUMENT, checked before the transaction opens:/i);
  });

  it('rebases after any REJECTED edit past the fresh Status sample, not only version_future', () => {
    const any = /after any REJECTED edit, whatever the code, the client takes a fresh Status and, if the edit's version is past the fresh Status sample \(server_now_iso\), calls Hlc\.rebase\(\) before it mints again/i;
    expect(prose(sync)).toMatch(any);
    expect(sync).not.toMatch(/past the present,/);
    const rejected = prose(sync.slice(sync.indexOf('PUSH_OUTCOME_REVIEW = 4;'), sync.indexOf('PUSH_OUTCOME_REJECTED = 5;')));
    expect(rejected).toMatch(any);
    expect(rejected).toMatch(/a replay under the same client_id is REJECTED again with the same reason/i);
  });

  it('pins the server\'s check order: every REJECTED check before any STALE, REVIEW or APPLIED routing', () => {
    const order = /the server runs the REJECTED checks in the listed order \(version_malformed, version_future, facet_key_not_user_owned, device_mismatch, payload_invalid, basis_missing\), all before any STALE, REVIEW, HELD or APPLIED routing, so an event past server_now \+ 5 minutes is REJECTED version_future unless an earlier-listed check fails, whatever the field's policy and whatever the stored version/i;
    const rule5 = prose(sync.slice(sync.indexOf(' 5. THE VERSION GRAMMAR'), sync.indexOf(' 6. USER-OWNED FACET KEYS')));
    expect(rule5).toMatch(order);
    const rejected = prose(sync.slice(sync.indexOf('PUSH_OUTCOME_REVIEW = 4;'), sync.indexOf('PUSH_OUTCOME_REJECTED = 5;')));
    expect(rejected).toMatch(order);
  });

  it('bounds every version the server emits, since the Hlc folds tokens unclamped', () => {
    const emitted = /every version the server emits, in Delta or as `current`, is at most server_now \+ 5 minutes when emitted: a pushed one by the check order, and every server write, the import and server-owned facets included, at most server_now\. The Hlc folds tokens unclamped, so the bound depends on this\./i;
    const rule5 = prose(sync.slice(sync.indexOf(' 5. THE VERSION GRAMMAR'), sync.indexOf(' 6. USER-OWNED FACET KEYS')));
    expect(rule5).toMatch(emitted);
    const observeDoc = prose(hlcSource.slice(hlcSource.indexOf('Fold in a token seen from elsewhere'), hlcSource.indexOf('observe(version: string)')));
    expect(observeDoc).toMatch(emitted);
    expect(sync).not.toMatch(/bounds every token on the feed/);
    expect(hlcSource).not.toMatch(/bounds every token on the feed/);
    for (const text of [sync, hlcSource, importProto]) expect(text).not.toMatch(/min\(export_date, server_now\)/);
  });

  it('pins server_now to one clock that never steps back, and the bound to client monotonic time keeping server rate', () => {
    const rule5 = prose(sync.slice(sync.indexOf(' 5. THE VERSION GRAMMAR'), sync.indexOf(' 6. USER-OWNED FACET KEYS')));
    expect(rule5).toMatch(/server_now is one clock that never steps back: the one Status samples and the one version_future checks against\./i);
    expect(rule5).toMatch(/a tick never passes server-now plus the clamp \(assuming the client's monotonic time keeps server rate\)/i);
  });

  it('rests the collation rule on out-of-grammar tokens, which is where collations disagree', () => {
    const text = prose(sync);
    expect(text).not.toMatch(/ignores '#' at the first level/);
    expect(text).toMatch(/order the same under C, glibc and ICU/i);
    expect(text).toMatch(/rejects an out-of-grammar token before it is stored/i);
    expect(text).toMatch(/COLLATE "C"/);
  });

  it('states the future-skew bound as a number', () => {
    expect(prose(sync)).toMatch(/server_now \+ 5 minutes/);
  });

  it('lists every REJECTED reason code', () => {
    for (const code of ['version_malformed', 'version_future', 'facet_key_not_user_owned', 'device_mismatch', 'payload_invalid', 'basis_missing']) {
      expect(sync).toContain(code);
    }
    const rejected = prose(sync.slice(sync.indexOf('PUSH_OUTCOME_REVIEW = 4;'), sync.indexOf('PUSH_OUTCOME_REJECTED = 5;')));
    expect(rejected).toMatch(/facet_key_not_user_owned the key is not one of rule 6's user-owned forms \(a retired holding\/\* key included\)/);
    expect(sync).not.toMatch(/four forms|four user-owned/);
  });

  const rule6 = () => prose(sync.slice(sync.indexOf(' 6. USER-OWNED FACET KEYS'), sync.indexOf(' 7. TRANSACTIONS, AND WHAT IS DEFERRED')));

  it('documents the 0.3.0 user-owned key table and nothing of the holding grain but its retirement', () => {
    const text = rule6();
    for (const key of [
      'occ/{occ}/head', 'occ/{occ}/status', 'occ/{occ}/collection', 'occ/{occ}/disposal', 'occ/{occ}/tag/{tag}',
      'uf/{head_id}/score', 'uf/{head_id}/note', 'uf/{head_id}/wishability', 'uf/{head_id}/tag/{tag}',
      'uf/{head_id}/ktag/{kind}/{tag}', 'coll/{kind}/{cid|default}/name', 'tag/{tag}/name',
      'res/{site}/{head_id}', 'pref/{site}/import',
    ]) {
      expect(text).toContain(key);
    }
    expect(text).toMatch(/RETIRED: holding\/\{head_id\}\/status and holding\/\{head_id\}\/count \(0\.2\.x\) are no longer user-owned; a Push of either is REJECTED facet_key_not_user_owned/);
    expect(text).toMatch(/`default` is legal only as a collection id/);
    expect(text).toMatch(/edited_at/);
    expect(text).not.toMatch(/holding grain;|one status register per \(user, product\)/i);
  });

  it('names the server-owned keys a client reads and never pushes, the draft\'s import bases and conflicts gone', () => {
    const text = rule6();
    for (const key of ['occ/{occ}/origin', 'imp/{site}/figure/{head_id}', 'imp/{site}/held/{head_id}', 'imp/{site}/change/{head_id}', 'imp/{site}/align/{head_id}', 'imp/{site}/import'])
      expect(text).toContain(key);
    expect(text).toMatch(/SERVER-OWNED KEYS a client reads but never pushes/);
    expect(text).toContain("res/{site}/{head_id} answers one of the import's items on the figure {head_id}, naming the item and its rev; pref/{site}/import holds the import's preferences (import.proto THE SERVER DECIDES).");
    expect(text).toContain('res/{site}/{head_id} {"item": "figure"|"held"|"change"| "align", "rev", "choice": "keep"| "take"|"per_copy"|"undo"|"dismiss", "copies"?, "fields"?}');
    for (const doc of [sync, importProto, readme]) expect(doc).not.toMatch(/imp\/\{site\}\/(base|conflict)|imp\/mfc\/(base|conflict)/);
  });

  it('counts copies, keeps a removed copy\'s head, and never counts former as held', () => {
    const text = rule6();
    expect(text).toMatch(/one record per copy and no quantity field/i);
    expect(text).toMatch(/a move can never create or lose a copy/i);
    expect(text).toMatch(/An occurrence is live while its status facet is live and its head facet is present; one with a live status and no head \(a partial batch\) is hidden, flagged and never counted/);
    expect(text).toMatch(/never tombstoned by an ordinary removal/);
    expect(text).toMatch(/`former` is a live status \(no longer owned\) and is never counted as held/);
    expect(text).toMatch(/A disposal describes a former copy; it is kept, and hidden, while the status is anything else/);
  });

  it('states the display rule, the kind-change rule and collection deletion', () => {
    const text = rule6();
    expect(text).toMatch(/A copy is shown in its filed collection if that collection exists and its kind equals the copy's status; otherwise in \{status\}\/default/);
    expect(text).toMatch(/every live copy shows in exactly one collection/i);
    expect(text).toMatch(/A device write that changes a copy's kind also writes or tombstones its filing in the same batch, and an import write that sets a status of another kind than the filing writes it \{status\}\/default \(import\.proto FILING\)/);
    expect(text).not.toMatch(/the import never writes filing/);
    expect(text).toMatch(/Deleting a collection tombstones its name only: its copies show in the default, and undo restores them/);
  });

  it('states the three tag scopes, read-time figure-by-kind membership and effective tags', () => {
    const text = rule6();
    expect(text).toMatch(/Membership is one facet per \(target, tag\): upsert = member, tombstone = not/);
    expect(text).toMatch(/evaluated at read time, so a copy that arrives later picks it up and one that leaves drops it with no write/);
    expect(text).toMatch(/The effective tags of a copy are its own, its figure's, and its figure's tags for its status/);
  });

  it('states library presence, the reader rule, deterministic picks and privacy', () => {
    const text = rule6();
    expect(text).toMatch(/A figure is in the library while any live user facet references it: a live occurrence's head or any live uf\/\{head_id\} facet/);
    expect(text).toMatch(/A reader stores an unknown key form, kind, status or reason, hides it, never counts it and never pushes it, and re-parses its stored rows on every local-store upgrade/);
    expect(text).toMatch(/picks by occurrence id alone: the lowest to receive or keep, the highest to remove/);
    expect(text).toMatch(/Neither the coordinator nor a client logs a payload or a name facet/);
    expect(text).toMatch(/An import copy's occ id is a keyed MAC \(import\.proto OCCURRENCE IDS\), so a key and a user id do not reveal an MFC id/);
  });

  it('lets a client decide nothing about an import: a basis on every edit, the overlay, push before pull, HELD, items and answers', () => {
    const text = rule6();
    expect(text).toMatch(/THE IMPORT, ON A CLIENT \(import\.proto THE SERVER DECIDES\)\. A client decides nothing about an import and never compares anything with MFC: it merges every event by LWW, as above\./);
    expect(text).toMatch(/\* Every edit is minted with its basis \(SyncEvent\.basis\): the commit_cursor of the last transaction the client had applied \(rule 7\), or "" when it has applied none\. The basis never changes afterwards, whatever is pulled, replayed or re-minted\./);
    expect(text).toMatch(/\* What the user sees is the replica with the unanswered outbox laid over it in minting order\. A newer remote event on the same key does not drop an outbox entry: the entry is still pushed, and the server decides\./);
    expect(text).toMatch(/\* The client pushes before it pulls, every outbox entry, oldest first, and adopts `current` on every outcome \(THE CLIENT RULE\), HELD included; a held edit is shown in its figure's held-edit card\./);
    expect(text).toContain("* After its own ImportMfcExport returns, it pulls until it has applied the import's transaction (its replica's marker imp/{site}/import holds an import at or above the response's import_number) before it presents the review set or mints any edit or answer, so what the user does about the review set is knowing (import.proto THE REVIEW SET).");
    expect(text).toMatch(/\* It shows every live figure item, held-edit card, change entry and align-MFC entry \(import\.proto THE REVIEW SET\), never blocks an edit while one is pending, and answers one by writing res\/\{site\}\/\{head_id\} through the outbox, offline or not\. An answer answered STALE means the item changed or another device answered first: the client shows what is there now\./);
    expect(text).toMatch(/\* A replay from an empty cursor re-applies the feed by LWW onto an empty replica, the outbox and its bases untouched, and presents nothing again: the items are server state\./);
  });

  it('keeps THE CLIENT RULE free of exceptions, and answers an edit a replay overrides STALE and a held one HELD', () => {
    const clientRule = prose(sync.slice(sync.indexOf('// PushResult — one per pushed event.'), sync.indexOf('message PushResult {')));
    expect(clientRule).not.toMatch(/exception/);
    const stale = prose(sync.slice(sync.indexOf('PUSH_OUTCOME_DUPLICATE = 2;'), sync.indexOf('PUSH_OUTCOME_STALE = 3;')));
    expect(stale).toMatch(/An edit is STALE too when it landed but the replay of an import placed after it leaves the facet another value \(import\.proto LATE EDITS AND REPLAY\)\./);
    const held = prose(sync.slice(sync.indexOf('PUSH_OUTCOME_REJECTED = 5;'), sync.indexOf('PUSH_OUTCOME_HELD = 6;')));
    expect(held).toMatch(/Kept on the server but not applied: an edit the server holds for the user \(import\.proto HELD\): a late edit that would change an import's result another device acted on, or a decision made on its figure without it; or an edit that acted on a result a replay has since revised\. `current` is the facet as the server holds it, adopted like any outcome; the figure's held-edit card imp\/\{site\}\/held\/\{head_id\} shows the held edits for the user to keep or drop\./);
    const current = prose(sync.slice(sync.indexOf('message PushResult {'), sync.indexOf('SyncEvent current = 4;')));
    expect(current).toMatch(/Always set on APPLIED, DUPLICATE, STALE, REVIEW and HELD\./);
  });

  it('carries the basis on Push and the commit cursor on Delta', () => {
    const fields = prose(sync.slice(sync.indexOf('string payload = 4;'), sync.indexOf('string commit_cursor = 6;')));
    expect(fields).toMatch(/Push only, and required there: the commit_cursor of the last server transaction the client had applied when it minted this edit \(rule 7\), or "" when it had applied none\. It is set when the edit is minted and never changed afterwards; the server places a late edit by it \(import\.proto THE SERVER DECIDES\)\. A pushed event with no basis is REJECTED basis_missing\. Unset on Delta\./);
    expect(fields).toMatch(/Delta only: the cursor just after this event when it is the last event of a server transaction \(rule 7\); empty on every other event and on Push\./);
    const commit = prose(sync.slice(sync.indexOf('optional string basis = 5;'), sync.indexOf('string commit_cursor = 6;')));
    expect(commit).toContain('A client applies a transaction\'s events only once it has the one carrying commit_cursor, and resumes from the commit_cursor of the last transaction it applied: it is a legal DeltaRequest.cursor.');
    const cursor = prose(sync.slice(sync.indexOf('message DeltaRequest {'), sync.indexOf('string cursor = 1;')));
    expect(cursor).toContain('Opaque resume token: a previous DeltaResponse\'s next_cursor, or a SyncEvent\'s commit_cursor (rule 7).');
    expect(sync).toMatch(/optional string basis = 5;/);
  });

  it('restates the ER-merge rules for occurrences: counts sum, no status tiebreak, tags union', () => {
    const text = rule6();
    expect(text).toMatch(/written against the ids of their time and never re-keyed/i);
    expect(text).toMatch(/A card groups occurrences whose head is any of its requested_as, and their counts sum; there is no status tiebreak/);
    expect(text).toMatch(/For each uf field the live facet with the higher version among requested_as is displayed, the lower head_id \(bytewise\) between equal versions \(one import's writes under heads merged later\), and new writes go to its head_id \(a card with none uses card\.head_id\); a delete tombstones that field on every requested_as head holding it live, each minted on its own facet's version/);
    expect(text).toMatch(/Tag sets union across requested_as, and an untag tombstones the membership on every head that holds it/);
    expect(text).not.toMatch(/the status with the higher version is displayed/i);
  });

  it('applies the merged-card rules to requested_as unioned across every GetProducts call', () => {
    expect(prose(sync)).toMatch(/groups cards by head_id across every call and page and unions their requested_as; the display, write-target and delete rules apply to that union/i);
  });

  it('closes every payload schema forever: a new attribute is a new key, never a property', () => {
    const text = prose(sync);
    expect(text).toMatch(/The schemas check writes only/);
    expect(text).toMatch(/A published payload schema never gains a property; a new attribute is a new facet key/);
    expect(text).not.toMatch(/a property added later cannot break an installed phone/i);
    expect(text).toMatch(/10,000 code points/);
  });

  it('carries the 0.3.0 SEMANTIC CHANGE note', () => {
    expect(rule6()).toMatch(/SEMANTIC CHANGE, SAFE ONLY BECAUSE NO DEVICE HAS INSTALLED AND NO IMPORT HAS RUN\. 0\.3\.0 replaces 0\.2\.x's per-figure holding grain \(one status per user and product\) with per-copy occurrences\. buf cannot see a key change: the wire is unchanged, and this comment, golden\/key-vectors\.json and the vocabulary tests are the guard/);
  });

  it('caps a pushed payload at MAX_PAYLOAD_BYTES of UTF-8 and names the reject', () => {
    const text = prose(sync);
    expect(text).toMatch(/a pushed payload over 65,536 bytes \(MAX_PAYLOAD_BYTES, counted as UTF-8\) is REJECTED payload_invalid: payload over 65536 bytes/i);
    expect(text).toMatch(/a schema-valid payload as JSON\.stringify writes it is at most 60,133 bytes/i);
    const payloadDoc = prose(sync.slice(sync.indexOf('message SyncEvent'), sync.indexOf('string payload = 4;')));
    expect(payloadDoc).toMatch(/at most MAX_PAYLOAD_BYTES \(65,536\) UTF-8 bytes on Push/i);
    const rejected = prose(sync.slice(sync.indexOf('PUSH_OUTCOME_REVIEW = 4;'), sync.indexOf('PUSH_OUTCOME_REJECTED = 5;')));
    expect(rejected).toMatch(/payload_invalid .*is over MAX_PAYLOAD_BYTES/i);
  });

  it('answers an oversized request RESOURCE_EXHAUSTED, and a full queue or a lock timeout UNAVAILABLE', () => {
    const oversized = errorEntry('a request message over 16 MiB');
    expect(oversized).toMatch(/^a request message over 16 MiB \(16,777,216 bytes\) -> RESOURCE_EXHAUSTED\. /);
    expect(oversized).toMatch(/The limit applies to the PushRequest as the server reads it: its bytes in the encoding sent, binary or JSON, after decompression\. /);
    expect(oversized).toMatch(/Nothing is written and nothing is recorded under the client_id; the client splits the batch and pushes each part under a new client_id\. /);
    expect(oversized).toMatch(/A conforming client keeps each batch's binary-encoded size at or under 8 MiB \(8,388,608 bytes\); /);
    const queue = errorEntry("the user's push queue is full");
    expect(queue).toMatch(/^the user's push queue is full -> UNAVAILABLE: /);
    expect(queue).toMatch(/Nothing is written and nothing is recorded under the client_id; like a lock timeout, the client backs off and retries later with the same client_id and the same events\.$/);
    const lock = errorEntry('a lock timeout');
    expect(lock).toMatch(/^a lock timeout -> UNAVAILABLE\. The transaction rolled back, so nothing is written and nothing is recorded under the client_id; the client retries with the same client_id and the same events/);
    // One code, one recovery: RESOURCE_EXHAUSTED always means split, UNAVAILABLE always means retry as is.
    expect(errorEntries().filter((e) => e.includes('RESOURCE_EXHAUSTED'))).toEqual([oversized]);
    const unavailable = errorEntries().filter((e) => e.includes('UNAVAILABLE'));
    expect(unavailable).toEqual([queue, lock]);
    for (const e of unavailable) expect(e).not.toMatch(/new client_id/);
  });

  it('keeps the deferred Resync and Ack out of the wire and says so', () => {
    expect(prose(sync)).toMatch(/Resync|prune/);
    expect(sync).not.toMatch(/rpc (Resync|Ack)\(/);
  });

  it('writes each server transaction consecutively and lets a client apply only whole transactions (F2)', () => {
    const rule7 = prose(sync.slice(sync.indexOf(' 7. TRANSACTIONS, AND WHAT IS DEFERRED'), sync.indexOf('syntax = "proto3";')));
    expect(rule7).toMatch(/Every server transaction \(one push, one import, the writes of one replay, one answer\) writes its events consecutively in the feed, and its last event carries commit_cursor, the cursor just after it\. A Delta page may end inside a transaction\./);
    expect(rule7).toMatch(/A client applies a transaction only once it has all of its events, and keeps the rest of the page staged until then, so what it shows, and the basis it mints an edit on, are always at a transaction boundary: it never shows half of an import and has the user react to it\./);
    expect(rule7).toMatch(/A prune, when one comes, keeps nothing for the import's sake: the server keeps its frames itself \(import\.proto HELD\)\./);
    expect(rule7).toContain('A commit_cursor is a legal DeltaRequest.cursor: a client resumes, after a restart included, from the commit_cursor of the last transaction it applied, and fetches what it had staged again; it parks a next_cursor past staged events only if it persists those events with it.');
  });
});

describe('sync.proto: the figure label and references (0.6.0)', () => {
  const text = prose(sync);

  it('lists both keys in the user-owned table with their payloads', () => {
    expect(text).toContain('uf/{head_id}/label {"name": "1..200 code points", "maker"?, "series"?, "scale"?, "edition"?}');
    expect(text).toContain('uf/{head_id}/refs {"links": [{"url", "label"?}], 1 to 10 links}');
  });

  it('lets the writer mint a head the catalogue does not know, and says what that costs and allows', () => {
    expect(text).toMatch(/LABELS\. A figure the catalogue has no product for is held under a head the writer mints/);
    expect(text).toMatch(/any lowercase dashed uuid that is not a product id/);
    expect(text).toMatch(/a head GetProducts lists in `unresolved` is not an error/);
    expect(text).toMatch(/every other uf facet, tag, copy and photo choice of the figure works on it unchanged/);
  });

  it('shows the label only while the head has no card, and keeps it when a card arrives', () => {
    expect(text).toMatch(/shown only while the head has no card; a card always wins and the label is kept, hidden/);
  });

  it('keeps references as written, never fetched, and http or https only', () => {
    expect(text).toMatch(/REFERENCES\. uf\/\{head_id\}\/refs keeps the pages a user holds for a figure/);
    expect(text).toMatch(/never fetched by the service or by a client on its own/);
    expect(text).toMatch(/only an http or https URL in RFC 3986 characters/);
  });
});

describe('README: the figure label and references (0.6.0)', () => {
  it('names both facets, says the schemas are closed and what a label is for', () => {
    expect(readme).toMatch(/## Figure labels and references/);
    expect(readme).toMatch(/`uf\/\{head_id\}\/label` and `uf\/\{head_id\}\/refs` \(0\.6\.0, additive/);
    expect(readme).toMatch(/closed: a\s+property added later is a new facet/);
  });
});

describe('sync.proto: origin_trace (0.7.0)', () => {
  const field = () => prose(sync.slice(sync.indexOf('string commit_cursor = 6;'), sync.indexOf('optional string origin_trace = 7;')));

  it('declares origin_trace as field 7 with presence, Push only, unset on Delta and in PushResult.current (rule 1)', () => {
    expect(sync).toMatch(/optional string origin_trace = 7;/);
    expect(field()).toMatch(/Push only: a random id for the user action that minted this edit, so a Push made long after the edit can be traced back to it \(0\.7\.0\)\. The edits one action mints carry the same value\. Unset on Delta and in PushResult\.current\./);
  });

  it('is a W3C trace-id from a CSPRNG, never derived from anything about the user (rule 2)', () => {
    expect(field()).toMatch(/FORM\. A W3C trace-id: 32 lowercase hex characters, not all zero, drawn from a CSPRNG, and never derived from the device, the user, a key, the client_id, the version or a clock\./);
  });

  it('names the one check of the form, isTraceId(), in the proto and the README', () => {
    expect(field()).toMatch(/or a clock\. isTraceId\(\) checks the form\./);
    expect(readme).toMatch(/`isTraceId\(\)` checks the form/);
    expect(readme.replace(/\s+/g, ' ')).toMatch(/and the origin trace id \(`isTraceId`\)/);
  });

  it('is set when the edit is minted and carried through every re-mint, as basis is (rule 3)', () => {
    expect(field()).toMatch(/It is set when the edit is minted and never changed afterwards: a re-mint, after REJECTED version_future or after a rebase \(rule 5\), carries it forward, as it does basis\./);
  });

  it('is diagnostic only: never a REJECTED reason or an RPC error, the check order unchanged, a malformed value never echoed (rule 4)', () => {
    expect(field()).toMatch(/DIAGNOSTIC ONLY\. A missing or malformed value \(anything but that form, whatever its length\) is ignored: it is never a REJECTED reason and never an RPC error, so the REJECTED checks and their order \(PushOutcome\) are unchanged\./);
    expect(field()).toMatch(/The server may log a well-formed value with the Push; of a malformed one it logs only that it was malformed, never the value\./);
    expect(field()).toMatch(/The value is client-chosen and unchecked: a client can copy another's, so a log join on it is a lead, never proof\./);
    // The REJECTED list and the pinned order name no origin_trace code.
    const rejected = prose(sync.slice(sync.indexOf('PUSH_OUTCOME_REVIEW = 4;'), sync.indexOf('PUSH_OUTCOME_REJECTED = 5;')));
    expect(rejected).not.toMatch(/origin_trace|trace/);
  });

  it('is cleared before a batch is recorded or compared, in every wire format, so a retry with another or no value is a replay (rule 5)', () => {
    expect(field()).toMatch(/NOT PART OF REPLAY IDENTITY\. The server clears it on every event before it records a batch under its client_id and before it compares a retry with the recorded batch, whatever the wire format\. The same client_id with the same events and a different or absent origin_trace is a replay \(PushRequest\.client_id\), not INVALID_ARGUMENT, so a retry that adds, changes or drops it after an app update or rollback is still a replay, and a server upgrade or rollback cannot strand a batch\./);
    const clientId = prose(sync.slice(sync.indexOf('message PushRequest {'), sync.indexOf('string client_id = 1;')));
    expect(clientId).toMatch(/the same client_id with different events is INVALID_ARGUMENT\. Events are compared with origin_trace cleared \(SyncEvent\.origin_trace\): the same client_id with the same events and a different or absent origin_trace is a replay\./i);
    expect(errorEntry('a client_id already recorded')).toMatch(/^a client_id already recorded with different events -> INVALID_ARGUMENT: a replay must be the same batch, or its recorded outcomes would answer events it never carried\. origin_trace is cleared before the comparison, so it never makes two batches different \(SyncEvent\.origin_trace\)\.$/);
  });

  it('says a server built before 0.7.0 agrees only over JSON, so a client that sets it pushes JSON (red-team finding 10)', () => {
    expect(field()).toMatch(/A server built before 0\.7\.0 does not know this field\. Over JSON it drops it on decode when it ignores unknown JSON fields, as connect-es does by default, and so compares as a 0\.7\.0 server does; over binary it keeps the field as an unknown one, re-encodes it and compares it\. So the rule assumes the JSON wire format: a client that sets origin_trace pushes JSON\./);
  });

  it('is never stored and never echoed (rule 6)', () => {
    expect(field()).toMatch(/NEVER STORED, NEVER ECHOED\. The server keeps it nowhere: not with the facet, not in a held edit \(import\.proto HELD\), not in the record of a client_id; and no response carries it\./);
  });

  it('names every field the wire event carries where the header states the shape', () => {
    const header = prose(sync.slice(0, sync.indexOf('SEVEN RULES THIS SHAPE ENCODES')));
    expect(header).not.toMatch(/and nothing else/);
    expect(header).toMatch(/THE WIRE EVENT is \{facet_key, version, op, payload\}\. Three more fields travel with it, and none is part of the client's merge: basis and origin_trace on Push \(the state the edit was made on, and the action that made it\) and commit_cursor on Delta \(rule 7\)\./);
  });
});

describe('README: the origin trace (0.7.0)', () => {
  it('says what the field is for, that it is diagnostic only and outside replay identity, and why a client pushes JSON', () => {
    const text = readme.replace(/\s+/g, ' ');
    expect(text).toMatch(/## Origin trace/);
    expect(text).toMatch(/`SyncEvent\.origin_trace` \(0\.7\.0, additive: field 7, nothing moved and no payload schema changed\)/);
    expect(text).toMatch(/diagnostic only/);
    expect(text).toMatch(/not part of replay identity/);
    expect(text).toMatch(/a client that sets it pushes JSON/);
  });
});

describe('hlc.ts', () => {
  it('points its 1-3 line header at sync.proto rule 5 for the bound; the clamp doc says the clamp is the server skew', () => {
    const headerLines = hlcSource.slice(0, hlcSource.indexOf('import {')).trimEnd().split('\n');
    expect(headerLines.length).toBeLessThanOrEqual(3);
    expect(prose(headerLines.join('\n'))).toMatch(/the bound and its assumptions: sync\.proto rule 5/i);
    const clampDoc = prose(hlcSource.slice(hlcSource.indexOf('clampMs?: number;') - 400, hlcSource.indexOf('clampMs?: number;')));
    expect(clampDoc).toMatch(/must equal MAX_FUTURE_SKEW_MS/i);
    expect(clampDoc).toMatch(/a larger one lets a fresh tick be REJECTED/i);
    expect(clampDoc).not.toMatch(/may not be below/i);
  });

  it('calls the floor a lower bound on server time only assuming monotonic time keeps server rate', () => {
    const text = prose(hlcSource);
    const lowerBounds = text.match(/lower bound[^.]*\./gi) ?? [];
    expect(lowerBounds.length).toBe(2);
    for (const sentence of lowerBounds) expect(sentence).toMatch(/assuming monotonic time keeps server rate/i);
  });
});

describe('catalog.proto', () => {
  it('states that ProductCard carries no inventory_level and why', () => {
    const text = prose(catalog);
    expect(text).toMatch(/carries no inventory_level/i);
    expect(text).toMatch(/entitlement/i);
  });

  it('states how GetProducts paging works', () => {
    const text = prose(catalog);
    expect(text).toMatch(/follow next_page_token until it is empty/i);
    expect(text).toMatch(/first page only/i);
    expect(text).toMatch(/at most 200 refs/i);
  });

  it('states how ER redirects are exposed', () => {
    const text = prose(catalog);
    expect(text).toMatch(/survivor/i);
    expect(text).toMatch(/requested_as/);
    expect(text).toMatch(/never re-keyed/i);
    expect(text).toMatch(/whose copies it counts/i);
    expect(text).toMatch(/what a delete clears/i);
    expect(text).not.toMatch(/which status is shown|holding facets/i);
    expect(text).toMatch(/groups cards by head_id across every call and page and unions their requested_as; the display, write-target and delete rules of sync\.proto rule 6 apply to that union/i);
  });

  it('states the unit, rounding and presence of the physical dimensions', () => {
    const card = prose(catalog.slice(catalog.indexOf('message ProductCard {'), catalog.indexOf('// GetProducts')));
    expect(card).toMatch(/in whole millimetres, rounded half up from the spine's value\. Unset means unknown, never 0/);
    expect(card).toMatch(/the figure with its base, never the box/);
    expect(card).toMatch(/MFC's L is depth/);
  });

  it('describes the mask as a separate, non-destructive overlay and the grounding fields by how they are measured', () => {
    const image = prose(catalog.slice(catalog.indexOf('// One derivative the client may show.'), catalog.indexOf('// SearchProducts')));
    expect(image).toMatch(/non-destructive, display-time overlay; the derivative is never cut out/);
    expect(image).toMatch(/Unset when there is none or when a display restriction withholds it from this caller/);
    expect(image).toMatch(/0 is a measurement/);
    expect(image).toMatch(/opaque means alpha above 10 of 255/);
    expect(image).toMatch(/the lowest 8 % of the image's height/);
    expect(image).toMatch(/ThumbHash/);
    expect(image).toMatch(/"#rrggbb", lowercase/);
    expect(image).toMatch(/Same pixel dimensions as its derivative/);
  });

  it('never lets a withheld mask reach a caller through the fields derived from it', () => {
    const image = prose(catalog.slice(catalog.indexOf('// One derivative the client may show.'), catalog.indexOf('// SearchProducts')));
    expect(image).toMatch(/The grounding fields, thumbhash and dominant_color describe the image as THIS caller is shown it: when a display restriction withholds the mask from the caller they are computed without it \(the grounding fields on the derivative's own alpha, else unset\), so a withheld mask never reaches the caller through a field derived from it\./);
    expect(image).toMatch(/A ThumbHash \(github\.com\/evanw\/thumbhash\) of the image as this caller is shown it, the mask applied only when the caller is sent one/);
    expect(image).toMatch(/The dominant color of the image as this caller is shown it, as "#rrggbb", lowercase\./);
    expect(image).not.toMatch(/the mask applied when there is one/);
  });

  it('states the display restriction rule: shown by default, restrictions only withhold, per image, product or source (Ross, 2026-09-26)', () => {
    const rule = prose(catalog.slice(catalog.indexOf('// DISPLAY RESTRICTIONS'), catalog.indexOf('syntax = "proto3";')));
    expect(rule).toContain("DISPLAY RESTRICTIONS (Ross, 2026-09-26). By default every image and its mask are shown to every viewer: to a user in their own views and to anyone opening a link the user shared.");
    expect(rule).toContain("A display restriction overrides that default for one image (every derivative of it), one product (a restriction on any id that resolves to a head covers that head's images) or one source (every image captured from that store; an image captured from several is covered by each).");
    expect(rule).toContain('A subject matches an id without regard to ASCII case: A-Z matches a-z and no other character is case-folded.');
    expect(rule).toContain('Restrictions are data, never code, and they only withhold: none grants anything, so every restriction that applies withholds what its scope names from the contexts its scope covers, whatever its level, and what a viewer is denied is the union of them.');
    expect(rule).not.toMatch(/most restrictive wins/);
  });

  it('records the orchestrator ruling 2026-10-09: no_share covers anonymous viewers, and an unrecognised scope or level fails closed', () => {
    const rule = prose(catalog.slice(catalog.indexOf('// DISPLAY RESTRICTIONS'), catalog.indexOf('syntax = "proto3";')));
    expect(rule).toContain('no_share covers anonymous viewers too: a restriction against sharing cannot be bypassed by not signing in, and anonymous is the weakest context (orchestrator ruling 2026-10-09).');
    expect(rule).toContain('Only these four scopes and the levels image, product and source are valid, and a writer rejects any other, as it rejects a subject that is empty or begins or ends with white space; a restriction read with any other scope or level (a typo such as "no-share" or "Image", or a name such as "constructor") fails closed: an unrecognised scope withholds the image from every viewer context, and an unrecognised level applies when its subject matches the image\'s id, any id that resolves to its head or any of its sources.');
  });

  it('tabulates each scope with what it withholds and from which viewer context, as the display vectors do', () => {
    const table = catalog.slice(catalog.indexOf('//   scope'), catalog.indexOf('// The viewer context is'));
    const rows = [...table.matchAll(/^\/\/ {3}(\w+) +the (image|mask) +([a-z_, ]+?)\s*$/gm)].map((m) => [m[1], { withholds: m[2], from: m[3]!.split(', ') }]);
    expect(Object.fromEntries(rows)).toEqual(displayScopes());
    expect(rows.map((r) => r[0])).toEqual(['no_display', 'owner_views_only', 'no_share', 'no_mask']);
  });

  it('names the viewer contexts and the one place restrictions are evaluated, with the caller\'s context', () => {
    const rule = prose(catalog.slice(catalog.indexOf('// DISPLAY RESTRICTIONS'), catalog.indexOf('syntax = "proto3";')));
    expect(rule).toContain('The viewer context is `owner` (the signed-in user in their own views: every CatalogService call), `share_link` (anyone opening a link the owner shared, signed in or not) or `anonymous` (no account and no link).');
    expect(rule).toContain("Restrictions are evaluated in ONE place, where an image list is built for a viewer: the GetProductImages list, a ProductCard's derivative_ids and any share projection the contract adds, each with the viewer context of its call.");
    expect(rule).toContain('A withheld image is absent, its mask with it; a withheld mask is unset and the fields derived from it are computed without it (ProductImage).');
    expect(rule).toContain('When the primary is withheld, the first image of the product shown to this caller, on whatever page it falls, is sent as the primary: `primary` is set and its role stays the one the spine gave it, since no role names the primary, so the list reads as if the withheld image never existed (orchestrator ruling 2026-10-09). A list the spine sends with no primary is sent with none.');
    expect(rule).not.toMatch(/is not replaced/);
    expect(prose(catalog)).not.toMatch(/role "primary"|"primary" or "gallery"/);
  });

  it('logs a denial only when something was withheld, never names one to the caller, and tells a client to drop what a fresh list no longer carries', () => {
    const rule = prose(catalog.slice(catalog.indexOf('// DISPLAY RESTRICTIONS'), catalog.indexOf('syntax = "proto3";')));
    expect(rule).toContain('A denial is logged by the coordinator only when an evaluation withholds something the image has: the image, the viewer context and the restrictions that withheld it, each with its rule. Those are the ones that withhold the image when the image is withheld, else the ones that withhold its mask. An evaluation that withholds nothing, because no restriction applies, none covers the context or the image has no mask to withhold, is logged at debug level only (orchestrator ruling 2026-10-09).');
    expect(rule).not.toMatch(/Every denial is logged|even when another one/);
    expect(rule).toContain('The caller is never told (orchestrator ruling 2026-10-09): unlike an entitlement withholding (CompareResponse.coverage.redacted), a display restriction is not named, and a list, its primary and its pages read as if a withheld image never existed.');
    expect(rule).not.toMatch(/absence reads the same either way/);
    expect(rule).toContain("A client replaces a product's cached images with each fresh list and drops an image or mask the list no longer carries, since a restriction may have been added since.");
    expect(rule).toContain('golden/display-vectors.json has the cases.');
  });

  it('applies the display restrictions where each image list is built and in the error contract', () => {
    const card = prose(catalog.slice(catalog.indexOf('message ProductCard {'), catalog.indexOf('// GetProducts')));
    expect(card).toContain('Only the derivatives shown to this caller, the first of them in place of a withheld primary (DISPLAY RESTRICTIONS).');
    const images = prose(catalog.slice(catalog.indexOf('// GetProductImages'), catalog.indexOf('message GetProductImagesRequest')));
    expect(images).toContain('A product with no displayable derivative is simply absent, as is one whose every image a display restriction withholds from this caller (DISPLAY RESTRICTIONS).');
    expect(images).toContain('Withheld rows are dropped before the page is cut, so no page is shorter for them.');
    const list = prose(catalog.slice(catalog.indexOf('message ProductImages {'), catalog.indexOf('// One derivative the client may show.')));
    expect(list).toContain('Render order: the primary first, then the gallery by position. When the primary is withheld from this caller, the first image shown is sent as the primary (DISPLAY RESTRICTIONS).');
    const image = prose(catalog.slice(catalog.indexOf('// One derivative the client may show.'), catalog.indexOf('// SearchProducts')));
    expect(image).toContain('The spine\'s role for the image: "gallery", "other", "thumbnail", "user" or "unknown". No role names the primary; only `primary` does, and the image sent as the primary in place of a withheld one keeps its own role (DISPLAY RESTRICTIONS).');
    expect(image).toContain('Unset when there is none or when a display restriction withholds it from this caller (DISPLAY RESTRICTIONS).');
    const errors = prose(catalog.slice(catalog.indexOf('ERROR CONTRACT:'), catalog.indexOf('service CatalogService {')));
    expect(errors).toContain('* a display restriction withholds an image or a mask from the caller -> OK, the image or mask absent and the restriction not named (DISPLAY RESTRICTIONS).');
  });

  it('marks SearchProducts UNIMPLEMENTED until served', () => {
    expect(prose(catalog)).toMatch(/UNIMPLEMENTED/);
  });
});

describe('catalog.proto: image tiers (0.8.0)', () => {
  const tierDoc = () => prose(catalog.slice(catalog.indexOf('// ImageTier — ')));

  it('says a tier is never upscaled and keeps its parent\'s aspect, so the grounding holds on every tier', () => {
    const doc = tierDoc();
    expect(doc).toContain("NEVER UPSCALED: a tier is never past its parent's own long edge.");
    expect(doc).toContain("Never cropped, padded or rotated, so a tier has its parent's aspect to within rounding, and every fraction measured on the full image (the grounding fields) holds on every tier.");
  });

  it('promises the size rules as ingest enforces them: rounded, 1 px, and only when the parent\'s size is known', () => {
    const doc = tierDoc();
    expect(doc).toContain("When the parent's size is known (ProductImage width and height both above 0), each side of a tier is within 1 px of the parent's side scaled to long_edge_px and ROUNDED, round(W * long_edge_px / L) for the width, L being the parent's long edge, and no tier is past L.");
    expect(doc).toContain('When the size is 0 (unknown), ingest skips both checks, so neither is promised.');
    expect(doc).not.toMatch(/have the same pixel size/);
    expect(doc).toContain('Their pixel sizes may differ (180x256 and 182x256 can both pass), so a client does not assume the same size.');
  });

  it('states the ladder as fc-ingest-contract 0.13.0 does, with the 4,096 cap', () => {
    const doc = tierDoc();
    expect(doc).toContain("The rungs are those of 256, 512, 1,024 and 2,048 px below the parent's own long edge, plus one at the parent's own size when that is at most 2,048 px, so a parent has at most four tiers today and never two of one size.");
    expect(doc).toContain('a tier\'s long edge is at most 4,096 px');
    expect(doc).toMatch(/never assumes a rung is present/);
  });

  it('pairs a mask tier with the derivative tier of the same long edge, sized from the derivative', () => {
    const doc = tierDoc();
    expect(doc).toContain("A MASK'S TIERS ARE MASKS: images whose alpha channel is the mask, as the full mask's is, scaled from the full mask and never re-predicted.");
    expect(doc).toContain('PAIR BY long_edge_px: a mask tier and the derivative tier with the same long_edge_px pair, and a client composites a derivative tier only with the mask tier of the same long_edge_px.');
    expect(doc).toContain('GEOMETRY NEVER COMES FROM A TIER:');
  });

  it('withholds a tier with its parent: an image\'s tiers with the image, a mask\'s tiers inside the mask', () => {
    const doc = tierDoc();
    expect(doc).toContain("TIERS HAVE NO STATUS OF THEIR OWN. They follow their parent: an image's tiers are sent only with the image, and a mask's tiers travel only inside its ImageMask, never beside the derivative's.");
    expect(doc).toContain("So whatever withholds an image withholds its tiers, and whatever withholds a mask withholds the mask's tiers too (DISPLAY RESTRICTIONS; golden/display-vectors.json `tiers` has the cases).");
    const rule = prose(catalog.slice(catalog.indexOf('// DISPLAY RESTRICTIONS'), catalog.indexOf('syntax = "proto3";')));
    expect(rule).toContain('The tiers of each are withheld with it (ImageTier).');
  });

  it('says where a tier is fetched, that it is WebP, and what an image without tiers means', () => {
    const doc = tierDoc();
    expect(doc).toContain('`url` is the public media base, a slash and the derivative_id; a tier is served at that same base, a slash and the lowercase hex of its sha256, content-addressed and immutable like `url`.');
    expect(doc).toContain('Tiers are sent only when the url of their image (or mask) is.');
    expect(doc).toContain("Every tier is WebP ('image/webp')");
    expect(doc).toContain('An image with no tiers (sent by a server built before 0.8.0, or not minted yet) is drawn from `url` as before');
  });
});

describe('catalog.proto: image list versions (0.11.0)', () => {
  const lv = () => prose(catalog.slice(catalog.indexOf('// LIST VERSIONS (0.11.0).'), catalog.indexOf('syntax = "proto3";')));
  // One rule's text, from its letter to the next one's, so an assertion cannot be met by a neighbouring rule.
  const rule = (letter: string) => {
    const text = lv();
    const start = text.indexOf(` ${letter}. `);
    const next = String.fromCharCode(letter.charCodeAt(0) + 1);
    const end = text.indexOf(` ${next}. `, start);
    expect(start, letter).toBeGreaterThan(-1);
    return text.slice(start, end === -1 ? undefined : end);
  };

  it('introduces the section as a server-issued strong validator, ETag-like, in the file header', () => {
    const text = lv();
    expect(text).toContain('LIST VERSIONS (0.11.0).');
    expect(text).toContain('a server-issued strong validator, in the manner of an HTTP ETag');
    expect(text).toContain('the client keeps it with exactly that list and sends it back in GetProductImagesRequest.known');
  });

  it('A: the version is opaque, bounded, and set only on a whole list for this caller', () => {
    const a = rule('A');
    expect(a).toContain('A version is opaque: at most 64 printable ASCII characters (0x21 to 0x7E), compared byte for byte, never parsed and never computed by a client.');
    expect(a).toContain("The server sets it on a head only when the head's WHOLE list for this caller is in this response: a head whose list spans pages carries none on any page.");
    expect(a).toContain('An empty version means none. A server may leave any head without one; the client then holds no version for that list and names it in no known.');
    expect(a).toContain('Versions are issued with or without known, so a client that holds none can start.');
  });

  it('B: versioned mode only when the request carries known (orchestrator ruling 2026-12-14), whole heads, unchanged heads not sent', () => {
    const b = rule('B');
    expect(b).toContain('VERSIONED MODE only when the request carries known (at least one entry; orchestrator ruling 2026-12-14): without it the server pages exactly as before 0.11.0, and a head may span pages whatever its size.');
    expect(b).toContain('With known, the server cuts pages only between heads, and splits a head across pages only when its list is too large for one response; a split head carries no version.');
    expect(b).toContain('A head whose current version equals its known version is named in unchanged_head_ids, on exactly one page of the batch, and its images are not sent: it is in products on no page of the batch.');
    expect(b).toContain('So with known a page may carry fewer image rows than page_size, or no products at all, and still have a next_page_token.');
  });

  it('C: says in so many words that ABSENCE IS NEVER UNCHANGED, and that only a complete batch is an answer', () => {
    const c = rule('C');
    expect(c).toContain('ABSENCE IS NEVER UNCHANGED.');
    expect(c).toContain('A head absent from both products and unchanged_head_ids on every page of a complete batch means what it meant before 0.11.0: it has no image this caller may be shown, and the client drops every image it holds for it, whatever version it holds.');
    expect(c).toContain('A client never reads absence as unchanged, and a server never leaves out a head to mean unchanged.');
    expect(c).toContain('A head with no image this caller may be shown has no version and is never named unchanged.');
    expect(c).toContain('Only a complete batch, every page followed until next_page_token is empty, is an answer: a batch that fails or is abandoned part way is no answer, and the client changes nothing it holds.');
    expect(lv()).not.toMatch(/absent (head )?(means|is read as|counts as) unchanged/i);
  });

  it('D: unchanged only for a head named in known with exactly that version; anything else is a fault', () => {
    const d = rule('D');
    expect(d).toContain('A head is named unchanged only when known names it with exactly that version and the list the server would send this caller now has that version.');
    expect(d).toContain('Unchanged means the list the client holds with that version IS the fresh list, every image of it kept.');
    expect(d).toContain('An answer that names a head unchanged although known did not name it, or names a head both unchanged and in products, is a fault: the client treats the batch as failed and changes nothing it holds.');
  });

  it('E: the version is over the list as THIS caller is sent it, never over anything withheld', () => {
    const e = rule('E');
    expect(e).toContain('The version is computed over the list exactly as THIS caller is sent it (DISPLAY RESTRICTIONS), after every withholding: never over a withheld image or mask, and never over anything the caller is not sent.');
    expect(e).toContain('Any change to what this caller would be sent, an image added, withheld or reordered, the primary promoted, a mask withheld or any field of an image, gives a different version, so a restriction added since a client stored its list is never answered unchanged.');
    expect(e).toContain('Two lists for one head with the same version are the same list, byte for byte as sent; how the server derives a version (a collision-resistant hash) is its own and may change, which only costs a full resend.');
    expect(e).toContain('A client stores a version only with the list it came with, from the same response, and sends it back only while it holds that list.');
  });

  it('F: bounds known and rejects anything else with INVALID_ARGUMENT, in the rule and in the error contract', () => {
    const f = rule('F');
    expect(f).toContain('known has at most 200 entries, each naming a head in head_ids, exactly as head_ids names it, at most once, with a version of 1 to 64 printable ASCII characters; anything else is INVALID_ARGUMENT before any spine call.');
    expect(f).toContain('A client sends the same known with every page of a batch.');
    const errors = prose(catalog.slice(catalog.indexOf('ERROR CONTRACT:'), catalog.indexOf('service CatalogService {')));
    expect(errors).toContain('* a known entry that breaks LIST VERSIONS rule F (more than 200 entries, a head_id not in head_ids, a duplicate, or a version empty, over 64 characters or outside printable ASCII) -> INVALID_ARGUMENT, before any spine call.');
  });

  it('G: an older server answers in full and an older client is never sent an unchanged head', () => {
    const g = rule('G');
    expect(g).toContain('MIXED BUILDS. A server built before 0.11.0 ignores known and answers in full, with no version and no unchanged_head_ids: nothing is unchanged.');
    expect(g).toContain('A client built before 0.11.0 sends no known, so it is never named an unchanged head, and it ignores version.');
  });

  it('ties the rules into DISPLAY RESTRICTIONS, the GetProductImages header and each new field', () => {
    const display = prose(catalog.slice(catalog.indexOf('// DISPLAY RESTRICTIONS'), catalog.indexOf('// PRICES (0.10.0).')));
    expect(display).toContain('A head GetProductImages names unchanged has a fresh list too: the one the client holds with that version (LIST VERSIONS). A head it leaves out is absent, never unchanged.');
    const header = prose(catalog.slice(catalog.indexOf('// GetProductImages'), catalog.indexOf('message GetProductImagesRequest')));
    expect(header).toContain('With known, pages are cut only between heads and a head the client holds may be named in unchanged_head_ids instead of being sent (LIST VERSIONS); a head absent from both is absent as above, never unchanged.');
    const req = prose(catalog.slice(catalog.indexOf('message GetProductImagesRequest {'), catalog.indexOf('message GetProductImagesResponse {')));
    expect(req).toContain('The lists the client holds, each with the version it came with (LIST VERSIONS). Rule F bounds it. Empty: the server pages as before 0.11.0 (rule B).');
    const res = prose(catalog.slice(catalog.indexOf('message GetProductImagesResponse {'), catalog.indexOf('message ProductImages {')));
    expect(res).toContain('Heads named in known whose list for this caller still has the known version (LIST VERSIONS rule D), named as ProductImages.head_id names a head: the client keeps the list it holds. A head absent from both this and products is absent, never unchanged (rule C).');
    const list = prose(catalog.slice(catalog.indexOf('message ProductImages {'), catalog.indexOf('// One derivative the client may show.')));
    expect(list).toContain('The version of this list as sent (LIST VERSIONS rule A). Empty when the list spans pages or the server sets none.');
    const known = prose(catalog.slice(catalog.indexOf('// KnownImageList')));
    expect(known).toContain('KnownImageList — one list the client holds and the version it came with (LIST VERSIONS, 0.11.0). Declared last so the messages already shipped keep their place in the generated descriptor.');
  });

  it('A: a head sent on more than one page of a batch has no version the client may keep, on any page', () => {
    expect(rule('A')).toContain('A head that appears in products on more than one page of a batch has no version the client may keep, whatever a page carried: the client stores none for it and names it in no known.');
  });

  it('B: page_size stays the most image rows a page carries, and defines "too large for one response"', () => {
    expect(rule('B')).toContain("page_size stays the most image rows a page carries, with known or without: a head is too large for one response when its list has more image rows than the page size (page_size after the server's default and cap), and only then is it split.");
  });

  it('D: unchanged_head_ids names a head as ProductImages.head_id does, and a merged id is never answered unchanged', () => {
    const d = rule('D');
    expect(d).toContain('unchanged_head_ids names a head exactly as ProductImages.head_id names it: the head the requested id resolves to (ER REDIRECTS), which is the id the client sent when it names heads as ProductCard.head_id does.');
    expect(d).toContain('A known entry whose head_id resolves to another head (a merged id) is never answered unchanged: that head is answered in full.');
  });

  it('rule C: no clause in catalog.proto or the README links absence with unchanged except the approved ones, all of which deny it', () => {
    // Every clause (cut at . ; :) that speaks of a head being absent, left out,
    // missing, omitted or not in a list AND of unchanged must be one of these.
    // An added clause, or an edit inside one, that reads absence as unchanged
    // is a new clause, so it goes red here even when every rule above still
    // holds word for word.
    const approved = [
      'A head it leaves out is absent, never unchanged.',
      'ABSENCE IS NEVER UNCHANGED.',
      'A head absent from both products and unchanged_head_ids on every page of a complete batch means what it meant before 0.11.0:',
      'A client never reads absence as unchanged, and a server never leaves out a head to mean unchanged.',
      'a head absent from both is absent as above, never unchanged.',
      'A head absent from both this and products is absent, never unchanged (rule C).',
      '**Absence is never unchanged**:',
      'a head missing from both `products` and `unchanged_head_ids` in a complete batch has no image this caller may be shown, as before.',
    ];
    const absenceTerm = /\b(absent|absence|left out|leaves? out|leaving out|missing|omit\w*|not in|not listed|not named)\b/i;
    const clauses = [prose(catalog), readme.replace(/\s+/g, ' ')]
      .flatMap((text) => text.split(/(?<=[.;:]) /))
      .map((c) => c.trim())
      .filter((c) => absenceTerm.test(c) && /unchanged/i.test(c));
    expect(clauses).toEqual(approved);
  });
});

describe('README: image list versions (0.11.0)', () => {
  it('names the fields and says absence is never unchanged', () => {
    const text = readme.replace(/\s+/g, ' ');
    expect(text).toContain('## Image list versions');
    expect(text).toContain('`GetProductImagesRequest.known`, `ProductImages.version` and `GetProductImagesResponse.unchanged_head_ids` (0.11.0, additive: fields 4, 3 and 3, nothing moved)');
    expect(text).toContain('**Absence is never unchanged**');
    expect(text).toContain('only when the request carries `known`');
  });
});

describe('README: image tiers (0.8.0)', () => {
  it('names the fields and the rule', () => {
    const text = readme.replace(/\s+/g, ' ');
    expect(text).toContain('## Image tiers');
    expect(text).toContain('`ProductImage.tiers` and `ImageMask.tiers` (0.8.0, additive: fields 13 and 4, a repeated `ImageTier`, nothing moved)');
    expect(text).toMatch(/never upscaled/);
    expect(text).toMatch(/withholds its tiers/);
  });
});

describe('import.proto', () => {
  const header = () => prose(importProto.slice(0, importProto.indexOf('syntax = "proto3";')));

  it('versions import writes under the reserved server device with a per-user counter, at the server clock', () => {
    const text = header();
    expect(text).toMatch(/reserved server device/i);
    expect(text).toMatch(/per-user import counter/i);
    expect(text).toMatch(/<instant> is the server's clock when the import starts \(at most server_now\)/);
    expect(text).not.toMatch(/whichever is earlier|Any device edit made after that instant outranks the import/);
    expect(text).toMatch(/Which side's change stands is not decided by version: THE SERVER DECIDES below decides, and each write of a decision or an answer is minted above the facet's current version\./);
  });

  it('is asked for online, after the client pushed and had every push answered, and runs as one transaction (R1)', () => {
    expect(header()).toMatch(/ONLINE ONLY \(R1; Ross, 2026-09-27\)\. A client calls ImportMfcExport only while online, after it has pushed its whole outbox and has every push answered, so the import sees every edit of the device that asks for it\. The coordinator resolves each MFC id to a spine product, decides what the export means for each figure \(THE SERVER DECIDES below\) under the per-user lock and as one server transaction \(sync\.proto rule 7\)/);
    expect(header()).toMatch(/Other devices may still be offline with edits the import has not seen; LATE EDITS AND REPLAY below gives them the result they would have had by pushing first\./);
  });

  it('derives import occ ids with a key the coordinator alone holds, never a published namespace', () => {
    const text = header();
    expect(text).toMatch(/occ_id = importOccIdFromMac\(HMAC-SHA256\(key, "\{user_id\}:mfc:\{mfc_id\}:\{k\}"\)\) the MAC's first 16 bytes as an RFC 9562 version 8 uuid, lowercase and dashed/);
    expect(text).toMatch(/The key is the import occ-id key, held by the coordinator alone: never sent to a client, logged or shipped in this package \(golden\/key-vectors\.json uses a published test key that is never the production one\)\. So an occurrence key and a user id do not reveal an MFC id, and a retry of an import mints the same ids\./);
    expect(text).toMatch(/finds its copies later through origin facets, never by recomputing ids: rotating or losing the key changes only the ids of copies created afterwards, and duplicates or re-keys nothing\. The key never changes during an import\./);
    for (const doc of [importProto, sync, readme, vocabSource]) expect(doc).not.toMatch(/uuidv5|MFC_IMPORT_OCC_NAMESPACE/);
  });

  it('canonicalises MFC ids, orders the unresolved reasons and says what Count 0 and a duplicate mean', () => {
    const text = header();
    expect(text).toMatch(/An ID is made canonical first \(canonicalMfcId\): leading zeros are stripped, and what remains must be 1 to 64 ASCII digits\. Every later step, occurrence ids and origin facets included, uses the canonical id\./);
    expect(text).toMatch(/A row is unresolved, with the first reason that applies, in this order: "invalid_id" \(no canonical id: "0", a sign, a space, a non-ASCII digit\), "duplicate_id" \(an earlier row has the same canonical id; the first row stands\), "invalid_count" \(Count is neither blank nor ASCII digits\), "count_over_99", "no_product"\./);
    expect(text).toMatch(/An unresolved row writes nothing\. One unresolved for invalid_count, count_over_99 or no_product also leaves its id's earlier copies and their figure values alone; a duplicate_id row leaves its id to the first row, and an invalid_id row names no id\./);
    expect(text).not.toMatch(/An unresolved row writes nothing, and the import leaves/);
    expect(text).toMatch(/Count blank means 1; Count 0 states no copies, and the row still states its figure values\./);
    // contract-8 close-out, fix round 1: a blank note is no value, like a blank score or wishability
    expect(text).toContain('A row\'s figure values are uf/{head_id}/score ("N/10"), note and wishability (1..5; 0 is no value). A blank figure value, empty or only whitespace, is no value: the row states none for it, so a blank note is no note, never an empty one.');
    expect(text).not.toMatch(/0 or blank is no value/);
    const reason = prose(importProto.slice(importProto.indexOf('message UnresolvedMfcRow {'), importProto.indexOf('// ImportService')));
    expect(reason).toMatch(/Why nothing was written, the first that applies: "invalid_id", "duplicate_id", "invalid_count", "count_over_99" or "no_product" \(ROWS above\)/);
  });

  it('decides on the server, at figure grain, with a frame for every figure an import decides (F1)', () => {
    const text = header();
    expect(text).toMatch(/THE SERVER DECIDES \(Ross, 2026-09-27: design A, with the review's fixes F1 to F3\)\. A client never compares anything with MFC: it sends every edit with the basis it was made on, shows the server's state, and shows and answers the items the server raises/);
    expect(text).toMatch(/FRAME \(F1\): every import writes one marker event last, imp\/\{site\}\/import\. For every figure the import decides, whether it writes to it or only moves its bases, last_seq\(I, S\) is the marker's position\./);
    // contract-8 close-out, round 1: which figures an import frames (a figure whose last row the export drops too)
    expect(text).toContain('An import frames each figure an export row or a row base belonged to as it began, so a figure whose last row the export drops is framed though the import writes nothing to it and leaves it no row base.');
    expect(text).toMatch(/LATE EDIT: a pushed edit to a copy or field of S whose basis is before last_seq\(I, S\) for an import I that arrived before it: the device made it without having seen what I decided for S\. Any other edit is KNOWING\./);
    expect(text).toMatch(/ROW BASE \(server-internal, per MFC id\)/);
    for (const removed of [/THE THREE-WAY RULE/, /ADOPTION IN PLACE/, /`against`/, /COUNT other-row/, /raises the whole difference for removal/]) expect(importProto).not.toMatch(removed);
  });

  it('decides each figure once: counts by transitions and matching, fields per row, and one decision for the whole figure', () => {
    const text = header();
    expect(text).toMatch(/\* M == B for every kind: MFC changed no count\. Nothing is written and no base moves, so an app change stays an app change\./);
    expect(text).toMatch(/\* A == M for every kind: both sides reached the same counts\. Nothing is written, and every copy of S takes its current state as its base\./);
    expect(text).toMatch(/d_k = M_k - B_k gives, in this order, ordered->owned \(arrivals\), wished->ordered and wished->owned, as many as both sides allow, then k->OUT for each remaining negative d_k and OUT->k for each remaining positive d_k\./);
    expect(text).toMatch(/MATCHING pairs each MFC transition with an app transition of the same \(from, to\), the app's copies taken in occ-id order: a pair is the same change on both sides\./);
    expect(text).toMatch(/- No app transition is left, or none shares a kind with an MFC one left: only MFC made the rest, and the import MATERIALIZES it\. - Otherwise the counts are a CONFLICT\./);
    expect(text).toMatch(/So MFC's change to one of several merged rows is found against that row's own base, never mistaken for another row's value\./);
    expect(text).toMatch(/ONE DECISION PER FIGURE\. If any part is a CONFLICT, nothing of S is written and none of its bases move\./);
  });

  it('materializes on unchanged copies, a new copy going to the lowest row whose Count exceeds its live copies (4.5)', () => {
    const text = header();
    expect(text).toMatch(/else a copy is created for the lowest-numbered row of S whose Count exceeds its live copies of kind y, counting the copies created in this decision, at that row's lowest unused ordinal: its origin, head and status, in that order\./);
    expect(text).toMatch(/The import never restores a former copy, never writes former or a disposal, and never touches a copy with no base unless the decision counted or paired it\./);
    // round 8, recheck 2: what keeps a copy one an import removed
    expect(text).toContain('A copy stays one an import removed until an import restores it, whatever an answer or a device writes to it meanwhile.');
    // round 9, recheck 1: what a keep applies of MFC's change alone is the import's
    expect(text).toContain("What a keep or per_copy applies of MFC's change alone (ITEMS AND ANSWERS) is the import's: a copy it removes is one an import removed, and one it restores is no longer.");
    expect(text).toMatch(/ROW MOVED\. A row whose base head and new head resolve to different survivors, with no merge between them, was moved by the spine: MFC did not change it\./);
  });

  it('projects the app onto what MFC can hold, and never raises anything for app-only richness (R2)', () => {
    const text = header();
    // contract-8 close-out h1: an import compares against the row bases before its decision, an acknowledgement records them after
    expect(text).toContain("MFC's side of a figure S is its MFC ROWS: the export's rows of S, and each row base of S the export lacks, at Count 0, each with the field values it states. An import compares the two sides against the row bases as they stood before its decision, so a row its export drops is there at Count 0; an acknowledgement records MFC's rows once the bases have moved (ACKNOWLEDGED).");
    expect(text).toContain("The app's side, as MFC could state it, is what THE ALIGN PLAN (ALIGN-MFC) makes of those rows for the app's live copies per kind and its displayed score, note and wishability. The two sides are compared part by part, the rows' kinds and Counts and each field, and a part differs exactly when the plan would change it on some row.");
    expect(text).toContain('What no row can take is APP-ONLY RICHNESS MFC cannot express: a wished or ordered copy beside owned ones when no row is free for its kind (a one-row figure, or merged rows all in use), former copies and their dispositions, filings and tags. Richness never raises an item or an align-MFC entry by itself.');
    expect(text).not.toMatch(/only for as many kinds as S has MFC ids known/);
  });

  it('turns each decision into a conflict, an applied and listed MFC change, or a divergence, by the user\'s preferences (R3, R4, R5)', () => {
    const text = header();
    expect(text).toMatch(/\* A CONFLICT is a figure item imp\/\{site\}\/figure\/\{S\} of kind "conflict" when import_policy is ASK, the default\. With FAVOR_APP or FAVOR_MFC the import answers it keep or take itself \(ITEMS AND ANSWERS\), writes a change entry imp\/\{site\}\/change\/\{S\} of kind "favor_app" or "favor_mfc", and the user can undo it like an answer \(R5\)\. A preference applies to conflicts only, never to a change only one side made\./);
    expect(text).toContain('* A decision that writes, because only MFC changed, on a figure the import had a row base for is written to the copies the app left untouched, and listed with its undo as a change entry of kind "applied" (R3; Ross, CT4 (a)). A figure new to the import (no row base) is added, counted in `added` and never listed.');
    // Ross, CT4 (a): no HOLD mode, no mfc_only preference and no held MFC change (0.3.0 is unpublished; its field and enum value are reserved)
    for (const doc of [importProto, sync]) expect(doc).not.toMatch(/mfc_only|APPLY_AND_LIST|"mfc_change"|held for confirmation|kind mfc_change/);
    // nor in what the package ships beside the protos: the goldens, their notes, the schemas and the README
    for (const rel of ['golden/import-vectors.json', 'golden/key-vectors.json', 'golden/version-vectors.json', 'README.md', ...readdirSync(fileURLToPath(new URL('../schemas', import.meta.url))).map((f) => `schemas/${f}`)])
      expect(read(rel), rel).not.toMatch(/mfc_only|APPLY_AND_LIST|mfc_change|held MFC change/i);
    // contract-8 close-out i1 (recheck SHOULD 1): an import of the same export raises again a divergence an undo ended unanswered
    expect(text).toContain('* Every other decision settles. Then, when a part of the projection differs and is not acknowledged at its present values (ACKNOWLEDGED), the difference is the app\'s: MFC has not caught up with it. It writes nothing and is one figure item of kind "divergence" (R4), which an import of the same export neither duplicates while it is pending nor raises again once it is answered (ACKNOWLEDGED).');
    expect(text).not.toMatch(/neither raises again nor duplicates/);
    expect(text).toContain("A SPINE MERGE re-derives the merged figure: when a redirect makes a head no longer a survivor, the figure item, change entry, align-MFC entry and acknowledgement of that head and of its survivor end (an answer to one is then STALE), and the next import decides the merged figure as one, its rows together. Held edits follow their copies to the survivor's card.");
  });

  it('replays a late edit where it belongs, and answers it APPLIED or STALE by what stands after the replay', () => {
    const text = header();
    expect(text).toMatch(/CANONICAL ORDER: imports, answers and spine redirects in arrival order; each late edit just before the earliest import it is late for; every other edit at its arrival\./);
    expect(text).toMatch(/The PushResult \(sync\.proto\) of such an edit is APPLIED when its value stands after the replay and STALE, with `current`, when the replay leaves another value \(an import placed after it changed the facet, or another device's edit won\)\./);
  });

  it('holds a late edit on reaction or after an answer, an edit made on a revised result, and one past retention (F3, 5.4)', () => {
    const text = header();
    expect(text).toContain("HELD. The server decides HELD once, when a push arrives, for each UNIT of the push in push order: the push's edits to one copy's head, status, collection and disposal are one unit, held or replayed together; every other edit (a tag, a figure value) is a unit with the push's other edits of its key. A unit is late when an edit of it is late.");
    // round 8, recheck 1: the push's later units stand at their arrival, so two late units of one push never excuse each other
    // round 8, recheck 2: the push's later units at their arrival, and the chain from the whole push at its arrival
    expect(text).toContain("The RELEVANCE TEST of a late unit: the server replays S both ways, the unit's late edits before their import I and at their arrival, every earlier input as decided and the push's later units at their arrival, and compares S's LIVE COPIES (each copy's figure and kind, or out: a former or removed copy is out whatever facets it keeps; the unit's own copies count too) and S's ITEMS (its figure item, change entry and align-MFC entry, each by its rev: an item changes when it appears, ends or takes a new rev, not when it only shows the app's side anew); the unit passes when they differ. Taken in push order, the units' tests step from the whole push at its arrival to the push's replay, so the late units of one push never excuse each other: what the push would withdraw from a result another device acted on is withdrawn in some unit's test.");
    expect(text).not.toMatch(/later units as if not held|as the result stands|from the result as it stands/);
    expect(text).toContain("A REACTION to a result is an edit, made after that result without having seen what withdraws it, that * writes a copy whose live state the two sides leave different; * adds a copy to S: writes the head or status of a copy that had no head when the import ran, judged in arrival order (the server had emitted no head of the copy by the import's marker, wherever a replay places a late head); or");
    // round 8: an item the device saw, by rev, that the side where the result stands gave S and the other never gives (a compound reaction)
    // round 8, recheck 1: the item judged from the result's import on, so one an earlier import raised and I kept counts
    expect(text).toContain("* writes the status or head of a copy of S while S had an item, as its device saw it (pending: a device that saw an item only after it ended saw none), that the two sides leave different, or that the side where the result stands has pending with the rev the device saw at or after the result's import I (I raised or kept it), and the other side never has pending at or after I, whatever an answer has done to that item since.");
    expect(text).toContain("(i) it is late, and a reaction to I's result arrived before it or in the same push: an edit made after I without having seen the unit's replay (knowing for I, whether or not it is late for a later import), the two sides being the two placements, the result standing at arrival. The unit must pass the relevance test, unless the reaction is to an item its device saw that the placement before I never has pending at or after I: an answer (a dismiss, an undo) may since have ended the item, so that both placements end alike. HOLD ON REACTION: another device acted on the result the late edit would withdraw;");
    // round 8, recheck 1: (ii) for an edit knowing for the revision's import though late for a later one; the revision's
    // import and feed position; an added copy reacts only to a revision that changes something
    expect(text).toContain("(ii) an edit of it was made after a REVISION's import (knowing for that import, whether or not it is late for a later one) and before the revision, which its device had not seen, and is a reaction to the result the revision withdrew, the two sides being S just before the revision, where the result stands, and S after it. Every push that replays a late edit is a revision of that edit's figures; its import is the earliest import those late edits are late for, and its position is its push's commit on the feed (a push that emits nothing is at the feed's last commit, so a device already there has seen it). It is a revision even when it changes nothing against S just before it (an answer may already have ended the item a device reacted to), but a copy an edit adds reacts only to a revision that changes S's live copies or items; a push whose late edits are all held is none.");
    expect(text).not.toMatch(/\(ii\) a knowing edit of it was made before a REVISION|the side where the result stands gave S|the placement before I never gives S/);
    expect(text).toContain("What a revision changes is what its replayed late edits alone make of S: S replayed with them, without the push's answers and knowing edits, against S just before the push, leaving out the late edits' own writes, facet by facet (another facet of a copy they wrote still counts). So an answer's writes are no revision, even in the push of a late edit, and a by-hand tag on the copy a replayed sale took out is applied. An edit that is no reaction (a tag on a copy the revision left alone, a figure value) is applied;");
    expect(text).not.toMatch(/A revision is a push that replays a late edit and so changes S's live copies or items/);
    expect(text).toContain("(iii) it is late, its basis is before the commit of an answer on S that the server accepted (to any of S's items; a device that had applied the answer's transaction made its edit after the answer), and it passes the relevance test: the user decided without it; or (iv) it is late for a frame the server no longer keeps. Frames are kept at least 180 days and while any enrolled device's cursor is before them.");
    expect(text).toContain("The decision is final: a held unit stays held, whatever arrives later, until its card is answered, and a unit replayed is never held later. An answer holds no knowing edit: (iii) is for late units, and an answer's writes are no revision.");
    expect(text).toContain("The card lists the held units of S whole, oldest first, as many as fit in 16 edits, and `more` counts the held edits it does not list. Its keep writes the listed edits now, as an answer's writes (above each facet's current version, so over any edit made before the keep), each then a knowing edit; its take drops them; the card then lists the next.");
    expect(text).not.toMatch(/has its basis before a replay's revision of S \(a withdrawal the device had not seen\)|Its keep applies the listed edits now, as knowing edits/);
    expect(text).not.toMatch(/\(iii\) it is late and its basis is before an answer on S: the user decided without it/);
  });

  it('answers items by rev: keep, take, per_copy, undo and dismiss, then realigns the bases', () => {
    const text = header();
    expect(text).toContain('The user answers an item by writing res/{site}/{S} through Push, naming the item (figure, held, change or align), its rev and a choice. An answer is accepted only while that item of S is pending with that rev; otherwise it is STALE, with `current`');
    expect(text).not.toMatch(/An mfc_change\. take/);
    // round 8: the restore order and the row of a take's new copy, which copies realign, and what an undo writes
    expect(text).toContain("then restoring a copy that is out: a tracked one first, one whose base is the kind first, which can bring back a copy the app sold, then one an import removed (not tracked: its base is OUT), lowest occ id first; then new copies, each for the lowest-numbered row of S of the kind, whatever its Count, at that row's lowest unused ordinal. The user's own live copies of S (no base, or base OUT) are never changed, but each counts toward MFC's Count of its kind: a conversion into a kind, a restore and a new copy are made only while the live copies of that kind, the user's own included, are fewer than MFC's Count, so take never adds a copy of a kind beside the user's own that MFC's Count does not call for (a tracked copy it then need not convert is removed, as any beyond MFC's Count is); they count toward no removal. A copy with no base is never changed, but for one an import removed, and a disputed field takes MFC's value.");
    expect(text).toMatch(/per_copy: what only MFC changed as keep applies it, then the final statuses listed and "app" or "mfc" per disputed field, exactly\./);
    // round 8, recheck 2: keep follows the rev, not the figure decided again; round 9, recheck 1: and what it applies besides
    expect(text).toContain("* A conflict. keep: every part the rev lists as disputed stays at the app's side, even when a knowing edit has since brought it back to its base (keep does not decide the figure again). A part the rev found only MFC changed is applied where the app has not changed it since: decided again it is still MFC's change alone (MFC's transitions on the copies the app left unchanged, MFC's value on a field the app holds at its base). Every other part stays as the app has it: one MFC did not change, one the rev found alike or matched, and one the app has changed since.");
    expect(text).not.toMatch(/what only MFC changed is still applied, to the copies the app left unchanged/);
    // round 9, recheck 1: take's removal order, as MATERIALIZE's
    expect(text).toContain('conversions first, arrivals first, lowest occ id; then removals, a copy with an origin before one without, then the highest occ id; then restoring a copy that is out');
    expect(text).not.toMatch(/then removals, highest occ id/);
    // and the schemas say the same: a favor_app undo list, and what a conflict item's field status is
    expect(read('schemas/imp-change.schema.json')).toContain('What undo would write: the values before, or for favor_app the take its import would have written.');
    expect(read('schemas/imp-change.schema.json')).not.toMatch(/what take writes now/);
    expect(read('schemas/imp-figure.schema.json').match(/What the import that raised the rev found for it \(kept with the rev; keep and per_copy follow it\)/g)).toHaveLength(3);
    expect(text).not.toMatch(/keep: the app's side of every disputed part stands/);
    expect(text).toContain("After a keep, take or per_copy on a conflict, a take on a divergence, and the undo of a favor_app settlement, the bases REALIGN to MFC's side: the row bases become the export's rows, the field bases MFC's values, and per kind the live copies with the lowest occ ids, up to MFC's Count, get that base; other copies get base OUT, and MFC's Counts beyond the app's copies become placeholders. A keep on a divergence and the undo of an applied or favor_mfc change move no base: they acknowledge the app's side, which stays an app change against MFC's, so a later MFC change that meets it is a conflict. A dismiss and a held-edit card's answer move none either.");
    // round 8, recheck 1: which export an undo works against, after a later import; contract-8 close-out, fix rounds 1
    // and 2: an applied or favor_mfc undo acknowledges MFC's rows as the row bases stand at the undo, so a row with no
    // row base then is none of them (a row its import dropped is one again once a later import that settled the figure
    // lists it), and an import of the export that last settled the figure, by an import or by an answer that realigned
    // its bases, finds the rows it recorded
    // contract-8 close-out i1 (recheck SHOULD 1): the undo of an older FAVOR_APP settlement that ends a divergence records no
    // acknowledgement, so the next import really compares again and raises what still differs
    // contract-8 close-out i2 (recheck SHOULD, the orchestrator's ruling): the undo keeps acknowledged the counts a keep acknowledged
    // when it kept a copy against MFC's removal, and records nothing else
    expect(text).toContain("* A change entry. undo: an applied or favor_mfc change is reverted by its undo list, each facet the import wrote back to its value before the import, while every write still holds the value the import wrote (else the undo is STALE); a copy the import created keeps its origin and head, and only its status is tombstoned. The undo of a favor_app settlement is the take its import would have written: the bases the settlement's realignment moved are put back as they stood before it (any other base stays as later steps left it, so a copy MFC came to track since stays tracked), MFC's side is made true against them as take makes it, and the bases realign; like a take it records the acknowledgement, so the same export raises nothing again, but for an undo that ends a divergence (below). An undo works against the export of the import that made the entry, whatever a later import found: that take, and the realignment after it, use that export's side. A divergence a later import left pending on S compared the sides before that take, against the bases that import left, so the undo ends it (an answer to it is then STALE) and records no acknowledgement, but for the counts when the copies knowing keeps kept against MFC's removal alone make them differ, which it keeps acknowledged as a take records them, with no align-MFC entry (A COPY KEPT AGAINST MFC'S REMOVAL). The next import compares again and raises whatever else still differs after its decision, such as a value the user changed since, or the counts of a hand copy the take leaves, though the settlement or a keep acknowledged them, a hand copy held beside kept copies included; a conflict a later import raised stays pending, and its answer realigns the bases to its own export. An applied or favor_mfc undo acknowledges MFC's rows as they stand at the undo (ACKNOWLEDGED): S's row bases, each as the last import that settled its row, or the last answer that realigned it, took it from MFC (one after the change's import has moved them), so an import of the export that last settled S, by an import or by such an answer, finds the rows the undo recorded. A row is one of MFC's rows exactly when it has a row base at the undo: a row the change's import dropped is one again if a later import that settled S listed it, at any Count, and a row that import listed, even at Count 0, is none if a later import that settled S dropped it. Such an undo is a knowing keep of each copy the change removed that it restores, whichever copy MATERIALIZE chose, the dropped row's own or another; one that restores no copy, such as an undo that puts back a field, keeps none (A COPY KEPT AGAINST MFC'S REMOVAL). Such an undo answers the change entry alone: a divergence its import left pending stays beside the undo's align-MFC entry until an answer or an import ends it (an import that finds it acknowledged at its values does), and a conflict a later import raised stays pending beside that entry, which the conflict's answer replaces with its own acknowledgement and an import that keeps the conflict ends (ACKNOWLEDGED). dismiss: it goes. * An align-MFC entry: dismiss.");
    // contract-8 close-out round 1 (recheck i2 SHOULD 1, NOTE 3): an undo keeps only the copies it restores; the kept counts
    // hold while S holds each kept copy, a hand copy held beside them at the keep included
    expect(text).not.toMatch(/it kept a copy against MFC's removal, which it keeps acknowledged while they stand at those values, as a take/);
    expect(text).not.toMatch(/MFC's removal \(A COPY KEPT AGAINST MFC'S REMOVAL\)\. Such an undo/);
    expect(text).not.toMatch(/since the user has answered none of what still differs/);
    // contract-8 last round (recheck i2 c2 SHOULDs 1 and 2; the orchestrator's final ruling): an undo keeps each copy the change
    // removed that it restores, whichever copy MATERIALIZE chose; the counts stay acknowledged only while kept copies alone differ
    expect(text).not.toMatch(/the undo keeps only the copies it restores/);
    expect(text).not.toMatch(/A copy the undo restores whose row \(by its origin\) has no row base is a copy kept against MFC's removal/);
    expect(text).not.toMatch(/whose counts are kept with theirs/);
    expect(text).not.toMatch(/STALE\), and the next import compares again;/);
    // contract-8 close-out h2, round 3: the undo of a FAVOR_APP settlement ends a divergence a later import raised (recheck h2 SHOULD 2)
    expect(text).not.toMatch(/An undo answers the change entry alone/);
    // contract-8 close-out h1: a restored copy whose row has no row base is one kept against MFC's removal, and an undo beside a pending item
    expect(text).not.toMatch(/The undo is the user's choice to differ from MFC, so no align-MFC entry asks MFC to list that row again/);
    expect(text).not.toMatch(/though the change's import dropped that base/);
    expect(text).not.toMatch(/the next import of an unchanged export finds the rows it recorded/);
    // contract-8 close-out, fix round 2: no longer that a row the change's import dropped has no row base (a later import
    // that settled the figure may list it again), nor that a copy only it held is richness (another row may take it)
    expect(text).not.toMatch(/A row the change's import dropped has no row base/);
    expect(text).not.toMatch(/a copy only it held is richness/);
    // each row base as the last import that settled its row, or the last answer that realigned it, took it (recheck e2)
    expect(text).not.toMatch(/each as the last import that settled its row took it from MFC/);
    // round 8, recheck 1: an item a replay withdrew and a later replay gave back at the same rev
    expect(text).toContain('The first accepted answer wins. An item a replay withdrew and a later replay gives back at the same rev is pending with that rev again, so an answer naming it is accepted: it answers what the user was asked.');
    expect(text).not.toMatch(/After any answer the bases REALIGN/);
    // contract-8 close-out, round 1: for the rev, a row listed at Count 0 is not one the export lacks, a blank value is none, a head is the spine's
    expect(text).toContain("REVS. An answer names an item's rev, which is: * A conflict: the raising import with MFC's side and the disputed parts it found, both sides of each (for the counts, the transitions each side left unmatched, each of the app's naming its copy), so it carries the app's side of the disputed parts as that import found it. An import that finds MFC's side unchanged keeps it, whatever the app did meanwhile, and with it what the raising import found, part by part, which keep, per_copy and the item's keep preview follow. For the rev, MFC's side is MFC's rows by id: each of the export's rows of S with its kind, Count and the field values it states (a blank value states none), and each row base of S the export lacks, as lacked: a row the export lists at Count 0 is not one it lacks. A row's head is the spine's, not MFC's: a row the spine re-points to another head of S keeps the rev, and take's new copy for that row takes the head the row has when the take applies. * A divergence: the raising import with both sides' values of the parts that differ. An import that finds the same values keeps it; other values, on either side, give a new rev. * A change entry: the import that made it, its kind and its writes. * A held-edit card: the edits it lists. * An align-MFC entry: its actions, so a dismissed entry returns only when they change.");
    expect(text).toContain("So a figure item or change entry raised again after it ended has a new rev, even when it is identical, and an answer to the old one is STALE. A knowing edit never changes a figure item's rev, and a late edit changes it only when its replay changes what the raising import found.");
    expect(text).toContain('An item ends by an answer naming it and its rev, when a later import finds MFC back at the base or the two sides agreeing, when a knowing edit makes the sides of a conflict agree, when the undo of an older FAVOR_APP settlement ends a divergence (ITEMS AND ANSWERS), or at a spine merge (WHAT AN IMPORT DOES).');
    expect(text).toContain("The sides of a conflict agree when, decided again against the export that raised it, every part of the figure is one MFC did not change or one the app now holds at MFC's value (for the counts, as many live copies of each kind as MFC's Counts). The item then ends and nothing else happens: nothing is written, no base moves, and the next import decides the figure. A knowing edit that leaves the sides differing leaves the conflict standing, and a late edit leaves it to the import it is replayed before.");
    expect(text).toContain("A replay re-derives items like the rest of S: a late edit replayed before the import that raised an item can withdraw the item or change its rev, and every device sees that as ordinary events (the item's tombstone, or its new rev). An answer to an item a replay withdrew or re-revved is void: its writes go with it, its recorded PushResult stands, and the client shows the item and the facets as they now are. A replay voids an accepted answer only when S's live copies and items end the same either way; otherwise HELD (iii) holds the late edit.");
    expect(text).not.toMatch(/never by a replay, another device's write or an older edit/);
  });

  it('acknowledges a figure the user kept, so an unchanged re-import raises nothing and a new change re-opens it (R4, R7)', () => {
    // contract-8 close-out h2, round 3: MFC's rows are S's row bases, which no answer moves while a divergence is pending but one
    // that ends it (the undo of an older FAVOR_APP settlement now does), so a keep on a divergence meets the bases its import left
    // contract-8 close-out i1 (recheck NOTE 1): an import that re-points S's rows to another figure moves S's row bases too
    expect(header()).toContain("the server records MFC's rows and, for each part of the projection that differs, both sides' values, as they stand once the answer or settlement has moved its bases. MFC's rows are then S's row bases, which a realignment, or the import that raised or kept a divergence, made the export's rows of S, so a row that export lacks is none of them; while a divergence is pending, only an answer that ends it (a take on it, or the undo of an older FAVOR_APP settlement, which realigns them to its own export: ITEMS AND ANSWERS), or an import that moves a row of S to another figure (ROW MOVED), moves those bases. An applied or favor_mfc undo, which moves no base, takes S's row bases at the undo (ITEMS AND ANSWERS).");
    expect(header()).not.toMatch(/only an answer that ends it moves those bases/);
    expect(header()).not.toMatch(/even when an answer since has moved the bases/);
    expect(header()).not.toMatch(/the rows of the last import that raised or kept the divergence/);
    // round 8, recheck 2: the undo of a FAVOR_APP settlement records it as a take does
    // contract-8 close-out i1 (recheck SHOULD 1): but for an undo that ends a divergence
    // contract-8 close-out i2 (recheck SHOULD): but the counts of a copy kept against MFC's removal
    expect(header()).toContain("A take on a conflict or a divergence, a FAVOR_MFC settlement and the undo of a FAVOR_APP settlement record them too, with no align-MFC entry, since the user took MFC's side; an undo that ends a divergence records only the counts that copies kept against MFC's removal alone make differ (ITEMS AND ANSWERS).");
    expect(header()).not.toMatch(/an undo that ends a divergence records none/);
    // contract-8 close-out h2: the import records the parts too, as its decision leaves them
    // contract-8 close-out i1 (recheck SHOULD 2): a part an import finds equal is acknowledged no more, as the whole figure is when every
    // part is equal
    expect(header()).toContain("An import raises nothing for a part acknowledged at its present values, and records again, as its decision leaves them, MFC's rows (the export's rows of S) and each part that differs against them, including one that differs only because a row the export dropped is gone; so the next import of that export, nothing changed meanwhile, finds every part that differs acknowledged, and a partial catch-up on MFC leaves the rest acknowledged. A part an import finds equal is acknowledged no more, as when every part is equal: should it come to differ again, even at the values it had, it re-opens the figure. A part that comes to differ at other values, by a new MFC change or a new app change, re-opens the figure (a new item, with a new rev); an import that finds every part equal ends the acknowledgement, and so does one that raises a conflict on S or keeps one.");
    expect(header()).not.toMatch(/and records MFC's rows as its decision leaves them, the export's rows of S, so a partial/);
    // contract-8 close-out h2: a re-import of the same export, and the divergence rev an import that dropped a row may see changed
    // contract-8 close-out i1 (recheck SHOULD 1): and what it raises again after an undo ended a divergence
    expect(prose(importProto)).toContain("Feed events this import produced, its marker and the server-owned items included. A re-import of the same export produces the marker and nothing else, bar the items it clears and what it raises again after the undo of a FAVOR_APP settlement ended a divergence; it may also give a new rev to a divergence the previous import raised while it dropped a row (that import compared the sides with the row at Count 0, this one without it).");
    expect(header()).not.toMatch(/records MFC's rows as it found them/);
  });

  it('keeps an align-MFC entry of MFC-expressible actions only where the MFC id is known, never writing to MFC (R8)', () => {
    const text = header();
    expect(text).toContain("For an acknowledged figure that has an MFC id, the server keeps an align-MFC entry imp/{site}/align/{S} while THE ALIGN PLAN changes a row: what to change on MFC, by hand, so that MFC holds the app's side as it stands now. The entry follows every change of the app's side, knowing edits included.");
    expect(text).toContain('and add_to_list on a row whose Count the entry lowers, or which leaves the collection, when the user has configured a disposition list (disposition_list, e.g. 206369) and a former copy of that row (by its origin) is disposed of as sold or traded.');
    expect(text).toContain("Per kind, while the rows of that kind hold more than the app's live copies of it, they give up the excess first from the Count beyond their own live copies of the kind (copies whose origin is the row), the row with the most such Count first and the highest-numbered on a tie, then from the highest-numbered row; a row left with none leaves the collection. A kind the app has more of grows its lowest-numbered row of that kind, or takes the lowest-numbered row out of the collection.");
    expect(text).toContain("The server never writes to MFC; a client links each action to the item's page on MFC. An entry clears itself when an import finds MFC matching, and a dismissed entry is not shown again until its actions change.");
  });

  it('returns one ordered review set right after the import (R7)', () => {
    expect(header()).toContain('THE REVIEW SET (R7). The response carries, in this order, the pending figure items of kind conflict, then divergence, then the held-edit cards, then the align-MFC entries as a separate, dismissable group; each group in head_id order, each item with the answers it allows, and a bulk answer per group (conflict: keep or take; divergence: keep or take; held edits: keep or take; align-MFC: dismiss).');
    // contract-8 close-out i2 (recheck SHOULD): what the undo of a FAVOR_APP settlement that ends a divergence leaves unacknowledged recurs
    expect(header()).toContain('What the user skips stays pending on every device and is badged, and an answered or acknowledged item never recurs on an import of an unchanged row, but for what the undo of a FAVOR_APP settlement that ends a divergence leaves unacknowledged (ITEMS AND ANSWERS).');
    expect(header()).toContain("Before it presents the review set, or mints any edit or answer, the client that asked for the import pulls until it has applied the import's transaction: until its replica's marker imp/{site}/import holds an import at or above import_number.");
    expect(header()).toContain("The response carries the review set (R7), which the client presents once it has pulled the import's transaction (THE REVIEW SET).");
    expect(importProto).not.toMatch(/present(s)? (it|them) at once/);
  });

  it('states what a full discrepancy report must list, though 0.3.0 defines none, and what keeping a copy against MFC\'s removal does (Ross, 2026-10-05)', () => {
    // contract-8 close-out h1: by state, whatever kept the copy, so one MFC has come to count is not listed
    expect(header()).toContain("FULL DISCREPANCY REPORT (Ross, 2026-10-05). 0.3.0 defines no report that compares the whole collection with MFC's latest export on demand: the review set shows only what is pending. A full discrepancy report, when the contract adds one, MUST list as a difference every live copy MFC's latest export cannot account for, whatever kept it (an undo, a keep, per_copy, a FAVOR_APP settlement, an acknowledged or dismissed item, richness): per figure S and kind, the app's live copies of that kind beyond the export's Counts of it on S's rows, those whose row (by its origin) the export lacks or lists at Count 0 first. So it lists as many copies as MFC's export cannot account for, a copy kept against MFC's removal counted among them until MFC counts it (A COPY KEPT AGAINST MFC'S REMOVAL), though the copies it names follow that order and need not be the kept ones; one MFC has come to count on another row, as an align-MFC entry asked, is not counted. Its goldens must pin such a copy, kept and then counted.");
    expect(header()).not.toMatch(/every live copy brought back by the undo of the change that removed it/);
    // a keep, per_copy, a FAVOR_APP settlement and an undo alike: the dropped row is none of MFC's rows, the plan counts the copy
    // contract-8 close-out i2 (recheck SHOULD): such a keep's counts survive the undo of an older FAVOR_APP settlement that ends a
    // divergence, until an import finds them equal; a FAVOR_APP settlement is no such keep
    // contract-8 close-out round 1 (recheck i2 SHOULD 1 and 2, NOTEs 3 and 4): the copies a keep kept, held at the undo; a take
    // neither keeps nor ends one; equal as the import's decision leaves them
    expect(header()).not.toMatch(/acknowledges while S holds a copy kept against MFC's removal/);
    // contract-8 last round (the orchestrator's final ruling): a knowing keep per copy id, the copies the MATERIALIZE rule removes
    // for the item; per copy, so a hand copy beside kept copies is raised again and a deleted kept copy drops only its own record
    expect(header()).not.toMatch(/A copy kept against MFC's removal is a live copy whose row \(by its origin\) has no row base/);
    expect(header()).not.toMatch(/The acknowledgement records the counts as one part/);
    expect(header()).not.toMatch(/S still holds each of those copies/);
    expect(header()).not.toMatch(/records only the counts of a copy kept against MFC's removal/);
    // contract-8 close-out round 1 (recheck l1): only a rev whose counts part presented MFC's removal keeps a copy, a kept copy
    // MFC counts again drops its record, and the discrepancy report counts kept copies without naming them
    expect(header()).not.toMatch(/a keep on a conflict whose counts MFC did not change, the undo/);
    expect(header()).not.toMatch(/A kept copy stays kept while S holds it live at the kind it was kept at: deleted/);
    expect(header()).not.toMatch(/So a copy kept against MFC's removal is listed until MFC counts it/);
    expect(header()).toContain("A COPY KEPT AGAINST MFC'S REMOVAL (Ross, 2026-10-05). When an export drops a row (the user deleted the entry on MFC), the import presents the removal: it removes and lists a copy of the row's kind that the app left unchanged (a change entry, with its undo), or shows the app's side as a conflict or a divergence. Keeping the copy there, by that undo, a keep or per_copy on that item, or a FAVOR_APP settlement, is the user's choice to differ from MFC: the dropped row is none of the MFC rows the acknowledgement records, so no align-MFC entry asks MFC to list it again. THE ALIGN PLAN counts the kept copy like any other live copy of its kind: another row of S takes it where the plan allows (it grows a row of that kind, or takes into that kind a row out of the collection, one at Count 0 or one the plan leaves with none), and it is richness where no row can. An export that lists the row again, even at Count 0, makes it one of MFC's rows again, and the next decision compares the copy with it. A KNOWING KEEP of a copy against MFC's removal is recorded per copy, by two answers only. The undo of an applied or favor_mfc change keeps each copy that change removed and the undo restores. A keep or per_copy on a conflict whose rev found the counts disputed, or changed by MFC alone, keeps each copy that MATERIALIZE, run at the answer on MFC's transitions to OUT that the conflict's export leaves unmatched, would remove and that the answer leaves live: the copy the rule picks, the dropped row's own or another. Nothing else keeps a copy so: a keep on a divergence (its import has applied MFC's change, so the rule removes nothing more), a keep or per_copy on a conflict whose rev found the counts unchanged by MFC, alike or matched, such as a conflict over the note alone (a copy the user restored by hand before it is a hand copy, as before a keep on a divergence), the undo of a change that removed no copy, a take, or a FAVOR_APP settlement. A kept copy stays kept while S holds it live at the kind it was kept at and MFC does not count it: deleted or moved to another kind, even if restored before an import, it drops its own record, and so it does once MFC counts it again, when an import or an answer's realignment gives it a live base (MFC lists its row again, or raises a Count that the copy fills); the other kept copies stand. A later knowing keep adds its copies to those kept, and a take on a later item ends none. An import that finds the counts equal as its decision leaves them, whatever it decides, ends every knowing keep of S. The undo of an older FAVOR_APP settlement that ends a divergence keeps the counts acknowledged only while the kept copies alone make them differ, that is, while without those copies the app's side as MFC could state it (THE ALIGN PLAN) equals MFC's: a hand copy held beside kept copies, whenever it was added, is raised again with them (ITEMS AND ANSWERS). A knowing keep silences only that undo's re-raise: a full discrepancy report still lists, whatever kept it, every live copy MFC's export cannot account for (FULL DISCREPANCY REPORT).");
  });

  it('resets a filing beside a kind change, and keeps disposals to the configured disposition list', () => {
    const text = header();
    expect(text).toMatch(/FILING\. Whenever the import upserts a copy's status to a kind its filing is not of, it writes occ\/\{occ\}\/collection \{"collection": "\{status\}\/default"\} in the same batch, as a device kind change does\. That is the only filing it writes, and it never compares one\./);
    expect(text).toMatch(/DISPOSITIONS\. Ross tracks dispositions on MFC as a list plus a note in a user field \(GR-Q3\)\. The import MAY write status former and occ\/\{occ\}\/disposal for rows of the user's configured disposition list; how that list and its note map to a disposal is desk item DL, so a 0\.3\.0 import writes neither, whatever pref disposition_list says\. No other row, and nothing else on the server, writes a former status or a disposal\./);
    expect(text).not.toMatch(/The import never writes a filing|maps no column to `former`/);
    const doc = prose(vocabSource.slice(vocabSource.indexOf('export const SERVER_FACET_FAMILIES'), vocabSource.indexOf('export const IMPORT_ITEMS')));
    expect(doc).toMatch(/The per-figure items the import keeps on the feed \(import\.proto THE SERVER DECIDES\), keyed imp\/\{site\}\/\{item\}\/\{head_id\}: a figure item, held edits, a change entry and an align-MFC entry\./);
  });

  it('keeps the row counters partitioning resolved rows, and reserves the removed held-change counter and review kind', () => {
    expect(prose(importProto)).toMatch(/added \+ moved \+ unchanged \+ kept_newer == resolved/);
    expect(prose(importProto)).toContain('Resolved rows, not added, of a figure whose decision is a conflict this import left for the user (ASK), the app\'s side kept meanwhile. The 0.2.x name, a 0.3.0 meaning.');
    expect(importProto).toMatch(/reserved 15;\s+reserved "changes_held";/);
    expect(importProto).toMatch(/reserved 2;\s+reserved "IMPORT_REVIEW_KIND_MFC_CHANGE";/);
    expect(prose(importProto)).toContain('MFC ids of earlier imports absent from this export, of a figure whose decision tombstoned at least one occurrence status.');
    expect(prose(importProto)).toContain('The rev an answer names (res/{site}/{head_id} `rev`), with the item it names (`item`: figure, held, change or align, as facet_key has it).');
  });

  it('names the reason a row is unresolved', () => {
    const row = prose(importProto.slice(importProto.indexOf('message UnresolvedMfcRow {'), importProto.indexOf('// ImportService')));
    for (const reason of ['no_product', 'count_over_99', 'invalid_count', 'invalid_id', 'duplicate_id']) expect(row).toContain(`"${reason}"`);
  });

  it('never versions an import in the future and still refuses a future export_date', () => {
    expect(prose(importProto)).toMatch(/export_date later than the server's current UTC date plus one day -> INVALID_ARGUMENT/);
  });
});

describe('README', () => {
  it('does not rest the collation rule on # being ignored', () => {
    expect(readme).not.toMatch(/which ignores `#`/);
    expect(readme).toMatch(/out-of-grammar token/);
  });

  it('names the key helpers and the key vectors, and records the 0.3.0 semantic change', () => {
    expect(readme).toMatch(/golden\/key-vectors\.json/);
    expect(readme).toMatch(/golden\/import-vectors\.json/);
    expect(readme).toMatch(/canonicalMfcId/);
    expect(readme).toMatch(/importOccIdFromMac/);
    expect(readme).toMatch(/parseUserFacetKey/);
    expect(readme).toMatch(/buildFacetKey/);
    expect(readme).not.toMatch(/userFacetKey`|holding states/);
    expect(readme).toMatch(/0\.3\.0 made one/);
  });

  it('lists the display vectors and states the display restriction rule', () => {
    const text = readme.replace(/\s+/g, ' ');
    expect(text).toContain('golden/display-vectors.json display restriction cases: scope, level and viewer context');
    expect(text).toMatch(/\*\*Display restrictions\*\* \(`catalog\.proto` DISPLAY RESTRICTIONS, Ross 2026-09-26; orchestrator ruling 2026-10-09\)/);
    expect(text).toContain('logs a denial only when one withheld something');
    expect(text).toContain('an unrecognised scope or level fails closed');
    expect(text).not.toMatch(/most restrictive one wins|logs every denial/);
  });
});

describe('README: the schema guard', () => {
  it('says the payload schemas are guarded mechanically, like the protos', () => {
    expect(readme).toMatch(/scripts\/schema-growth\.ts/);
    expect(readme).toMatch(/npm run schema-growth/);
  });

  it('says only annotations may change and an enum may only grow', () => {
    const text = readme.replace(/\s+/g, ' ');
    expect(text).toMatch(/every keyword must be unchanged at every depth except the annotations \(`title`, `description`, `\$comment`, `examples`\), which no validator reads, and `enum`, which may only grow/);
    expect(text).toMatch(/no property, pattern property or subschema is added or removed, a closed object stays closed, and no type, bound, pattern or format changes/);
    expect(text).not.toMatch(/the properties and `required` sets must be unchanged at every depth/);
    expect(text).toMatch(/An `enum` gained where there was none narrows what the schema accepts, so it is flagged too\./);
  });

  it('says the server decides the import, and what comes back for the user', () => {
    const text = readme.replace(/\s+/g, ' ');
    expect(text).toContain("**The server decides** (`import.proto` THE SERVER DECIDES): every pushed event carries the basis it was made on, a late edit is replayed where it belongs, a change only MFC made is applied and listed with its undo, and conflicts, divergences, held edits and what to change on MFC by hand come back as items the client shows right after the import, once it has pulled the import's transaction. A late edit another device has already reacted to is held, a copy's head, status, filing and disposal together, until the user keeps or drops it.");
    expect(text).not.toMatch(/changes held for confirmation/);
    expect(text).toContain('golden/import-vectors.json replayed server scenarios, re-imports and review cases (R1-R8)');
    expect(text).not.toMatch(/import-crossing cases/);
  });
});

describe('README: the product kind (FIGURES-ONLY-1)', () => {
  it('says what an unset kind means, and that a kind the client does not know is treated as unset', () => {
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    expect(readme).toMatch(/## Product kind/);
    expect(readme).toMatch(/`ProductCard\.kind` and `ProductCard\.category` \(0\.5\.0, additive/);
    expect(readme).toMatch(/\*\*Unset\s+means unknown\*\*/);
    expect(readme).toMatch(/as a figure/);
    expect(readme).toMatch(/treat it as unset/);
  });
});

describe('package', () => {
  it('is 0.12.0', () => {
    expect(pkg.version).toBe('0.12.0');
  });

  it('runs the schema growth guard in verify, right after the proto breaking check', () => {
    expect(pkg.scripts['schema-growth']).toBe('node scripts/schema-growth.ts');
    expect(pkg.scripts.verify).toContain('npm run breaking && npm run schema-growth && ');
  });

  it('ships and exports the new protos, the golden vectors and the payload schemas', () => {
    expect(pkg.files).toEqual(expect.arrayContaining(['proto', 'dist', 'golden', 'schemas']));
    for (const key of [
      './proto/coordinator/v1/catalog.proto',
      './proto/coordinator/v1/import.proto',
      './golden/version-vectors.json',
      './golden/key-vectors.json',
      './golden/import-vectors.json',
      './golden/display-vectors.json',
      './golden/photo-pick-vectors.json',
      './golden/account-pref-vectors.json',
      './golden/price-headline-vectors.json',
      './schemas/*',
    ]) {
      expect(pkg.exports, key).toHaveProperty([key]);
    }
  });

  it('ships and exports report.proto and the report vectors and canaries (0.12.0)', () => {
    for (const key of ['./proto/coordinator/v1/report.proto', './golden/report-vectors.json', './golden/report-canaries.json']) {
      expect(pkg.exports, key).toHaveProperty([key]);
    }
    expect(pkg.description).toMatch(/ReportService/);
  });
});

describe('report.proto (0.12.0)', () => {
  const report = read('proto/coordinator/v1/report.proto');
  const text = prose(report);

  it('allows no free text: every string has a fixed shape and no field carries a message, a URL or a function name', () => {
    expect(text).toMatch(/NO FREE TEXT/);
    expect(text).toMatch(/never carries an error message, a URL, a query, a function name or anything the user typed/);
    expect(text).toMatch(/validateClientReport\(\)/);
  });

  it('states what the server does with a report: one line from the allow-listed keys, the rule id only on a reject, never the bytes', () => {
    expect(text).toMatch(/INVALID_ARGUMENT with a fixed message/);
    expect(text).toMatch(/never echoes, logs or traces the bytes of a rejected report/);
    expect(text).toMatch(/RESOURCE_EXHAUSTED/);
    expect(text).toMatch(/A repeat of a report_id from the same signed-in device is answered OK and logged once/);
    expect(text).not.toMatch(/the same account sent/);
  });

  it('tells a client never to report a failed Submit', () => {
    expect(text).toMatch(/A failed Submit is never itself reported/);
  });

  it('rejects unknown fields in JSON and binary, and tells the server how to decode so that it does', () => {
    expect(text).toMatch(/An unknown field, in JSON or binary, is rejected too/);
    expect(text).toMatch(/decodes ReportService with ignoreUnknownFields: false \(Connect's default is true, which drops an unknown JSON key unseen\) and runs validateSubmitRequest\(\) on every request/);
    expect(text).toMatch(/report\.unknown_field/);
  });

  it('states the client rules: consent, no resend after a refusal, and only the app\'s own frames', () => {
    expect(text).toMatch(/A report is sent only with the user's consent/);
    expect(text).toMatch(/After RESOURCE_EXHAUSTED or INVALID_ARGUMENT the client does not resend the same report/);
    expect(text).toMatch(/A frame of any other file is left out, never sent with its URL/);
  });

  it('names all four strings as shape-only and the one source the client takes each from', () => {
    expect(text).toMatch(/SHAPE LIMITS/);
    expect(text).toMatch(/all four string fields rely on the client/);
    expect(text).not.toMatch(/two fields rely on the client/);
    expect(text).toMatch(/report_id +.*sets it only from mintReportId\(\)/);
    expect(text).toMatch(/build_id +.*sets it only from its build constant/);
    expect(text).toMatch(/checks each frame against the list of chunks its own build emitted/);
    expect(text).toMatch(/sends only trace ids it minted itself for the signed-in account/);
  });

  it('allows reportLogFields() only on a request validateSubmitRequest() accepted', () => {
    expect(text).toMatch(/reportLogFields\(\) is called only on the report of a request validateSubmitRequest\(\) accepted/);
  });

  it('bounds minute 15 days back and 1 day ahead, and tells the server how long to remember a report_id', () => {
    expect(text).toMatch(/from 15 days before to 1 day after the server's clock/);
    expect(text).toMatch(/The server keeps each report_id it has seen for at least 16 days while it runs; a restart or a second server process may log one repeat/);
    expect(text).not.toMatch(/for the life of the process/);
  });

  it('states every bound the validator enforces', () => {
    for (const bound of [
      /\^R\[0-9A-HJKMNP-TV-Z\]\{8\}\$/,
      /at least one letter/,
      /at most 10 frames/,
      /at most 8 traces/,
      /\^assets\/\[A-Za-z0-9_\]\{1,30\}-\[A-Za-z0-9_-\]\{8\}\\\.js\$/,
      /1 to 9,999,999/,
      /0 or 100 to 599/,
      /\^\(sha-\[0-9a-f\]\{7\}\(-next\)\?\|dev\)\$/,
      /at most 999/,
    ]) {
      expect(text).toMatch(bound);
    }
  });
});

describe('README: error reports (0.12.0)', () => {
  const section = () => readme.slice(readme.indexOf('## Error reports'), readme.indexOf('## Two doctrines'));

  it('lists the 15 frozen log keys with their types, in order, and nothing else', () => {
    const rows = [...section().matchAll(/^\| `(report_[a-z_]+)` \| ([snb]) \|/gm)].map((m) => [m[1], m[2]]);
    expect(rows).toEqual([
      ['report_id', 's'],
      ['report_kind', 's'],
      ['report_error_class', 's'],
      ['report_connect_code', 's'],
      ['report_http_status', 'n'],
      ['report_route', 's'],
      ['report_frames', 's'],
      ['report_traces', 's'],
      ['report_build_id', 's'],
      ['report_online', 'b'],
      ['report_device', 's'],
      ['report_minute', 'n'],
      ['report_repeats', 'n'],
      ['report_rule', 's'],
      ['report_limit', 's'],
    ]);
  });

  it('says the keys are frozen, why report_id is not prefixed twice, and how lists print', () => {
    const text = section().replace(/\s+/g, ' ');
    expect(text).toMatch(/frozen/);
    expect(text).toMatch(/`report_id` is already prefixed, so it is not prefixed twice/);
    expect(text).toMatch(/one JSON string/);
  });

  it('freezes the printed form of each value and points at the one function that prints it', () => {
    const text = section().replace(/\s+/g, ' ');
    expect(text).toMatch(/Enum values are logged by name without their prefix \(`SYNC_PASS`\)/);
    expect(text).toMatch(/`report_frames` as a list of `\{"asset","line","col"\}` objects/);
    expect(text).toMatch(/`device`, `account` or `global`/);
    expect(text).toMatch(/`reportLogFields\(\)` returns the 13 field values exactly as they are logged/);
  });

  it('names all four strings as shape-only, and where the app takes each from', () => {
    const text = section().replace(/\s+/g, ' ');
    expect(text).toMatch(/so a figure name, a search term, a barcode or an email has no free-text field to ride in/);
    expect(text).not.toMatch(/has no field to ride in/);
    expect(text).toMatch(/all four string fields rely on the app/);
    expect(text).toMatch(/`report_id` only from `mintReportId\(\)`/);
    expect(text).toMatch(/`build_id` only from its build constant/);
    expect(text).toMatch(/only files its own build emitted/);
    expect(text).toMatch(/only trace ids it minted itself for the signed-in account/);
  });

  it('says how long the server keeps a report_id, the same as report.proto', () => {
    const text = section().replace(/\s+/g, ' ');
    expect(text).toMatch(/A repeat of a report_id from the same signed-in device is answered OK and logged once/);
    expect(text).not.toMatch(/the same account sent/);
    expect(text).toMatch(/The server keeps each report_id it has seen for at least 16 days while it runs; a restart or a second server process may log one repeat/);
    expect(text).not.toMatch(/for the life of the process/);
  });

  it('says unknown fields are rejected and the server must not use Connect\'s lenient default', () => {
    const text = section().replace(/\s+/g, ' ');
    expect(text).toMatch(/`validateSubmitRequest\(\)`/);
    expect(text).toMatch(/`ignoreUnknownFields: false`/);
  });

  it('records the protovalidate measurement behind the hand-written validator', () => {
    const text = section().replace(/\s+/g, ' ');
    expect(text).toMatch(/protovalidate/);
    expect(text).toMatch(/15,273 bytes with gzip -9/);
  });

  it('lists report.proto and the report goldens in the layout', () => {
    expect(readme).toMatch(/proto\/coordinator\/v1\/report\.proto +ReportService\.Submit/);
    expect(readme).toMatch(/golden\/report-vectors\.json/);
    expect(readme).toMatch(/golden\/report-canaries\.json/);
    expect(readme).toMatch(/src\/report\.ts/);
  });
});

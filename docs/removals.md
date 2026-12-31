# Automatic community moderation

EpixNet handles community votes as part of normal directory synchronization. Each peer verifies signatures and xIDs before accepting a decision. Once it sees at least 10 removal votes and at least 75% support among the votes cast on the address, it drops the address and associated metadata from its active index. The signed ballots use the address digest. No publisher action is required for these decisions. A peer that is offline or missing votes may still have an older view.

## Changing the voting setting

The signed root enables voting by default. Turning voting off sets `settings.communityIndex.moderation` to `false`. Turning voting back on removes that field. Existing community removals and manual blocks still apply while voting is off.

The toolbar shows the current setting to every visitor. If `communityIndexList` omits `moderation`, voting defaults to on. If it omits `canSetModeration`, the status is read-only. A directory with voting disabled requires a node that recognizes the setting.

The owner needs the directory signing key on the local node. No linked xID is required to change the setting. After confirmation, the directory sends `communityIndexSetModeration` with the new `enabled` value and the previous `expected` value. If the setting has changed elsewhere, review the refreshed status before trying again.

After signing, the directory calls `sitePublish` for `content.json` with `sign` set to `false`. If publication cannot be confirmed, the owner sees a local save notice. Publish the signed root again when peers are available. Other peers may still show the previous setting until they receive the update.

## One-time migration

1. Upgrade participating nodes to an EpixNet release with `communityIndexList`, `communityIndexPut` and `communityIndexVote`. An older node cannot serve this directory.
2. Stage a clean copy of this release. Keep the matching manual `removals.json` and `settings.removals` checkpoint from the latest signed release. Keep all original data and backups outside the release. Do not copy old `data/`, `data-default/`, user manifests, SQL files, caches, logs or packages into it. No old user file or database is an input to the new index.
3. Check `settings.communityIndex` in `content.json`. This release uses version 1 with `submissions` set to `xid`, `minimum` set to 10 and `percent` set to 75. If adopting a registry with existing removals, run `node scripts/removals.cjs sync-blocks`. This copies only active address digests to `settings.communityIndex.blocked`. Run `node scripts/removals.cjs verify`. It checks that the registry and block list agree.
4. Have the Xite publisher rebuild the bundles, sign the root and publish the release once. Check the new package on a fresh node. It must include `js/utils/CommunityIndex.js` and `removals.json` with no feed, user manifests, tests, developer scripts or legacy database. The checked-in signatures and bundle metadata predate this release.
5. Ask contributors to resubmit active listings and claims with their linked xIDs. Old reports and vouches are not signed community votes. Earlier weighted delistings without an adopted manual removal have no durable native decision. Review any such cases before enabling submissions.

The current index enforces removals on records keyed to that address. It cannot erase earlier releases, peer copies, downloads or third-party references. Someone who already knows an address can compute its key. A copy published at a different address is a separate target.

## Optional manual registry

The manual registry publishes hashed target commitments and bounded decisions. A signed checkpoint authenticates the complete snapshot. This is a separate way to carry forward existing moderation decisions. `apply` also updates the signed policy's blocked digests. A manual reinstatement allows a fresh submission only if no automatic community removal applies.

Run these commands from the source checkout as needed.

```sh
node scripts/removals.cjs init
node scripts/removals.cjs verify
node scripts/removals.cjs apply /absolute/private/decisions.json
```

`init` is only for a new registry. It refuses existing configuration or an existing snapshot. It creates `removals.json` and pins its checkpoint in `content.json` under `settings.removals`. The policy ID is `epix-xite-removal-v1`. The issuing authority is the application's canonical Epix address. The initial sequence is 1. `expiresAt: 0` explicitly disables a time deadline. Sequence checks still apply. A finite expiry requires a deliberate owner-managed renewal process. This publisher refuses an expired current checkpoint.

`verify` checks the complete local snapshot against the locally pinned checkpoint. The node authenticates that manifest when distributing the signed application.

Keep the private decision file outside the checkout and outside every published Xite. The publisher rejects files inside its own repository, including symlink routes. It never copies this input into the application. Replace the placeholder below with a verified address.

```json
[
 {"address":"CANONICAL_EPIX_ADDRESS","action":"remove","reasonCode":"malware"}
]
```

Allowed removal reasons are `malware`, `abuse`, `scam`, and `policy`. No free-text notes, evidence, titles, links, or additional fields are accepted. To reverse an existing decision, use the same address with `"action":"reinstate"` and `"reasonCode":"reinstated"`. Unknown targets cannot be reinstated. Repeated decisions increment the target revision and create a new opaque decision ID. Every prior target remains in the complete snapshot with its latest decision. Do not delete a target to reinstate it.

Resolve aliases and names through the application or node before preparing input, and use the verified canonical address. The publisher does not resolve names or accept URLs or paths. It checks 43-character Bech32 and 63-character Bech32m Xite addresses and normalizes uppercase addresses to lowercase. Legacy Base58Check targets are validated without changing their case. Changing a listing ID or submitting an alias for the same resolved address produces the same address key. A copy under a new address is a different target.

Another application adopting the same policy ID can reissue a hashed decision without receiving the original address.

```json
[
 {"removedKey":"64_LOWERCASE_HEX_CHARACTERS","subjectKind":"address","action":"remove","reasonCode":"malware"}
]
```

Use the actual 64-character commitment in place of the placeholder. Hashed imports must use the same policy ID and key construction as their source. The publisher cannot recover or verify the hidden target from a hash alone. The new decision belongs to the receiving application's authority and receives its own ID and revision. Importing another application's checkpoint does not transfer its authority. The publisher accepts only `address` scope because that is what the current applications enforce. The codec distinguishes `item` and `content` keys for future integrations, but this publisher currently rejects those scopes.

Back up the matching public snapshot and manifest before an update. `apply` verifies the current pair, validates the complete batch, rejects duplicate targets, increments the sequence, and writes the new snapshot before the manifest. Each write uses an atomic rename. A failure between writes leaves a checkpoint mismatch, so readers cannot treat the incomplete update as proof that a target is allowed. Restore the matching previous pair from the backup before retrying. A temporary `.removals-publisher.lock` prevents concurrent updates. If a crashed process leaves it behind, confirm that no publisher is running before removing it.

The output is source metadata. **The owner must sign and publish through the application or node before deployment.** Signing must regenerate the manifest's file hashes, bundles where applicable, and signatures. This script never updates those fields or fabricates a signature. Source changes and ordinary pull requests can contain stale signatures until the authorized owner signs the release. Verify the signed release through a fresh node before distribution.

Clients require the complete verified snapshot to establish absence. Missing, corrupt, or expired data yields `verification_unavailable`. Known removals remain blocked. Reinstate with a newer authorized decision. A reversal for one target or policy does not override another applicable removal. Applications must preserve their accepted sequence/root across reloads and retain known removals during outages.

The application caches the complete accepted hashed snapshot together with its sequence and root in origin-local application storage. Reloads restore those decisions before checking the currently signed checkpoint, including known removals whose previous checkpoint expired. Clearing local application data loses that device's rollback and decision-history floor. A fresh installation knows only the currently authenticated snapshot.

The saved floor uses the application's existing whole-object local storage. A stale preference save from another tab can overwrite newer persisted state, so it is not a cross-tab or cross-device transparency guarantee. The active client still retains its in-memory floor. Publish registry updates with the owner tool, which preserves prior targets and requires explicit reinstatement independently of the client cache.

# Epix Sites

Search and discover Xites on [EpixNet](https://epixnet.io). The directory uses EpixNet's community index for signed listings, ownership claims and votes. Reading is public. Contributing requires a linked xID.

## Community moderation

Community voting is on by default. Everyone can see its status in the toolbar. On the node with the directory's signing key, the owner can select **Community voting on** or **Community voting off** and confirm the change without an xID.

Turning voting off hides the vote counts and stops new votes to keep or remove listings. Previous removals stay blocked. Submissions, edits, withdrawals, stars, ratings and feedback still work.

When voting is on, open a listing's **⋯** menu to vote to keep it or to remove it for malware, abuse or a scam. Confirm before submitting. Each verified xID gets one public, final vote per Xite address.

EpixNet removes a listing automatically once **at least 10 verified xIDs vote to remove it and at least 75% of votes cast on that address support removal**. For example, 12 remove and 4 keep qualify. 10 remove and 4 keep do not. Editor weights apply to classification and ranking only.

The node drops the target's listings, claims, ratings, stars and feedback from the active index. It keeps the deciding ballots keyed by a digest of the canonical Xite address. A new listing ID, edit or alias cannot restore the same address. The Flagged tab shows a removal key and decision source without a link or title. No background publisher or approval by the index owner is needed.

Dead links and spam affect ranking. General, Mature and Adult ratings affect labels and filters. The adult filter starts enabled. A rating is a community opinion and does not certify safety or content rights. Personal blocks apply on this device.

### Listing a Xite and proving ownership

Paste a 43-character legacy address, a 63-character hybrid address, a Xite URL
or a verified name. The directory stores the full canonical address and
checks the same address against its removal policy.

Choose **I own this xite: claim it** and run the displayed command on the
node that owns the Xite. A legacy Xite uses `siteSignMessage`. A native
hybrid Xite uses `siteSignHybridMessage` with the purpose `epixsites-claim`.
Paste the printed signature or the complete JSON proof into the form.
Keep private keys on the publisher node.

The directory checks both publisher signatures with
[`hybridVerifyPublisher`](https://github.com/EpixZone/EpixNet/pull/888)
for native Xites. The challenge binds the directory, Xite and claimant.
The directory requires a node with the community index API. A failed
verification hides affected listings until the node can check them again.

### Browsing and contributing

Popular shows all categories subject to your language and content filters.
New shows listings from the last 30 days. Selecting a tab clears the current
category and search. A successful submission returns to Popular.

Search covers all dates and categories. Clearing the search restores the
previous tab and category. Language preferences, content filters and local
contributor blocks still apply. Counts show how many results are on screen.
Use Show more to reach the remaining matches.

If saving fails, the form keeps the draft open. Retry with the same xID to update the same entry. A new submission for a different address has its own vote history.

## Data and deployment

The signed root manifest carries the index policy. It contains no user directory, listing feed or SQL schema. EpixNet stores and synchronizes the signed contributions separately.

- `communityIndexList` returns verified entries, vote totals, the voting setting and whether this node can change it.
- `communityIndexSetModeration` signs a change to the voting setting. The directory then calls `sitePublish` to distribute the signed root.
- `communityIndexPut` sets or withdraws an xID's `listing`, `claim`, `star`, `rating` or `feedback` for an address.
- `communityIndexVote` records `keep`, `malware`, `abuse` or `scam`. Ballots have no free-text field.
- A `community_index` event triggers a new read. The browser does not fall back to old user files or SQL when the node cannot verify the index.

The signed manual removal policy is an additional check. A manual reinstatement cannot undo an independent community removal.

See [deployment and manual decisions](docs/removals.md) for the one-time migration. Older user files cannot be imported safely as native signed entries. Contributors must submit active listings again. Existing copies, other Xites, earlier releases and personal caches can still contain removed information. Anyone with a candidate address can check its digest against a removal key.

## Development

The browser client uses vanilla JavaScript, Maquette and EpixFrame. There is no build step. Run the checks with Node.js.

```sh
node --test tests/*.test.cjs
node scripts/removals.cjs verify
```

## License

MIT

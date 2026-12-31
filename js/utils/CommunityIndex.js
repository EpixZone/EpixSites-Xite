(function() {
  "use strict";

  // Only the node supplies an entry's verified address, key, xID and clock.
  // The metadata is authored by a user and must never override those fields.
  const xid = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?\.epix$/;
  const hash = /^[a-f0-9]{64}$/;
  const voteReasons = ["malware", "abuse", "scam", "keep"];
  const object = value => value && typeof value === "object" && !Array.isArray(value);
  const text = value => typeof value === "string" ? value : "";
  const category = value => Number.isSafeInteger(value) && value > 0 ? value : null;

  function description(value) {
    return {
      title: text(value.title), description: text(value.description),
      category: category(value.category), subcat: text(value.subcat),
      language: text(value.language), tags: text(value.tags),
      rating: ["g", "m", "a"].includes(value.rating) ? value.rating : null
    };
  }

  const optionalBoolean = value => value === undefined || typeof value === "boolean";

  function validate(reply) {
    const policy = Page.site_info?.content?.settings?.communityIndex;
    if (policy?.version !== 1 || reply?.version !== 1 || !Array.isArray(reply.entries) || !object(reply.counts) ||
        !optionalBoolean(reply.moderation) || !optionalBoolean(reply.canSetModeration) ||
        !optionalBoolean(policy.moderation) || (policy.moderation === false && reply.moderation !== false) ||
        !Number.isSafeInteger(reply.minimum) || reply.minimum < 1 || reply.minimum !== policy.minimum ||
        !Number.isSafeInteger(reply.percent) || reply.percent !== policy.percent ||
        reply.percent < 51 || reply.percent > 100) return false;
    return Object.entries(reply.counts).every(([key, value]) => hash.test(key) && object(value) &&
      typeof value.removed === "boolean" && Number.isSafeInteger(value.remove) &&
      Number.isSafeInteger(value.total) && value.remove >= 0 && value.total >= value.remove &&
      (!value.own || voteReasons.includes(value.own)));
  }

  function validEntry(entry) {
    return object(entry) && object(entry.value) && typeof entry.xid === "string" && xid.test(entry.xid) &&
      typeof entry.address === "string" && entry.address.startsWith("epix1") &&
      RemovalRegistry.normalizeAddress(entry.address) === entry.address &&
      SiteRemoval.key(entry.address) === entry.key && Number.isSafeInteger(entry.clock) && entry.clock > 0;
  }

  // Build one coherent view. A claim can change a description, but an
  // address always keeps the same votes across edits and resubmissions.
  function project(reply) {
    if (!validate(reply)) throw new Error("Invalid community index");
    const moderation = reply.moderation !== false;
    SiteRemoval.remember(reply.counts);
    const entries = reply.entries.filter(entry =>
      validEntry(entry) && !reply.counts[entry.key]?.removed && SiteRemoval.check(entry.address).status === "allowed");
    const listings = new Map();
    const claims = [], stars = [], ratings = [], feedback = [];
    for (const {xid, key, address, value, slot, clock} of entries) {
      const fields = description(value);
      if (slot === "claim" && typeof value.owner_sign === "string") {
        claims.push({...fields, target_address: address, claimant_dir: xid,
          owner_sign: value.owner_sign, hidden: value.hidden === 1, date_added: clock});
      }
      if (slot !== "listing" || !fields.title.trim() || !fields.description.trim() ||
          !fields.category || !fields.rating || !fields.language) continue;
      const current = listings.get(key);
      if (current && (current.clock < clock || (current.clock === clock && current.directory <= xid))) continue;
      const date = Number.isSafeInteger(value.date_added) && value.date_added > 0
        ? value.date_added : Math.floor(clock / 1000);
      listings.set(key, {...fields, address, directory: xid, site_id: key, clock, date_added: date,
        ballot: moderation ? reply.counts[key] || {remove: 0, total: 0} : null});
    }
    for (const {xid, key, value, slot} of entries) {
      const row = listings.get(key);
      if (!row) continue;
      const target = {target_dir: row.directory, target_site_id: key};
      if (slot === "star" && value.starred === true) {
        stars.push({site_uri: row.directory + "_" + key, starrer: xid});
      } else if (slot === "rating" && ["g", "m", "a"].includes(value.label)) {
        ratings.push({...target, voter: xid, label: value.label});
      } else if (slot === "feedback" && ["dead", "spam"].includes(value.reason)) {
        feedback.push({...target, author: xid, reason: value.reason});
      }
    }
    return {sites: [...listings.values()], claims, stars, ratings, feedback,
      moderation, canSetModeration: reply.canSetModeration === true};
  }

  window.CommunityIndex = {project, validate, voteReasons};
})();

(function() {

  // The challenge binds the directory, destination, and claiming identity.
  // Legacy publishers return a signature. Native publishers return a JSON
  // packet whose two signing keys are authenticated by the Xite address.
  var PURPOSE = "epixsites-claim";
  var MAX_PROOF = 16384;
  var CHALLENGE_VERSION = "v1";

  class Claim {
    constructor() {
      this.verified = new Map();
      this.pending = new Map();
    }

    isNative(address) {
      return address.length === 63 && RemovalRegistry.normalizeAddress(address) === address;
    }

    challenge(target_address, claimant_dir) {
      return [
        PURPOSE,
        CHALLENGE_VERSION,
        Page.site_info.address,
        target_address,
        claimant_dir
      ].join(":");
    }

    signCommand(address, dir) {
      if (!address || RemovalRegistry.normalizeAddress(address) !== address) return "";
      var command = this.isNative(address)
        ? "siteSignHybridMessage " + address + " " + PURPOSE
        : "siteSignMessage " + address;
      var message = this.challenge(address, dir).replace(/'/g, "'\\''");
      return "epix-server " + command + " '" + message + "'";
    }

    verify(address, dir, signature, cb) {
      if (!dir || !Page.site_info.address || typeof signature !== "string" ||
          !signature || signature.length > MAX_PROOF || !address ||
          RemovalRegistry.normalizeAddress(address) !== address) return cb(false);
      var message = this.challenge(address, dir);
      if (!this.isNative(address)) {
        return Page.cmd("ecdsaVerify", [message, address, signature], cb);
      }
      var packet;
      try { packet = JSON.parse(signature); } catch (_) { return cb(false); }
      if (!packet || !packet.proof) return cb(false);
      // Only the proof comes from the untrusted record. The node requires
      // role publisher for this exact address. Never fall back to ECDSA.
      return Page.cmd("hybridVerifyPublisher", {
        address: address, purpose: PURPOSE, message: message, proof: packet.proof
      }, cb);
    }

    // A valid proof copied to another directory must not inherit its verdict.
    cacheKey(row) {
      if (typeof row.owner_sign !== "string" || row.owner_sign.length > MAX_PROOF) return null;
      return JSON.stringify([Page.site_info.address, row.target_address, row.claimant_dir, row.owner_sign]);
    }

    isVerified(row) {
      return this.verified.get(this.cacheKey(row)) === true;
    }

    // The directory has abandoned this batch. Release its waiters without
    // reporting completion or changing any confirmed verification result.
    cancelPending() {
      for (const callbacks of this.pending.values()) callbacks.length = 0;
      this.pending.clear();
    }

    verifyRow(row, done) {
      var key = this.cacheKey(row);
      if (!key || this.verified.has(key)) return done();
      if (this.pending.has(key)) {
        this.pending.get(key).push(done);
        return;
      }
      const callbacks = [done];
      this.pending.set(key, callbacks);
      this.verify(row.target_address, row.claimant_dir, row.owner_sign, (ok) => {
        // A reconnect can issue another request for exactly the same proof.
        if (this.pending.get(key) !== callbacks) return;
        if (typeof ok === "boolean") this.verified.set(key, ok);
        this.pending.delete(key);
        callbacks.forEach(callback => callback());
      });
    }

    verifyAll(rows, cb) {
      const active = new Set(rows.map(row => this.cacheKey(row)));
      for (const key of this.verified.keys()) if (!active.has(key)) this.verified.delete(key);
      var left = rows.length;
      if (!left) return cb();
      rows.forEach(row => this.verifyRow(row, () => {
        if (--left === 0) cb();
      }));
    }

    // The winning claim per address: verified only, latest clock wins, which
    // is what lets an owner move the claim to a new identity or hand the xite
    // over to a new key holder.
    resolve(rows) {
      var by_address = {};
      for (var i = 0; i < rows.length; i++) {
        var row = rows[i];
        if (!this.isVerified(row)) continue;
        var address = row.target_address;
        var current = by_address[address];
        if (!current || (row.date_added || 0) > (current.date_added || 0)) {
          by_address[address] = row;
        }
      }
      return by_address;
    }

    // Apply the owner's authoritative description to a listing row.
    //
    // Descriptive fields only. The safety rating is deliberately NOT the
    // owner's to lower: a claim can make a listing STRICTER than its
    // submitter declared, never softer, so claiming a xite can never be used
    // to shed a Mature or Adult label.
    apply(row, claim) {
      row.claimed_by = claim.claimant_dir;
      row.claim_date = claim.date_added;
      // Withdrawal by the owner. Keyed on the address, so it also covers a
      // listing someone re-submits later. It hides, it never erases: a
      // listing carrying reports stays in the Flagged view (see
      // SiteLists.isBrowsable), or hiding would be a way to shed them.
      row.owner_hidden = claim.hidden === 1 || claim.hidden === true;
      if (claim.title) row.title = claim.title;
      if (claim.description) row.description = claim.description;
      if (claim.category !== undefined && claim.category !== null && claim.category !== "") {
        row.category = parseInt(claim.category);
      }
      if (claim.subcat) row.subcat = claim.subcat;
      if (claim.language) row.language = claim.language;
      if (claim.tags !== undefined && claim.tags !== null) row.tags = claim.tags;
      if (Trust.sevRank(claim.rating) > Trust.sevRank(row.rating)) {
        row.rating = claim.rating;
      }
      return row;
    }
  }

  window.Claim = new Claim();

})();

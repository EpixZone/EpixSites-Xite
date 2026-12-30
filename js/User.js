(function() {

  // Bump when COMMUNITY-RULES.md changes; contributors accept each version once.
  var COMMUNITY_RULES_VERSION = "2026-12-30";

  class User {
    constructor(auth_address) {
      this.applyDirectory({});
      this.certSelect = this.certSelect.bind(this);
      this.resolveXid = this.resolveXid.bind(this);
      if (auth_address) {
        this.setAuthAddress(auth_address);
      }
    }

    setAuthAddress(auth_address) {
      this.auth_address = auth_address;
      this.applyDirectory({});
    }

    // Project the current identity's actions from the same snapshot as
    // the directory. No separate reads can race a change of identity.
    applyDirectory({stars = [], ratings = [], feedback = [], claims = []}) {
      this.starred = {};
      this.my_ratings = {};
      this.my_feedback = {};
      this.my_claims = {};
      const directory = this.getUserDirectory();
      if (!directory) return;
      for (const row of stars) {
        if (row.starrer === directory && row.site_uri) this.starred[row.site_uri] = true;
      }
      for (const row of ratings) {
        if (row.voter === directory && row.target_dir) this.my_ratings[row.target_dir + "_" + row.target_site_id] = row.label;
      }
      for (const row of claims) {
        if (row.claimant_dir === directory && row.target_address) this.my_claims[row.target_address] = true;
      }
      for (const row of feedback) {
        if (row.author !== directory || !row.target_dir) continue;
        this.my_feedback[row.target_dir + "_" + row.target_site_id] = row.reason;
      }
    }

    getUserDirectory() {
      return typeof Page !== "undefined" && Page?.site_info?.xid_directory || null;
    }

    certSelect(cb) {
      if (this.selecting) return false;
      this.selecting = true;
      Page.cmd("certXid", {}, (res) => {
        if (res !== "ok") {
          this.selecting = false;
          return;
        }
        // Selecting "None" also returns ok. Resume only after the node
        // confirms the active xId and the page is using that identity.
        Page.cmd("siteInfo", {}, (info) => {
          this.selecting = false;
          if (!info || info.error) return;
          Page.setSiteInfo(info);
          if (info.auth_address !== this.auth_address) this.setAuthAddress(info.auth_address);
          if (info.cert_user_id && typeof cb === "function") cb(res);
        });
      });
      return false;
    }

    resolveXid(address, cb) {
      Page.cmd("xidResolve", {"address": address}, (res) => {
        if (typeof cb === "function") cb(res);
      });
    }

    ensureCommunityRules(cb) {
      Page.on_local_storage.then(() => {
        var version = COMMUNITY_RULES_VERSION;
        if (Page.local_storage.community_rules_version === version) { cb(true); return; }
        var rules = _("Before contributing: do not post or link to child sexual exploitation, non-consensual intimate material, harassment, threats, scams, malware, private personal information, or material you do not have permission to share. Follow applicable law and respect other people's rights. Listings and reports are public, signed, and may remain on other peers after removal. Votes to keep or remove a listing are public and final. Moderators may remove abusive listings. Blocking affects this device. By choosing Agree, you accept these community rules.");
        Page.cmd("wrapperConfirm", [rules, [_("Agree"), _("Cancel")]], (answer) => {
          if (answer !== 1) { cb(false); return; }
          Page.local_storage.community_rules_version = version;
          Page.saveLocalStorage(() => cb(true));
        });
      });
    }

    // EpixNet signs and replicates these operations. No addresses, claims
    // or report text are written into Xite files or a fallback database.
    write(address, command, params, cb) {
      const done = typeof cb === "function" ? cb : () => {};
      const voter = this.getUserDirectory();
      const signer = Page.site_info?.auth_address;
      const active = () => (command !== "communityIndexVote" || Page.site_lists.votingEnabled) &&
        voter && voter === this.getUserDirectory() &&
        signer === Page.site_info?.auth_address && Page.site_info.cert_user_id;
      if (!active()) return done({error: "Select an xID."});
      const submit = accepted => {
        if (!accepted || !active()) return done({cancelled: true});
        SiteRemoval.guard(address, decision => {
          if (!active()) return done({cancelled: true});
          if (decision.status !== "allowed" || !decision.canonicalAddress) {
            SiteRemoval.notify(decision);
            return done({notified: true});
          }
          Page.cmd(command, {address: decision.canonicalAddress, ...params}, result => {
            Page.site_lists.scheduleUpdate();
            done(result === "ok" && active() ? "ok" : null);
          });
        });
      };
      if (params.value === null || Page.local_storage?.community_rules_version === COMMUNITY_RULES_VERSION) {
        submit(true);
      } else {
        this.ensureCommunityRules(submit);
      }
    }

    put(address, slot, value, cb) {
      this.write(address, "communityIndexPut", {slot, value}, cb);
    }

    vote(address, reason, cb) {
      if (!Page.site_lists.votingEnabled || !CommunityIndex.voteReasons.includes(reason)) return cb(null);
      this.write(address, "communityIndexVote", {reason}, cb);
    }

    claim(address, owner_sign, fields, cb) {
      this.put(address, "claim", {...fields, owner_sign}, cb);
    }

    releaseClaim(address, cb) {
      this.put(address, "claim", null, cb);
    }
  }

  Object.assign(User.prototype, LogMixin);
  User.COMMUNITY_RULES_VERSION = COMMUNITY_RULES_VERSION;
  window.User = User;

})();

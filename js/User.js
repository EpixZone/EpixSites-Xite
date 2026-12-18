(function() {

  // Bump when COMMUNITY-RULES.md changes; contributors accept each version once.
  var COMMUNITY_RULES_VERSION = "2026-09-16";

  class User {
    constructor(auth_address, directory) {
      this.starred = {};
      this.my_ratings = {};   // uri -> label
      this.my_reports = {};   // uri -> reason
      this.my_vouches = {};   // uri -> true
      this.my_claims = {};    // target_address -> true
      this.directory_override = directory || null;
      this.certSelect = this.certSelect.bind(this);
      this.resolveXid = this.resolveXid.bind(this);
      this.onSiteInfo = this.onSiteInfo.bind(this);
      if (auth_address) {
        this.setAuthAddress(auth_address);
      }
    }

    setAuthAddress(auth_address) {
      this.auth_address = auth_address;
      if (Page.site_info.auth_address === auth_address) {
        this.updateMine();
      }
    }

    // Load everything this user has standing on: stars, classification votes,
    // reports, and vouches, so the UI can render own-state instantly.
    updateMine(cb) {
      this.starred = {};
      this.my_ratings = {};
      this.my_reports = {};
      this.my_vouches = {};
      this.my_claims = {};
      var user_dir = "" + this.getUserDirectory();
      var pending = 4;
      var done = () => {
        pending--;
        if (pending === 0) {
          if (typeof cb === "function") cb();
          Page.projector.scheduleRender();
        }
      };
      Page.cmd("dbQuery", ["SELECT site_star.* FROM json LEFT JOIN site_star USING (json_id) WHERE ?", {directory: user_dir}], (res) => {
        for (var i = 0; i < res.length; i++) {
          if (res[i]["site_uri"]) this.starred[res[i]["site_uri"]] = true;
        }
        done();
      });
      Page.cmd("dbQuery", ["SELECT site_rating.* FROM json LEFT JOIN site_rating USING (json_id) WHERE ?", {directory: user_dir}], (res) => {
        for (var i = 0; i < res.length; i++) {
          var row = res[i];
          if (row["target_dir"]) this.my_ratings[row["target_dir"] + "_" + row["target_site_id"]] = row["label"];
        }
        done();
      });
      Page.cmd("dbQuery", ["SELECT site_claim.* FROM json LEFT JOIN site_claim USING (json_id) WHERE ?", {directory: user_dir}], (res) => {
        for (var i = 0; i < res.length; i++) {
          if (res[i]["target_address"]) this.my_claims[res[i]["target_address"]] = true;
        }
        done();
      });
      Page.cmd("dbQuery", ["SELECT site_report.* FROM json LEFT JOIN site_report USING (json_id) WHERE ?", {directory: user_dir}], (res) => {
        for (var i = 0; i < res.length; i++) {
          var row = res[i];
          if (!row["target_dir"]) continue;
          var uri = row["target_dir"] + "_" + row["target_site_id"];
          if (row["kind"] === "vouch") {
            this.my_vouches[uri] = true;
          } else {
            this.my_reports[uri] = row["reason"];
          }
        }
        done();
      });
    }

    getUserDirectory() {
      if (this.directory_override) {
        return this.directory_override;
      }
      if (Page.site_info && Page.site_info.xid_directory) {
        return Page.site_info.xid_directory;
      }
      return this.auth_address;
    }

    getPath() {
      return "data/users/" + this.getUserDirectory();
    }

    isEditor() {
      return Trust.isEditor(this.getUserDirectory());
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

    onSiteInfo(site_info) {
      if (site_info.event && site_info.event[0] === "cert_changed") {
        this.setAuthAddress(site_info.auth_address);
        Page.projector.scheduleRender();
      }
    }

    // ---- Signed-CRDT merge files ------------------------------------------
    //
    // Each collection lives in its OWN merge file under the user's directory:
    //   sites.json    - submitted site rows        -> site table
    //   stars.json    - star toggles               -> site_star table
    //   ratings.json  - classification votes       -> site_rating table
    //   reports.json  - reports and vouches        -> site_report table
    // A record is signed by the node (recordSign fills author + post_id + sign)
    // and UNION-merged into the on-disk set, so a write can never overwrite
    // another record. Deletes are signed tombstones, edits/re-toggles are new
    // versions of the same (author, key). The node folds every version to its
    // live winners for the DB, so reads stay unchanged.

    mergeCollections() {
      return ["sites", "stars", "ratings", "reports", "claims"];
    }

    // A 128-bit random nonce (hex): part of every record's signed payload.
    randNonce() {
      var a = new Uint8Array(16);
      (window.crypto || window.msCrypto).getRandomValues(a);
      return Array.from(a).map((b) => b.toString(16).padStart(2, "0")).join("");
    }

    // Read a collection's merge file (all signed record versions).
    getRecords(collection, cb) {
      Page.cmd("fileGet", [this.getPath() + "/" + collection + ".json", false], (data) => {
        if (data == null) return cb({"record_format": "epix-orset-1", "post": []});
        var container;
        try { container = JSON.parse(data); } catch (_) { return cb(null); }
        cb(container && Array.isArray(container.post) ? container : null);
      });
    }

    // Make sure EVERY declared merge file exists on disk (empty if new) BEFORE a
    // publish declares them. The node's sign-time auto-declare fills the
    // content.json files_merged map only while it is still absent, so a merge
    // file first seen in a later publish would never get declared - it would be
    // signed as a hashed last-writer-wins file instead. Creating all of them up
    // front makes the first declaration cover every collection.
    ensureCollections(cb) {
      var directory = this.getPath();
      var pending = this.mergeCollections().slice();
      var next = () => {
        if (!pending.length) {
          if (typeof cb === "function") cb();
          return;
        }
        var path = directory + "/" + pending.shift() + ".json";
        Page.cmd("fileGet", [path, false], (data) => {
          if (data && data.error) return cb(false);
          if (data != null) {
            next();
          } else {
            var empty = {"record_format": "epix-orset-1", "post": []};
            Page.cmd("fileWrite", [path, Text.fileEncode(empty)], res => res === "ok" ? next() : cb(false));
          }
        });
      };
      next();
    }

    // Write ONE signed record to <collection>.json and publish. The node
    // union-merges the record into the on-disk set (never overwriting other
    // records) and signs+bumps content.json, which propagates to peers.
    saveRecord(collection, record, cb) {
      var target = SiteRemoval.target(collection, record);
      var decision = target !== null ? SiteRemoval.check(target) : {status: "allowed"};
      if (decision.status !== "allowed") {
        SiteRemoval.notify(decision);
        if (cb) cb({error: SiteRemoval.message(decision), notified: true});
        return;
      }
      var container = {"record_format": "epix-orset-1", "post": [record]};
      var path = this.getPath();
      Page.cmd("fileWrite", [path + "/" + collection + ".json", Text.fileEncode(container)], (res_write) => {
        if (res_write !== "ok") { if (cb) cb(null); return; }
        // The record already exists locally. Keep the original completion
        // callback, and retry only publishing, never signing a second listing.
        var unconfirmed = (error) => {
          if (cb) cb({error: error || _("Saved locally. Publication is unconfirmed."), retryPublish: publish});
        };
        var ready = false;
        var publish = () => {
          if (this.getPath() !== path) return unconfirmed(_("Switch back to the original xId to retry."));
          if (!ready) {
            return this.ensureCollections((ok) => {
              if (ok === false) return unconfirmed();
              ready = true;
              publish();
            });
          }
          var current = target !== null ? SiteRemoval.check(target) : {status: "allowed"};
          if (current.status !== "allowed") return unconfirmed(SiteRemoval.message(current));
          Page.cmd("sitePublish", {"inner_path": path + "/content.json"}, (res_pub) => {
            if (res_pub !== "ok") return unconfirmed();
            if (cb) cb("ok");
          });
        };
        publish();
      });
    }

    ensureCommunityRules(cb) {
      Page.on_local_storage.then(() => {
        var version = COMMUNITY_RULES_VERSION;
        if (Page.local_storage.community_rules_version === version) { cb(true); return; }
        var rules = _("Before contributing: do not post or link to child sexual exploitation, non-consensual intimate material, harassment, threats, scams, malware, private personal information, or material you do not have permission to share. Follow applicable law and respect other people's rights. Listings and reports are public, signed, and may remain on other peers after removal. Do not include sensitive information in public reports. Moderators may remove abusive listings. Blocking affects this device. By choosing Agree, you accept these community rules.");
        Page.cmd("wrapperConfirm", [rules, [_("Agree"), _("Cancel")]], (answer) => {
          if (answer !== 1) { cb(false); return; }
          Page.local_storage.community_rules_version = version;
          Page.saveLocalStorage(() => cb(true));
        });
      });
    }

    // Build + sign a version of a keyed record and save it. Handles create,
    // edit, and delete uniformly: it reads the collection, carries the immutable
    // origin (nonce/date_added) of any prior version of this `key` forward, and
    // derives clock/supersedes so the merge orders this version after everything
    // this device has seen. The node derives a STABLE per-(author, key) post_id,
    // so an edit or re-toggle SUPERSEDES the prior record instead of adding one.
    editRecord(collection, key, fields, deleted, cb) {
      if (cb == null) cb = null;
      if (!deleted && (!Page.local_storage || Page.local_storage.community_rules_version !== COMMUNITY_RULES_VERSION)) {
        this.ensureCommunityRules((accepted) => {
          if (accepted) this.editRecord(collection, key, fields, deleted, cb);
          else if (cb) cb({cancelled: true, error: "Community rules were not accepted"});
        });
        return;
      }
      var target = SiteRemoval.target(collection, Object.assign({}, fields, {deleted: deleted === true}));
      var path = this.getPath();
      var proceed = () => this.getRecords(collection, (container) => {
        if (!container || this.getPath() !== path) { if (cb) cb(null); return; }
        var maxClock = 0, orig = null;
        container.post.forEach((r) => {
          if (r.key === key) {
            if (r.clock > maxClock) maxClock = r.clock;
            if (!orig || (r.clock || 0) >= (orig.clock || 0)) orig = r;
          }
        });
        var record = {
          "key": key,
          "nonce": orig && orig.nonce ? orig.nonce : this.randNonce(),
          "clock": Math.max(maxClock + 1, Date.now()),
          "supersedes": maxClock,
          "deleted": deleted === true,
          "date_added": orig ? orig.date_added : Time.timestamp()
        };
        if (deleted !== true) {
          for (var k in fields) {
            if (fields[k] !== undefined) record[k] = fields[k];
          }
        }
        var decision = target !== null ? SiteRemoval.check(target) : {status: "allowed"};
        if (decision.status !== "allowed") {
          SiteRemoval.notify(decision);
          if (cb) cb({error: SiteRemoval.message(decision), notified: true});
          return;
        }
        Page.cmd("recordSign", [record], (signed) => {
          if (!signed || signed.error || this.getPath() !== path) {
            if (cb) cb(null);
            return;
          }
          this.saveRecord(collection, signed, (res) => {
            if (cb) cb(res);
          });
        });
      });
      if (target === null) return proceed();
      SiteRemoval.guard(target, function(decision) {
        if (decision.status === "allowed") {
          if (decision.canonicalAddress && (collection === "sites" || collection === "claims")) {
            target = decision.canonicalAddress;
            fields = Object.assign({}, fields);
            fields[collection === "sites" ? "address" : "target_address"] = target;
          }
          return proceed();
        }
        SiteRemoval.notify(decision);
        if (cb) cb({error: SiteRemoval.message(decision), notified: true});
      });
    }

    // ---- One standing judgment per (user, listing) ------------------------

    // Set or clear this user's classification vote. label null clears.
    rate(target_dir, target_site_id, label, cb) {
      var uri = target_dir + "_" + target_site_id;
      var fields = {"target_dir": target_dir, "target_site_id": target_site_id, "label": label};
      this.editRecord("ratings", "r_" + uri, fields, label == null, (res) => {
        if (res === "ok") {
          if (label == null) {
            delete this.my_ratings[uri];
          } else {
            this.my_ratings[uri] = label;
          }
        }
        if (typeof cb === "function") cb(res);
      });
    }

    // File or update this user's report. reason null withdraws it.
    report(target_dir, target_site_id, reason, note, cb) {
      var uri = target_dir + "_" + target_site_id;
      var fields = {"kind": "report", "target_dir": target_dir, "target_site_id": target_site_id, "reason": reason, "note": note || ""};
      this.editRecord("reports", "report_" + uri, fields, reason == null, (res) => {
        if (res === "ok") {
          if (reason == null) {
            delete this.my_reports[uri];
          } else {
            this.my_reports[uri] = reason;
          }
        }
        if (typeof cb === "function") cb(res);
      });
    }

    // Claim a xite by proving control of its key: `owner_sign` is the xite's
    // own signature over Claim.challenge(). One standing claim per (user,
    // address), so re-claiming supersedes and releasing tombstones.
    claim(target_address, owner_sign, fields, cb) {
      // No claimant_dir in the record: the challenge names the directory, and
      // readers take that directory from json.directory (where the record
      // actually lives). Copying someone else's valid claim into your own dir
      // therefore fails to verify, which is what keeps the unsigned
      // descriptive fields honest.
      var address = ("" + target_address).toLowerCase();
      var record = {
        "target_address": address,
        "owner_sign": owner_sign
      };
      for (var k in fields) {
        if (fields[k] !== undefined) record[k] = fields[k];
      }
      this.editRecord("claims", "claim_" + address, record, false, (res) => {
        if (res === "ok") this.my_claims[address] = true;
        if (typeof cb === "function") cb(res);
      });
    }

    releaseClaim(target_address, cb) {
      var address = ("" + target_address).toLowerCase();
      this.editRecord("claims", "claim_" + address, {}, true, (res) => {
        if (res === "ok") delete this.my_claims[address];
        if (typeof cb === "function") cb(res);
      });
    }

    // Vouch: the counter-report. vouching false withdraws it.
    vouch(target_dir, target_site_id, vouching, cb) {
      var uri = target_dir + "_" + target_site_id;
      var fields = {"kind": "vouch", "target_dir": target_dir, "target_site_id": target_site_id, "reason": "", "note": ""};
      this.editRecord("reports", "vouch_" + uri, fields, !vouching, (res) => {
        if (res === "ok") {
          if (vouching) {
            this.my_vouches[uri] = true;
          } else {
            delete this.my_vouches[uri];
          }
        }
        if (typeof cb === "function") cb(res);
      });
    }

    // ---- Editor moderation ------------------------------------------------
    //
    // An editor listed in the users include's permission_rules "signers" is an
    // authorized signer of EVERY user directory, so the node accepts a signed
    // moderation tombstone written into the target user's own merge file and a
    // publish of the target's content.json (the EpixTalk production pattern).
    // Used only to hard-remove material that abuses or exploits a person;
    // ordinary bad listings are
    // handled by the report thresholds.
    moderateDelete(target_dir, site_id, cb) {
      var target = new User(null, target_dir);
      target.getRecords("sites", (container) => {
        if (!container) { if (cb) cb(null); return; }
        var maxClock = 0, orig = null;
        container.post.forEach((r) => {
          if (r.key === "site_" + site_id) {
            if (r.clock > maxClock) maxClock = r.clock;
            if (!orig || (r.clock || 0) >= (orig.clock || 0)) orig = r;
          }
        });
        if (!orig) {
          if (typeof cb === "function") cb({"error": "Record not found"});
          return;
        }
        if (orig.post_id == null) {
          // Without the original post_id the node would derive a keyed id from
          // the MODERATOR's author: a silent no-op tombstone.
          if (typeof cb === "function") cb({"error": "Record has no post_id yet, try again after it syncs"});
          return;
        }
        var record = {
          "post_id": orig.post_id,
          "key": orig.key,
          "nonce": orig.nonce,
          "clock": Math.max(maxClock + 1, Date.now()),
          "supersedes": maxClock,
          "deleted": true,
          "moderated": true,
          "date_added": orig.date_added
        };
        Page.cmd("recordSign", [record], (signed) => {
          if (!signed || signed.error) {
            if (typeof cb === "function") cb(signed);
            return;
          }
          var container_out = {"record_format": "epix-orset-1", "post": [signed]};
          Page.cmd("fileWrite", [target.getPath() + "/sites.json", Text.fileEncode(container_out)], () => {
            Page.cmd("sitePublish", {"inner_path": target.getPath() + "/content.json"}, (res_pub) => {
              this.log("moderateDelete", target_dir, site_id, res_pub);
              if (typeof cb === "function") cb("ok");
            });
          });
        });
      });
    }
  }

  Object.assign(User.prototype, LogMixin);
  User.COMMUNITY_RULES_VERSION = COMMUNITY_RULES_VERSION;
  window.User = User;

})();

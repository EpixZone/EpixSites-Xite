(function() {

  var RATING_LABELS = [["g", "G"], ["m", "M"], ["a", "A"]];

  class Site {
    constructor(row) {
      this.row = row;
      this.form_edit = null;
      this.menu_actions = new Menu();
      this.show_evidence = false;
      this.getUri = this.getUri.bind(this);
      this.isNew = this.isNew.bind(this);
      this.handleStarClick = this.handleStarClick.bind(this);
      this.handleOpenClick = this.handleOpenClick.bind(this);
      this.handleRateClick = this.handleRateClick.bind(this);
      this.handleActionsClick = this.handleActionsClick.bind(this);
      this.handleEvidenceClick = this.handleEvidenceClick.bind(this);
      this.handleEditClick = this.handleEditClick.bind(this);
      this.saveRow = this.saveRow.bind(this);
      this.deleteRow = this.deleteRow.bind(this);
      this.render = this.render.bind(this);
    }

    getUri() {
      return this.row.directory + "_" + this.row.site_id;
    }

    // Trust info computed by the shared deterministic pass. Always present once
    // SiteLists has loaded; the fallback keeps a render between updates safe.
    getInfo() {
      return Page.site_lists.trust[this.getUri()] || null;
    }

    isNew() {
      var now = Time.timestamp();
      // A client-set timestamp beyond plausible clock skew is untrusted:
      // clamping it forward would keep the chip (and the New tab lead) forever.
      if (this.row.date_added > now + 120) return false;
      return now - this.row.date_added < 60 * 60 * 24;
    }

    isMine() {
      return this.row.directory === Page.user.getUserDirectory();
    }

    requireCert(retry) {
      if (Page.site_info.cert_user_id) return true;
      Page.user.certSelect(() => {
        retry();
      });
      return false;
    }

    handleStarClick() {
      if (!this.requireCert(this.handleStarClick)) return false;

      var uri = this.getUri();
      var starring = !Page.user.starred[uri];

      // Optimistic toggle.
      Page.user.starred[uri] = starring;
      Page.projector.scheduleRender();

      // A star is a live signed record keyed by the starred site uri; an unstar
      // is a signed tombstone of the same key. Union-merged into stars.json, so
      // it can never clobber another star and needs no sync guard.
      Page.user.editRecord("stars", uri, {"site_uri": uri, "value": 1}, !starring, (res) => {
        if (res !== "ok") {
          Page.user.starred[uri] = !starring;
        }
        Page.projector.scheduleRender();
        Page.site_lists.update();
      });
      return false;
    }

    handleRateClick(e) {
      // Capture the label NOW: after the cert dialog the event is dead
      // (currentTarget is nulled once dispatch completes).
      var label = e.currentTarget.attributes["data-label"].value;
      return this.rateLabel(label);
    }

    rateLabel(label) {
      if (!this.requireCert(() => { this.rateLabel(label); })) return false;
      var uri = this.getUri();
      if (this.isMine()) {
        Page.cmd("wrapperNotification", ["info", _("Your submission's declared rating is already your vote. Edit the listing to change it.")]);
        return false;
      }
      var prev = Page.user.my_ratings[uri];
      var next = prev === label ? null : label;
      if (next == null) {  // optimistic
        delete Page.user.my_ratings[uri];
      } else {
        Page.user.my_ratings[uri] = next;
      }
      Page.projector.scheduleRender();
      Page.user.rate(this.row.directory, this.row.site_id, next, (res) => {
        if (res !== "ok") {
          if (prev == null) {  // revert the optimistic toggle
            delete Page.user.my_ratings[uri];
          } else {
            Page.user.my_ratings[uri] = prev;
          }
          Page.projector.scheduleRender();
        }
        Page.site_lists.update();
      });
      return false;
    }

    // Native hrefs can outlive the policy decision that rendered them. Open
    // only through a fresh check, including after a warning confirmation.
    handleOpenClick(e) {
      if (e && e.preventDefault) e.preventDefault();
      var address = this.row.address;
      var open = () => SiteRemoval.guard(address, (decision) => {
        if (decision.status !== "allowed" || !decision.canonicalAddress) {
          SiteRemoval.notify(decision.status === "allowed" ? {status: "verification_unavailable"} : decision);
          return;
        }
        Page.cmd("wrapperOpenWindow", ["/" + decision.canonicalAddress, "_top"]);
      });
      SiteRemoval.guard(address, (decision) => {
        if (decision.status !== "allowed") { SiteRemoval.notify(decision); return; }
        var info = this.getInfo();
        if (info && info.state === "delisted") { SiteRemoval.notify({status: "verification_unavailable"}); return; }
        if (!info || (info.state !== "warned" && !info.sandbox)) { open(); return; }
        var what = info.state === "warned"
          ? _("This Xite has open community reports.")
          : _("This Xite was submitted by an unverified identity.");
        Page.cmd("wrapperConfirm", [what + " " + _("Open it anyway?"), _("Open")], open);
      });
      return false;
    }

    handleActionsClick(e) {
      var decision = SiteRemoval.check(this.row.address);
      if (decision.status !== "allowed") { SiteRemoval.notify(decision); return false; }
      var uri = this.getUri();
      var my_report = Page.user.my_reports[uri];
      var my_vouch = Page.user.my_vouches[uri];
      this.menu_actions.items = [];
      if (!this.isMine()) {
        this.menu_actions.addItem(_("Block this contributor on this device"), () => {
          Page.site_lists.setBlocked(this.row.directory, true);
        });
        if (this.row.claimed_by && this.row.claimed_by !== this.row.directory) {
          this.menu_actions.addItem(_("Block this owner on this device"), () => {
            Page.site_lists.setBlocked(this.row.claimed_by, true);
          });
        }
        this.menu_actions.addItem("---", null);
      }

      if (!this.isMine()) {
        var reasons = Trust.reasons();
        Object.keys(reasons).forEach((reason) => {
          var title = (my_report === reason ? "✓ " : "") + _("Report: {reason}", {reason: reasons[reason]});
          this.menu_actions.addItem(title, () => {
            this.submitReport(reason);
          });
        });
        this.menu_actions.addItem("---", null);
        if (my_report) {
          this.menu_actions.addItem(_("Withdraw my report"), () => {
            this.withCert(() => {
              Page.user.report(this.row.directory, this.row.site_id, null, null, () => Page.site_lists.update());
            });
          });
        }
        if (my_vouch) {
          this.menu_actions.addItem(_("Withdraw my vouch"), () => {
            this.withCert(() => {
              Page.user.vouch(this.row.directory, this.row.site_id, false, () => Page.site_lists.update());
            });
          });
        } else {
          this.menu_actions.addItem(_("Vouch: I checked, it's fine"), () => {
            this.withCert(() => {
              Page.user.vouch(this.row.directory, this.row.site_id, true, () => Page.site_lists.update());
            });
          });
        }
      }
      if (Page.user.isEditor() && !this.isMine()) {
        this.menu_actions.addItem("---", null);
        this.menu_actions.addItem(_("Editor: remove listing"), () => {
          Page.cmd("wrapperConfirm", [_("Remove this listing with a signed moderation tombstone? This is for material that abuses or exploits a person; ordinary bad listings are handled by reports."), _("Remove")], () => {
            Page.user.moderateDelete(this.row.directory, this.row.site_id, () => Page.site_lists.update());
          });
        });
      }
      if (this.isMine()) {
        this.menu_actions.addItem(_("Edit my listing"), () => {
          this.handleEditClick();
        });
      }
      this.menu_actions.addItem("---", null);
      var owner_dir = this.row.claimed_by;
      var is_owner = owner_dir && owner_dir === Page.user.getUserDirectory();
      if (is_owner) {
        this.menu_actions.addItem(_("Manage my xite's listing"), () => {
          this.handleClaimClick();
        });
      } else if (!owner_dir) {
        this.menu_actions.addItem(_("I own this xite: claim it"), () => {
          this.handleClaimClick();
        });
      }
      this.menu_actions.toggle(e.currentTarget);
      return false;
    }

    handleClaimClick() {
      this.withCert(() => {
        SiteRemoval.guard(this.row.address, (decision) => {
          if (decision.status !== "allowed") { SiteRemoval.notify(decision); return; }
          Page.setFormEdit(new ClaimForm(this, decision.canonicalAddress));
        });
      });
      return false;
    }

    withCert(fn) {
      if (Page.site_info.cert_user_id) {
        fn();
      } else {
        Page.user.certSelect(fn);
      }
    }

    submitReport(reason) {
      this.withCert(() => {
        Page.cmd("wrapperPrompt", [_("Add a short note to your {reason} report (optional):", {reason: Trust.reasonName(reason).toLowerCase()})], (note) => {
          if (note === false) return;  // cancelled
          if (note && note.length > 200) note = note.substring(0, 200);
          Page.user.report(this.row.directory, this.row.site_id, reason, note || "", (res) => {
            if (res === "ok") {
              Page.cmd("wrapperNotification", ["done", _("Report filed. It is a public, signed record tied to your xId.")]);
            }
            Page.site_lists.update();
          });
        });
      });
    }

    handleEvidenceClick() {
      this.show_evidence = !this.show_evidence;
      Page.projector.scheduleRender();
      return false;
    }

    saveRow(cb) {
      var decision = SiteRemoval.check(this.row.address);
      if (decision.status !== "allowed") {
        SiteRemoval.notify(decision);
        if (cb) cb({error: SiteRemoval.message(decision)});
        return;
      }
      // An edit is a new signed version of the same site record (same key ->
      // same post_id -> supersedes); it can never touch another submission.
      // Fields come from the form's own data copy, never from this.row: a
      // background update can swap this.row for a fresh DB object mid-edit,
      // which would silently publish pre-edit values.
      var data = this.form_edit ? this.form_edit.data : this.row;
      Page.user.editRecord("sites", "site_" + this.row.site_id, {
        "site_id": this.row.site_id,
        "date_added": this.row.date_added,
        "category": parseInt(data.category),
        "subcat": data.subcat,
        "language": data.language,
        "title": data.title,
        "description": data.description,
        "address": SiteRemoval.clean(data.address),
        "tags": data.tags,
        "rating": data.rating
      }, false, (res) => {
        Page.site_lists.update();
        if (typeof cb === "function") cb(res);
      });
    }

    deleteRow(cb) {
      // A delete is a signed tombstone of this site record, NOT a splice:
      // absence is not deletion on the network.
      Page.user.editRecord("sites", "site_" + this.row.site_id, {}, true, (res) => {
        Page.site_lists.update();
        if (typeof cb === "function") cb(res);
      });
    }

    handleEditClick() {
      if (!this.isMine()) return false;
      var decision = SiteRemoval.check(this.row.address);
      if (decision.status !== "allowed") { SiteRemoval.notify(decision); return false; }
      if (!this.form_edit) {
        this.form_edit = new Form();
        this.form_edit.addField("text", "address", _("Address"), {placeholder: _("e.g. epix1abc123..."), required: true, validate: this.form_edit.shouldBeZite});
        this.form_edit.addField("text", "title", _("Title"), {placeholder: _("e.g. Epix Blog"), required: true});
        this.form_edit.addField("text", "description", _("Description"), {placeholder: _("What is this xite about?"), required: true});
        this.form_edit.addField("radio", "category", _("Category"), {required: true, values: Page.translatedCategories()});
        this.form_edit.addField("radio", "language", _("Language"), {required: true, values: Page.languages, classes: {"radiogroup-lang": true}});
        this.form_edit.addField("radio", "rating", _("Content rating"), {required: true, values: [["g", _("General")], ["m", _("Mature")], ["a", _("Adult")]]});
        this.form_edit.addField("text", "tags", _("Tags"), {placeholder: _("up to 5, comma separated"), required: false});
      }
      if (!this.row.rating) this.row.rating = "g";
      this.form_edit.removalTarget = this.row.address;
      this.form_edit.setData(Object.assign({}, this.row));
      this.form_edit.saveRow = this.saveRow;
      this.form_edit.deleteRow = this.deleteRow;
      Page.setFormEdit(this.form_edit);
      return false;
    }

    renderChips(info) {
      var chips = [];
      if (info) {
        if (info.severity !== "g") {
          chips.push(h("span.chip.chip-rating.chip-" + info.severity, {key: "sev", title: _("{label} content", {label: Trust.labelName(info.severity)})}, Trust.labelName(info.severity)));
        }
        if (info.state === "delisted") {
          chips.push(h("span.chip.chip-state.chip-delisted", {key: "state"}, _("Delisted")));
        } else if (info.state === "warned") {
          chips.push(h("span.chip.chip-state.chip-warned", {key: "state"}, _("Reported")));
        } else if (info.state === "mislabeled") {
          chips.push(h("span.chip.chip-state.chip-mislabeled", {key: "state", title: _("The community rates this stricter than its submitter declared")}, _("Mislabeled")));
        } else if (info.state === "verified") {
          chips.push(h("span.chip.chip-state.chip-verified", {key: "state", title: _("Community content rating; not a safety or rights review")}, "✓"));
        }
        if (info.caution) {
          chips.push(h("span.chip.chip-caution", {key: "caution", title: _("This xite has an open report")}, "!"));
        }
      }
      if (this.row.claimed_by) {
        chips.push(h("span.chip.chip-owned", {key: "owned",
          title: _("The holder of this xite's key claimed this listing ({owner})", {owner: this.row.claimed_by})}, _("Owner")));
      }
      if (this.row.owner_hidden) {
        chips.push(h("span.chip.chip-withdrawn", {key: "withdrawn",
          title: _("The owner withdrew this xite from the directory. It stays here because it carries open reports.")}, _("Withdrawn")));
      }
      if (this.isNew()) {
        chips.push(h("span.chip.chip-new", {key: "new"}, _("New")));
      }
      return chips;
    }

    renderEvidence(info) {
      if (!this.show_evidence || !info) return null;
      var votes = info.votes;
      var vote_rows = [["g", votes.g], ["m", votes.m], ["a", votes.a]];
      var max_w = Math.max(votes.g, votes.m, votes.a, 1);
      return h("div.evidence", {key: "evidence", enterAnimation: Animation.slideDown, exitAnimation: Animation.slideUp}, [
        h("div.evidence-section", [
          h("div.evidence-title", _("Community rating (weighted)")),
          vote_rows.map(function(vr) {
            return h("div.evidence-vote", {key: vr[0]}, [
              h("span.evidence-vote-label", Trust.labelName(vr[0])),
              h("span.evidence-vote-bar", h("span.evidence-vote-fill.fill-" + vr[0], {styles: {width: Math.round(vr[1] / max_w * 100) + "%"}})),
              h("span.evidence-vote-num", "" + Math.round(vr[1] * 10) / 10)
            ]);
          }),
          info.settled ? null : h("div.evidence-note", _("Not settled yet: needs more votes from established users."))
        ]),
        info.evidence.reports.length ? h("div.evidence-section", [
          h("div.evidence-title", _("Reports")),
          info.evidence.reports.map(function(r, i) {
            return h("div.evidence-report", {key: "r" + i}, [
              h("span.evidence-reason", Trust.reasonName(r.reason)),
              h("span.evidence-author", " " + _("by {who}", {who: Text.formatUsername(r.author)})),
              r.note ? h("div.evidence-note", "“" + r.note + "”") : null
            ]);
          })
        ]) : null,
        info.evidence.vouches.length ? h("div.evidence-section", [
          h("div.evidence-title", _("Vouches")),
          info.evidence.vouches.map(function(v, i) {
            return h("span.evidence-vouch", {key: "v" + i}, Text.formatUsername(v.author));
          })
        ]) : null
      ]);
    }

    render() {
      var info = this.getInfo();
      var decision = SiteRemoval.check(this.row.address);
      if (decision.status !== "allowed" || (info && info.state === "delisted")) {
        return SiteRemoval.render(decision);
      }
      var uri = this.getUri();
      var my_rating = Page.user.my_ratings[uri];
      var starred = Page.user.starred[uri];
      var untrusted_submitter = info ? info.submitter_w <= 0 : false;
      var state = info ? info.state : "unverified";
      var blur = Page.site_lists.hide_adult && (state === "warned" || state === "delisted");

      var star_count = info ? info.star_count : (this.row.star || 0);

      // No enter/exit animations on cards: a tab switch replaces most of the
      // visible set, and a hundred concurrent height animations (each forcing
      // reflows) is what made view changes feel slow at directory scale.
      return h("div.site-card", {key: uri,
        classes: {mine: this.isMine(), starred: starred, blur: blur, "state-warned": state === "warned", "state-delisted": state === "delisted", "state-mislabeled": state === "mislabeled"}}, [
        h("div.site-head", [
          h("a.site-title", {href: "#Open", onclick: this.handleOpenClick, onauxclick: this.handleOpenClick, title: _("Open Xite")}, this.row.title),
          h("div.site-chips", {onclick: this.handleEvidenceClick}, this.renderChips(info))
        ]),
        h("div.site-description", this.row.description),
        this.row.tags ? h("div.site-tags", ("" + this.row.tags).split(",").filter(function(t) { return t; }).slice(0, 4).map(function(t) {
          return h("span.site-tag", {key: t}, t);
        })) : null,
        (state === "warned" || state === "delisted") ? h("div.site-banner", [
          h("span.site-banner-text", state === "delisted" ? _("Delisted by community reports") : _("Reported by the community")),
          h("a.site-banner-why", {href: "#Evidence", onclick: this.handleEvidenceClick}, this.show_evidence ? _("hide") : _("why?"))
        ]) : null,
        h("div.site-foot", [
          this.row.claimed_by
            ? h("span.site-by.owned", {title: _("Owner-managed: {owner} proved control of this xite's key. Originally listed by {submitter}", {owner: this.row.claimed_by, submitter: this.row.directory})},
                Text.formatUsername(this.row.claimed_by))
            : h("span.site-by", {classes: {untrusted: untrusted_submitter}, title: _("Listed by {who}", {who: this.row.cert_user_id || this.row.directory})},
                Text.formatUsername(this.row.directory)),
          h("span.site-foot-right", [
            this.row.peers ? h("span.site-peers", {title: _n(this.row.peers, "{n} peer seeding", "{n} peers seeding")}, [h("span.dot-live"), " " + this.row.peers]) : null,
            h("span.rate-group", {role: "group", "aria-label": _("Content rating")}, RATING_LABELS.map((rl) => {
              var label = _("Rate as {rating}", {rating: Trust.labelName(rl[0])});
              return h("button.rate.tip", {key: rl[0], type: "button", "data-label": rl[0], onclick: this.handleRateClick,
                "aria-pressed": String(my_rating === rl[0]), "aria-label": label, "data-tip": label,
                classes: {active: my_rating === rl[0], mine_declared: this.isMine() && this.row.rating === rl[0]}}, rl[1]);
            })),
            h("button.star", {type: "button", onclick: this.handleStarClick, classes: {active: starred},
              "aria-label": _("Star"), "aria-pressed": String(!!starred)}, [
              h("span.icon-star"),
              star_count ? h("span.num", " " + star_count) : null
            ]),
            h("span.actions-wrap", [
              h("button.actions", {type: "button", onclick: this.handleActionsClick,
                "aria-expanded": String(this.menu_actions.visible), "aria-label": _("Report, vouch, or edit"),
                title: _("Report, vouch, or edit")}, "⋯"),
              this.menu_actions.render(".actions-menu")
            ])
          ])
        ]),
        this.renderEvidence(info)
      ]);
    }
  }

  Object.assign(Site.prototype, LogMixin);
  window.Site = Site;

})();

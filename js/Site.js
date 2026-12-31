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

      Page.user.put(this.row.address, "star", starring ? {starred: true} : null, (res) => {
        if (res !== "ok") {
          Page.user.starred[uri] = !starring;
        }
        Page.projector.scheduleRender();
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
      Page.user.put(this.row.address, "rating", next ? {label: next} : null, (res) => {
        if (res !== "ok") {
          if (prev == null) {  // revert the optimistic toggle
            delete Page.user.my_ratings[uri];
          } else {
            Page.user.my_ratings[uri] = prev;
          }
          Page.projector.scheduleRender();
        }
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
        const target = decision.canonicalAddress;
        Page.cmd("communityIndexList", {}, reply => {
          if (CommunityIndex.validate(reply)) {
            SiteRemoval.remember(reply.counts);
            const current = SiteRemoval.check(target);
            if (current.status === "removed") {
              Page.site_lists.scheduleUpdate();
              SiteRemoval.notify(current);
              return;
            }
            const key = SiteRemoval.key(target);
            const listed = reply.entries.some(entry => entry?.slot === "listing" &&
              entry.address === target && entry.key === key);
            if (listed && !reply.counts[key]?.removed && current.status === "allowed") {
              Page.cmd("wrapperOpenWindow", ["/" + target, "_top"]);
              return;
            }
          }
          SiteRemoval.notify({status: "verification_unavailable"});
        });
      });
      SiteRemoval.guard(address, (decision) => {
        if (decision.status !== "allowed") { SiteRemoval.notify(decision); return; }
        var info = this.getInfo();
        if (info && info.state === "delisted") { SiteRemoval.notify({status: "verification_unavailable"}); return; }
        if (!info || (info.state !== "warned" && !info.sandbox)) { open(); return; }
        var what = info.state === "warned"
          ? _("This Xite has open community reports.")
          : _("This Xite was submitted by an unverified identity.");
        Page.cmd("wrapperConfirm", [what + " " + _("Open it anyway?"), _("Open")], answer => {
          if (answer === 1 || answer === true) open();
        });
      });
      return false;
    }

    handleActionsClick(e) {
      var decision = SiteRemoval.check(this.row.address);
      if (decision.status !== "allowed") { SiteRemoval.notify(decision); return false; }
      var uri = this.getUri();
      const feedback = Page.user.my_feedback?.[uri];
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

      if (Page.site_lists.votingEnabled) this.addVoteActions();
      if (!this.isMine()) {
        if (Page.site_lists.votingEnabled) this.menu_actions.addItem("---", null);
        for (const reason of ["dead", "spam"]) {
          const title = (feedback === reason ? "✓ " : "") + _(Trust.reasonName(reason));
          this.menu_actions.addItem(title, () => this.withCert(() => {
            Page.user.put(this.row.address, "feedback", feedback === reason ? null : {reason});
          }));
        }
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

    addVoteActions() {
      const own = this.row.ballot?.own;
      if (own) {
        const choice = own === "keep" ? _("Keep listed") : Trust.reasonName(own);
        this.menu_actions.addItem(() => h("span", _("Your vote: {choice}", {choice})), null);
        return;
      }
      for (const reason of CommunityIndex.voteReasons) {
        const label = reason === "keep" ? _("Vote to keep") : _("Remove for {reason}", {reason: Trust.reasonName(reason)});
        this.menu_actions.addItem(label, () => this.submitVote(reason));
      }
    }

    submitVote(reason) {
      if (!Page.site_lists.votingEnabled) return;
      this.withCert(() => {
        if (!Page.site_lists.votingEnabled) return;
        const voter = Page.user.getUserDirectory();
        const address = this.row.address;
        const label = reason === "keep" ? _("Keep listed") : _("Remove for {reason}", {reason: Trust.reasonName(reason)});
        const policy = Page.site_info.content.settings.communityIndex;
        const prompt = _("{choice} as {voter}? Your vote is public and final. At least {minimum} votes to remove and {percent}% of all votes on this Xite remove it automatically.",
          {choice: label, voter, minimum: policy.minimum, percent: policy.percent});
        Page.cmd("wrapperConfirm", [prompt, [_("Submit vote"), _("Cancel")]], answer => {
          if ((answer !== 1 && answer !== true) || voter !== Page.user.getUserDirectory() ||
              !Page.site_lists.votingEnabled) return;
          Page.user.vote(address, reason, result => {
            if (result?.cancelled || result?.notified) return;
            Page.cmd("wrapperNotification", result === "ok"
              ? ["done", _("Vote recorded.")]
              : ["error", _("Could not record this vote. Refresh and check the listing.")]);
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
      if (!this.isMine()) return cb({cancelled: true});
      var decision = SiteRemoval.check(this.row.address);
      if (decision.status !== "allowed") {
        SiteRemoval.notify(decision);
        if (cb) cb({error: SiteRemoval.message(decision)});
        return;
      }
      // Fields come from the form's own data copy, never from this.row: a
      // background update can swap this.row for a new object mid-edit,
      // which would silently publish pre-edit values.
      var data = this.form_edit ? this.form_edit.data : this.row;
      Page.user.put(this.row.address, "listing", {
        "date_added": this.row.date_added,
        "category": parseInt(data.category),
        "subcat": data.subcat,
        "language": data.language,
        "title": data.title,
        "description": data.description,
        "tags": data.tags,
        "rating": data.rating
      }, cb);
    }

    deleteRow(cb) {
      if (!this.isMine()) return cb({cancelled: true});
      Page.user.put(this.row.address, "listing", null, cb);
    }

    handleEditClick() {
      if (!this.isMine()) return false;
      var decision = SiteRemoval.check(this.row.address);
      if (decision.status !== "allowed") { SiteRemoval.notify(decision); return false; }
      if (!this.form_edit) {
        this.form_edit = new Form();
        this.form_edit.addField("text", "address", _("Address"), {readOnly: true});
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
      const voting = Page.site_lists.votingEnabled;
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
          info.settled ? null : h("div.evidence-note", voting
            ? _("Not settled yet: needs more votes from established users.")
            : _("More content ratings from established users are needed."))
        ]),
        !voting && !info.evidence.feedback.length ? null : h("div.evidence-section", {key: "reports"}, [
          h("div.evidence-title", voting ? _("Listing votes") : _("Listing feedback")),
          voting ? h("div.evidence-note", _("{remove} to remove · {keep} to keep", {remove: info.remove, keep: info.keep})) : null,
          info.evidence.feedback.map(function(item, i) {
            return h("div.evidence-report", {key: "f" + i}, [
              h("span.evidence-reason", Trust.reasonName(item.reason)),
              h("span.evidence-author", " " + _("by {who}", {who: Text.formatUsername(item.author)}))
            ]);
          })
        ])
      ]);
    }

    render() {
      var info = this.getInfo();
      var decision = SiteRemoval.check(this.row.address);
      if (decision.status !== "allowed" || (info && info.state === "delisted")) {
        return SiteRemoval.render(decision);
      }
      var uri = this.getUri();
      const menuLabel = Page.site_lists.votingEnabled ? _("Vote, report, or edit") : _("Report or edit");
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
                "aria-expanded": String(this.menu_actions.visible), "aria-label": menuLabel,
                title: menuLabel}, "⋯"),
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

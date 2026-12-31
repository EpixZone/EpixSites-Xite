(function() {

  // How long a listing stays on the New tab after it is published.
  var NEW_WINDOW = 30 * 24 * 60 * 60;
  var SEARCH_PAGE = 50;

  var languageNames;
  var languageLocale;

  function languageName(code) {
    // The directory's locale codes predate the standard names for Japanese
    // and Korean. Older browsers can still use the saved language code.
    function locale(value) {
      return value === "jp" ? "ja" : value === "kr" ? "ko" : value === "multi" ? "mul" : value;
    }
    try {
      var current = locale(currentLanguage());
      if (current !== languageLocale) {
        languageNames = new Intl.DisplayNames([current], {type: "language"});
        languageLocale = current;
      }
      return languageNames.of(locale(code)) || code;
    } catch (_) {
      return code;
    }
  }

  class SiteLists {
    constructor() {
      this.menu_filters = new Menu();
      this.state = null;
      this.filter_lang = {};
      this.hide_adult = true;
      this.site_add = new SiteAdd();
      this.site_lists = [];
      this.site_lists_db = {};
      this.category_totals = {};
      this.search_list = new ItemList(Site, "uri");
      this.search_limit = SEARCH_PAGE;
      this.flagged_list = new ItemList(Site, "uri");
      this.rows = [];
      this.trust = {};
      this.claims = {};
      this.flagged_count = 0;
      this.removals = [];
      this.policy_unavailable = false;
      this.index_unavailable = false;
      this.moderation = true;
      this.canSetModeration = false;
      this.moderationPrompt = null;
      this.moderationSave = null;
      this.need_update = false;
      this.updating = false;
      this.update_timer = null;
      this.update_generation = 0;
      this.retry_delay = 0;
      this.loaded = false;
      this.num_total = null;
      this.filter_category = null;
      this.search_text = "";
      this.cols = 3;

      this.handleFilterLanguageClick = this.handleFilterLanguageClick.bind(this);
      this.renderFilterLanguage = this.renderFilterLanguage.bind(this);
      this.handleFiltersClick = this.handleFiltersClick.bind(this);
      this.handleSiteAddClick = this.handleSiteAddClick.bind(this);
      this.handlePolicyRetry = this.handlePolicyRetry.bind(this);
      this.handleMoreSearch = this.handleMoreSearch.bind(this);
      this.handleModerationClick = this.handleModerationClick.bind(this);
      this.setFilterCategory = this.setFilterCategory.bind(this);
      this.getVisibleSiteLists = this.getVisibleSiteLists.bind(this);
      this.update = this.update.bind(this);
      this.render = this.render.bind(this);

      Page.on_site_info.then(() => {
        Page.on_local_storage.then(() => {
          this.filter_lang = Page.local_storage.filter_lang;
          if (Page.local_storage.hide_adult !== undefined) {
            this.hide_adult = Page.local_storage.hide_adult;
          }
          var categories = Page.categories;
          for (var i = 0; i < categories.length; i++) {
            var id = categories[i][0];
            var title = categories[i][1];
            var site_list = new SiteList({id: id, title: title, sites: []});
            this.site_lists_db[id] = site_list;
            this.site_lists.push(site_list);
          }
          this.update();
        });
      });

      window.onresize = () => {
        if (window.innerWidth < 720) {
          this.cols = 1;
        } else if (window.innerWidth < 1200) {
          this.cols = 2;
        } else {
          this.cols = 3;
        }
        Page.projector.scheduleRender();
      };
      window.onresize();
    }

    isLoading() {
      return !this.loaded || (!this.policy_unavailable && !!(Page.sync_visible || this.updating || this.update_timer));
    }

    // Coalesce file bursts. A notice during a read needs one follow-up,
    // without repeatedly cancelling the only read that can show progress.
    scheduleUpdate() {
      if (this.updating) {
        this.need_update = true;
      } else if (!this.update_timer) {
        this.update_timer = setTimeout(this.update, 350);
      }
    }

    cancelUpdate() {
      this.update_generation++;
      clearTimeout(this.update_timer);
      clearTimeout(this.readTimer);
      Claim.cancelPending();
      this.update_timer = null;
      this.need_update = false;
      this.updating = false;
    }

    pause() {
      this.paused = true;
      this.moderationSave = null;
      this.cancelUpdate();
      this.hideListings();
    }

    resetModerationControls() {
      this.canSetModeration = false;
      this.moderationPrompt = null;
      window.visible_menu?.hide();
    }

    hideListings() {
      this.resetModerationControls();
      this.index_unavailable = true;
      this.policy_unavailable = true;
      this.rows = [];
      this.claims = {};
      this.trust = {};
      this.num_total = 0;
      this.site_add.site_db = {};
      Page.user.applyDirectory({});
      this.distribute();
      Page.projector.scheduleRender();
    }

    // Listings, claims, votes and personal actions must come from a
    // single native read. Never query a legacy database on failure.
    update() {
      if (this.paused) return;
      this.cancelUpdate();
      this.updating = true;
      const generation = this.update_generation;
      const current = () => generation === this.update_generation;
      const failed = () => {
        if (!current()) return;
        this.cancelUpdate();
        this.loaded = true;
        this.hideListings();
        this.retry_delay = Math.min(30000, (this.retry_delay || 500) * 2);
        this.update_timer = setTimeout(this.update, this.retry_delay);
      };
      this.readTimer = setTimeout(failed, 60000);
      this.logStart("Sites");
      Page.cmd("communityIndexList", {}, reply => {
        if (current()) this.loadDirectory(reply, current).catch(failed);
      });
    }

    async loadDirectory(reply, current) {
      await RemovalPolicy.ready();
      if (!current()) return;
      if (this.need_update) return this.update();
      this.index_unavailable = false;
      const results = CommunityIndex.project(reply);
      await new Promise(resolve => Claim.verifyAll(results.claims, resolve));
      if (!current()) return;
      if (this.need_update) return this.update();
      clearTimeout(this.readTimer);
      this.updating = false;
      this.retry_delay = 0;
      Page.user.applyDirectory(results);
      this.applyResults(results);
      this.site_add.updateDb();
    }

    applyResults(results) {
      const moderation = results.moderation !== false;
      const canSet = results.canSetModeration === true;
      if (this.moderation !== moderation || this.canSetModeration !== canSet) this.resetModerationControls();
      this.moderation = moderation;
      this.canSetModeration = canSet;
      // Keep a stable card per verified contributor and address key.
      var rows = [];
      var seen_uri = {};
      var raw = results.sites || [];
      var now = Time.timestamp();
      // Verified ownership claims, by claimed address.
      this.claims = Claim.resolve(results.claims || []);
      for (var i = 0; i < raw.length; i++) {
        // Re-resolving an alias must not retain the previous owner's fields.
        var row = Object.assign({}, raw[i]);
        row.uri = row.directory + "_" + row.site_id;
        // Older listings and edits stored the address as typed ("epix1.../",
        // "epix1.../?"). Check, claim and open them as the xite they name.
        row.address = SiteRemoval.clean(row.address) || row.address;
        if (seen_uri[row.uri]) continue;
        seen_uri[row.uri] = true;
        // The owner's description wins over the submitter's, but the listing
        // keeps its original identity so its votes, reports and stars carry
        // over: claiming a xite must never reset what the community said.
        var claim = this.claims[SiteRemoval.check(row.address).canonicalAddress || row.address];
        if (claim) Claim.apply(row, claim);
        // A date beyond plausible clock skew is untrusted: clamping it forward
        // would keep it at the top of New forever, so sort it to the bottom.
        row.date_sort = row.date_added > now + 120 ? 0 : row.date_added;
        rows.push(row);
      }
      var trust = Trust.compute(rows, results.ratings || [], results.feedback || [], results.stars || []);
      this.trust = {};
      this.policy_unavailable = SiteRemoval.check(Page.site_info && Page.site_info.address).status === "verification_unavailable";
      // The banner is about the policy itself. A listing that cannot be
      // checked (a name not resolved yet, a malformed address) stays hidden
      // without claiming the whole directory is unverified.
      this.rows = rows.filter((row) => {
        var decision = SiteRemoval.check(row.address);
        if (decision.status !== "allowed" || trust[row.uri].state === "delisted") return false;
        this.trust[row.uri] = trust[row.uri];
        return true;
      });
      this.removals = SiteRemoval.records();
      this.distribute();

      this.loaded = true;
      this.num_total = this.rows.length;
      this.logEnd("Sites", "found: " + this.num_total);
      Page.on_loaded.resolve();
      Page.projector.scheduleRender();
    }

    // A listing is browsable when it is not delisted, not withdrawn by its
    // owner, and passes safe mode.
    isBlocked(row) {
      var blocked = (Page.local_storage && Page.local_storage.blocked_contributors) || [];
      return blocked.indexOf(row.directory) !== -1 ||
        (row.claimed_by && blocked.indexOf(row.claimed_by) !== -1);
    }

    setBlocked(directory, blocked) {
      if (!Page.local_storage) return;
      var list = Page.local_storage.blocked_contributors || [];
      list = list.filter(function(value) { return value !== directory; });
      if (blocked) list.push(directory);
      Page.local_storage.blocked_contributors = list;
      Page.saveLocalStorage();
      this.distribute();
      Page.projector.scheduleRender();
    }

    isBrowsable(row) {
      if (this.isBlocked(row)) return false;
      var info = this.trust[row.uri];
      if (SiteRemoval.check(row.address).status !== "allowed") return false;
      if (info && info.state === "delisted") return false;
      if (row.owner_hidden) return false;
      if (this.hide_adult) {
        if (info && info.severity === "a") return false;
        if (row.category === 13) return false;
      }
      return true;
    }

    passesLangFilter(row) {
      if (isEmpty(this.filter_lang)) return true;
      return !!this.filter_lang[row.language];
    }

    orderRows(rows) {
      var order_new = Page.head.active === "new";
      var trust = this.trust;
      return rows.slice().sort(function(a, b) {
        if (order_new) {
          return b.date_sort - a.date_sort;
        }
        var sa = trust[a.uri] ? trust[a.uri].score : 0;
        var sb = trust[b.uri] ? trust[b.uri].score : 0;
        if (sb !== sa) return sb - sa;
        return ("" + a.title).localeCompare("" + b.title);
      });
    }

    distribute() {
      var i, row;

      // Category browse lists. New lists only what was published within the
      // window, not the whole directory re-sorted. date_sort is 0 for a date
      // beyond clock skew, so a forged future date never counts as new.
      var new_since = Page.head.active === "new" ? Time.timestamp() - NEW_WINDOW : null;
      var by_category = {};
      this.category_totals = {};
      for (i = 0; i < this.rows.length; i++) {
        row = this.rows[i];
        if (!this.isBrowsable(row)) continue;
        if (new_since !== null && !(row.date_sort >= new_since)) continue;
        // Alternatives in the empty state must respect the same safety
        // settings, contributor blocks and New window as the visible cards.
        this.category_totals[row.category] = (this.category_totals[row.category] || 0) + 1;
        if (!this.passesLangFilter(row)) continue;
        if (!by_category[row.category]) by_category[row.category] = [];
        by_category[row.category].push(row);
      }
      for (var category in this.site_lists_db) {
        this.site_lists_db[category].item_list.sync(this.orderRows(by_category[category] || []));
      }

      // Search results
      if (this.search_text) {
        this.search_list.sync(this.searchRows(this.search_text));
      } else {
        this.search_list.sync([]);
      }

      // Warned entries retain their evidence. Removals use separate, bounded records.
      // Listings from contributors blocked on this device stay hidden.
      var flagged = [];
      for (i = 0; i < this.rows.length; i++) {
        row = this.rows[i];
        var info = this.trust[row.uri];
        // Owner withdrawal removes a listing from browse and search, but a
        // reported one stays auditable here: hiding a xite must never be a
        // way to shed the reports against it.
        if (!this.isBlocked(row) && info && info.state === "warned" && SiteRemoval.check(row.address).status === "allowed") {
          flagged.push(row);
        }
      }
      this.removals = SiteRemoval.records();
      this.flagged_count = flagged.length + this.removals.length;
      this.delisted_count = this.removals.length;
      this.flagged_list.sync(this.orderRows(flagged));
    }

    // Match every term against the listing and its visible attribution.
    // Search is directory-wide, including when opened from New or a category.
    searchRows(text) {
      var terms = text.toLowerCase().split(/\s+/).filter(function(t) { return t.length; });
      if (!terms.length) return [];
      var cat_names = {};
      for (var ci = 0; ci < Page.categories.length; ci++) {
        cat_names[Page.categories[ci][0]] = ("" + Page.categories[ci][1] + " " + _(Page.categories[ci][1])).toLowerCase();
      }
      var trust = this.trust;
      var scored = [];
      for (var i = 0; i < this.rows.length; i++) {
        var row = this.rows[i];
        if (!this.isBrowsable(row) || !this.passesLangFilter(row)) continue;
        var title = ("" + (row.title || "")).toLowerCase();
        var description = ("" + (row.description || "")).toLowerCase();
        var tags = ("" + (row.tags || "")).toLowerCase();
        var address = ("" + (row.address || "")).toLowerCase();
        var submitter = Text.formatUsername(row.directory);
        if (row.claimed_by) submitter += " " + Text.formatUsername(row.claimed_by);
        submitter = submitter.toLowerCase();
        var subcat = ("" + (row.subcat || "")).toLowerCase();
        var cat_name = cat_names[row.category] || "";
        var match_score = 0;
        var matched_all = true;
        for (var ti = 0; ti < terms.length; ti++) {
          var term = terms[ti];
          var field_score = 0;
          if (title === term) field_score = 100;
          else if (title.indexOf(term) === 0) field_score = 60;
          else if (title.indexOf(term) !== -1) field_score = 40;
          else if (tags.indexOf(term) !== -1) field_score = 30;
          else if (address.indexOf(term) !== -1 || submitter.indexOf(term) !== -1) field_score = 20;
          else if (subcat.indexOf(term) !== -1 || cat_name.indexOf(term) !== -1) field_score = 15;
          else if (description.indexOf(term) !== -1) field_score = 10;
          if (!field_score) {
            matched_all = false;
            break;
          }
          match_score += field_score;
        }
        if (!matched_all) continue;
        var info = trust[row.uri];
        row.search_score = match_score + (info ? info.score / 10 : 0);
        scored.push(row);
      }
      return scored.sort(function(a, b) {
        if (b.search_score !== a.search_score) return b.search_score - a.search_score;
        return ("" + a.title).localeCompare("" + b.title);
      });
    }

    setSearch(text) {
      if (this.search_text !== text) this.search_limit = SEARCH_PAGE;
      this.search_text = text || "";
      if (this.loaded) {
        this.distribute();
      }
      Page.projector.scheduleRender();
    }

    handleMoreSearch() {
      this.search_limit += SEARCH_PAGE;
      return false;
    }

    setHideAdult(on) {
      if (!Page.local_storage) return;
      this.hide_adult = !!on;
      Page.local_storage.hide_adult = this.hide_adult;
      Page.saveLocalStorage();
      if (this.loaded) this.distribute();
      Page.projector.scheduleRender();
    }

    handleFilterLanguageClick(e) {
      var value = e.currentTarget.value;
      if (value === "all") {
        for (var key in this.filter_lang) {
          delete this.filter_lang[key];
        }
      } else if (this.filter_lang[value]) {
        delete this.filter_lang[value];
      } else {
        this.filter_lang[value] = true;
      }
      Page.saveLocalStorage();
      if (this.loaded) this.distribute();
      Page.projector.scheduleRender();
      return false;
    }

    renderFilterLanguage() {
      return h("div.menu-radio", [
        h("div", _("Site languages:")),
        ["all"].concat(Page.languages).map(lang => {
          var all = lang === "all";
          var selected = all ? isEmpty(this.filter_lang) : !!this.filter_lang[lang];
          return h("button", {
            key: lang, type: "button", value: lang, onclick: this.handleFilterLanguageClick,
            classes: {selected: selected, all: all}, "aria-pressed": String(selected),
            "aria-label": all ? _("Show all") : languageName(lang)
          }, all ? _("Show all") : lang);
        })
      ]);
    }

    handleFiltersClick(e) {
      this.menu_filters.items = [];
      this.menu_filters.items.push([this.renderFilterLanguage, null]);
      ((Page.local_storage && Page.local_storage.blocked_contributors) || []).forEach((directory) => {
        this.menu_filters.addItem(_("Unblock {who}", {who: directory}), () => this.setBlocked(directory, false));
      });
      this.menu_filters.toggle(e.currentTarget);
      return false;
    }

    handleSiteAddClick() {
      if (this.state === "siteadd") return this.site_add.close();
      this.state = "siteadd";
      this.site_add.updateDb();
      return false;
    }

    allCategoriesUrl() {
      return Page.head.active === "new" ? "?New" : "?Home";
    }

    setFilterCategory(filter_category) {
      this.filter_category = filter_category;
      if (this.loaded) {
        setTimeout(() => {
          Page.on_loaded.resolve();
        }, 600);
      }
    }

    getVisibleSiteLists() {
      return this.site_lists.filter(list => !list.isHidden() && list.sites.length);
    }

    get votingEnabled() {
      return this.moderation && !this.paused && !this.index_unavailable && !this.policy_unavailable &&
        Page.site_info?.content?.settings?.communityIndex?.moderation !== false;
    }

    handleModerationClick() {
      if (!this.canSetModeration || this.moderationSave) return false;
      const expected = this.moderation;
      const prompt = this.moderationPrompt = {};
      const message = expected
        ? _("Turn off community voting for this directory? Nobody can cast new keep or removal votes. Previous removals stay blocked. Listings, stars, ratings and feedback still work.")
        : _("Turn on community voting for this directory? Each verified xID can vote to keep or remove a listing. Previous removals stay blocked.");
      const action = expected ? _("Turn off voting") : _("Turn on voting");
      Page.cmd("wrapperConfirm", [message, [action, _("Cancel")]], answer => {
        if (this.moderationPrompt !== prompt) return;
        this.moderationPrompt = null;
        if (answer === 1 || answer === true) this.saveModeration(expected);
      });
      return false;
    }

    // The node checks the local signing key and the expected signed value.
    // Publishing distributes the already signed root, even without an xID.
    async saveModeration(expected) {
      if (!this.canSetModeration || this.moderationSave || this.moderation !== expected) return;
      const task = this.moderationSave = {};
      const enabled = !expected;
      Page.projector.scheduleRender();
      const saved = await RemovalPolicy.request("communityIndexSetModeration", {enabled, expected}).catch(() => null);
      if (this.moderationSave !== task) return;
      let notification = ["error", _("Could not confirm the voting change. Check the refreshed directory and try again.")];
      if (saved === "ok") {
        this.cancelUpdate();
        this.moderation = enabled;
        window.visible_menu?.hide();
        Page.projector.scheduleRender();
      }
      Page.reloadSiteInfo();
      this.scheduleUpdate();
      if (saved === "ok") {
        const published = await RemovalPolicy.request("sitePublish", {inner_path: "content.json", sign: false}).catch(() => null);
        if (this.moderationSave !== task) return;
        notification = published === "ok"
          ? ["done", enabled ? _("Community voting turned on.") : _("Community voting turned off.")]
          : ["info", _("Voting setting saved locally. Publication was not confirmed. Publish this directory again when peers are online.")];
      }
      this.moderationSave = null;
      Page.projector.scheduleRender();
      Page.cmd("wrapperNotification", notification);
    }

    renderModeration() {
      const label = this.moderation ? _("Community voting on") : _("Community voting off");
      const classes = {off: !this.moderation};
      if (!this.canSetModeration) {
        return h("span.voting-state", {classes, role: "status", title: this.moderation
          ? _("Open a listing menu to vote.") : _("New votes are disabled. Previous removals stay blocked.")}, label);
      }
      return h("button.voting-state", {
        classes, type: "button", role: "switch", onclick: this.handleModerationClick,
        "aria-label": _("Community voting"), "aria-checked": String(this.moderation),
        title: this.moderation ? _("Turn off voting") : _("Turn on voting"),
        disabled: !!this.moderationSave
      }, this.moderationSave ? _("Saving voting setting…") : label);
    }

    renderToolbar(visible) {
      var count;
      if (visible && visible.length) {
        var total = visible.reduce((sum, list) => sum + list.sites.length, 0);
        var shown = visible.reduce((sum, list) => sum + list.visibleCount(), 0);
        count = total > shown
          ? _("Showing {shown} of {total} xites", {shown: shown, total: total})
          : _n(total, "{n} xite", "{n} xites");
      }
      return h("div.toolbar", [
        h("a.toolbar-submit.button.button-small", {href: "#Submit", onclick: this.handleSiteAddClick, classes: {active: this.state === "siteadd"}}, _("+ Submit a xite")),
        count ? h("span.browse-count", {role: "status"}, count) : null,
        this.renderModeration(),
        h("div.toolbar-right", [
          h("button.toolbar-filter", {
            type: "button", onclick: this.handleFiltersClick, "aria-expanded": String(this.menu_filters.visible)
          }, _("Languages")),
          this.menu_filters.render(".filter"),
          Page.site_info && Page.site_info.cert_user_id
            ? h("a.toolbar-user", {href: "#Select", onclick: Page.user.certSelect, title: _("Switch identity")}, Page.site_info.cert_user_id.replace("@xid.epix", ""))
            : h("a.toolbar-user.anon", {href: "#Select", onclick: Page.user.certSelect}, _("Connect xId"))
        ])
      ]);
    }

    renderSkeleton() {
      var cards = [];
      for (var i = 0; i < 6; i++) {
        cards.push(h("div.site-card.skeleton", {key: "skel" + i}, [
          h("div.skeleton-line.w60"),
          h("div.skeleton-line.w90"),
          h("div.skeleton-line.w40")
        ]));
      }
      return h("div.sites.sites-flat", {"aria-hidden": "true"}, cards);
    }

    renderFlagged() {
      return h("div.flagged-view", [
        h("div.flagged-note", [
          this.flagged_count
            ? _n(this.flagged_count, "{n} listing is reported or delisted.", "{n} listings are reported or delisted.") + " "
            : "",
          _("Removed entries show only a removal key, reason, and decision source. Reported entries retain their evidence. Blocked contributors stay hidden.")
        ]),
        this.removals.length ? h("div.removal-list", this.removals.map(SiteRemoval.render)) : null,
        this.flagged_list.items.length
          ? h("div.sites.sites-flat", this.flagged_list.items.map(function(item) { return item.render(); }))
          : (!this.removals.length ? h("h2.empty", this.isLoading()
              ? _("More listings may appear as the directory loads.") : _("No flagged listings.")) : null)
      ]);
    }

    renderFilters() {
      var selected = this.site_lists_db[this.filter_category];
      var languages = Object.keys(this.filter_lang);
      if (!selected && !languages.length) return null;
      return h("div.active-filters", [
        selected ? h("a.filter-chip", {
          href: this.allCategoriesUrl(), onclick: Page.handleLinkClick,
          "aria-label": _("Remove {filter}", {filter: _(selected.row.title)})
        }, _(selected.row.title)) : null,
        languages.map(code => {
          var name = languageName(code);
          return h("button.filter-chip", {
            key: code, type: "button", value: code, onclick: this.handleFilterLanguageClick,
            "aria-label": _("Remove {filter}", {filter: name})
          }, name);
        })
      ]);
    }

    renderEmpty() {
      var selected = this.site_lists_db[this.filter_category];
      var languages = Object.keys(this.filter_lang);
      var language = languages.length === 1 ? languageName(languages[0]) : null;
      var category = selected && _(selected.row.title);
      if (category && currentLanguage() === "en") category = category.toLowerCase();
      var title = _("Nothing matches your filters");
      var detail;
      var actions = [];
      if (this.isLoading()) {
        title = _("Loading listings…");
        detail = _("More listings may appear as the directory loads.");
      } else if (this.search_text) {
        title = _("Nothing found. Try fewer or shorter words.");
      } else if (selected && language) {
        title = _("No {category} in {language}", {category: category, language: language});
      } else if (this.num_total === 0) {
        title = _("The directory is empty");
        detail = _("Be the first: submit a xite and stand behind it with your xId.");
      } else if (Page.head.active === "new" && !selected && !languages.length) {
        title = _("Nothing new this month");
        detail = _("Xites published in the last 30 days show here. Popular lists the whole directory.");
      }

      var otherLanguages = selected && this.category_totals[this.filter_category];
      var otherCategories = selected && this.site_lists.reduce((count, list) => count + list.sites.length, 0);
      if (!this.isLoading() && selected && languages.length) {
        var alternatives = [];
        if (otherLanguages) alternatives.push(_("{n} in other languages", {n: otherLanguages}));
        if (otherCategories) alternatives.push(_("{n} in other categories", {n: otherCategories}));
        if (alternatives.length) detail = alternatives.join(" · ");
      }
      if (languages.length && (!selected || otherLanguages)) {
        actions.push(h("button.empty-action", {
          key: "languages", type: "button", value: "all", onclick: this.handleFilterLanguageClick
        }, otherLanguages > 1 ? _("Show all {n} {category}", {n: otherLanguages, category: category}) : _("All languages")));
      }
      if (this.filter_category != null) {
        actions.push(h("a.empty-action", {
          key: "categories", href: this.allCategoriesUrl(), onclick: Page.handleLinkClick
        }, language ? _("Browse {language} xites", {language: language}) : _("All categories")));
      }
      if (this.search_text) {
        actions.push(h("button.empty-action", {
          key: "search", type: "button", onclick: Page.head.handleSearchClear
        }, _("Clear search")));
      } else if (Page.head.active === "new" && !otherLanguages && !otherCategories) {
        actions.push(h("a.empty-action", {key: "popular", href: "?Home", onclick: Page.handleLinkClick}, _("Popular")));
      }
      return h("div.empty-state", [
        this.renderFilters(),
        h("h2.empty-state-title", title),
        detail ? h("div.empty-state-text", detail) : null,
        actions.length ? h("div.empty-actions", actions) : null
      ]);
    }

    renderSearch() {
      var total = this.search_list.items.length;
      var more = total > this.search_limit;
      var summary = more
        ? _("Showing {shown} of {total} results for “{q}”", {shown: this.search_limit, total: total, q: this.search_text})
        : _n(total, "{n} result for “{q}”", "{n} results for “{q}”", {q: this.search_text});
      return h("div.search-view", [
        h("div.search-summary", {role: "status"}, [
          h("strong", _("Search all xites")),
          total || !this.isLoading() ? h("span", summary) : null
        ]),
        total ? this.renderFilters() : null,
        total ? h("div.sites.sites-flat", this.search_list.items.slice(0, this.search_limit).map(item => item.render()))
          : this.renderEmpty(),
        more ? h("button.more", {type: "button", onclick: this.handleMoreSearch}, _("Show more…")) : null
      ]);
    }

    handlePolicyRetry() {
      if (!window.RemovalPolicy) {
        Page.cmd("wrapperReload", []);
        return false;
      }
      this.loaded = false;
      Page.projector.scheduleRender();
      // Without a configuration there is nothing to refresh: only a fresh
      // site info can bring it back (setSiteInfo configures, then updates).
      if (!RemovalPolicy.config) {
        var retryFailed = () => {
          this.loaded = true;
          Page.projector.scheduleRender();
        };
        RemovalPolicy.request("siteInfo", {}).then((site_info) => {
          if (!site_info || !site_info.content) return retryFailed();
          Page.setSiteInfo(site_info);
        }, retryFailed);
        return false;
      }
      RemovalPolicy.refresh().then(this.update, this.update);
      return false;
    }

    render() {
      var loading = this.isLoading();
      var props = {classes: {"state-siteadd": this.state === "siteadd"}, "aria-busy": String(loading)};
      if (!this.loaded || (loading && !this.num_total && !this.removals.length && !this.state &&
          !this.search_text && !this.filter_category && isEmpty(this.filter_lang))) {
        return h("div#SiteLists", props, this.renderSkeleton());
      }
      if (this.policy_unavailable) {
        return h("div#SiteLists", props,
          h("div.removal-unavailable", {role: "status"}, [
            this.index_unavailable
              ? _("Could not verify the community index. Check your connection and update EpixNet if needed.")
              : _("Listings are hidden because the removal policy could not be verified."),
            h("button.button.button-small", {type: "button", onclick: this.handlePolicyRetry}, _("Retry verification"))
          ]),
          Page.head.active === "flagged" && this.removals.length ? this.renderFlagged() : null
        );
      }

      var body, visible;
      if (Page.head.active === "flagged") {
        body = this.renderFlagged();
      } else if (this.search_text) {
        body = this.renderSearch();
      } else {
        visible = this.getVisibleSiteLists();
        body = visible.length ? [
          this.renderFilters(),
          h("div.sitelists", {classes: {single: this.filter_category != null}}, visible.map((list, i) => list.render(i + 1)))
        ] : this.renderEmpty();
      }

      return h("div#SiteLists", props,
        this.renderToolbar(visible),
        this.site_add.render(),
        body,
        h("div.clear", " ")
      );
    }
  }

  Object.assign(SiteLists.prototype, LogMixin);
  window.SiteLists = SiteLists;

})();

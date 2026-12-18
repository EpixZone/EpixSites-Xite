(function() {

  class Head {
    constructor() {
      this.active = "popular";
      this.search_text = "";
      this.handleSearchInput = this.handleSearchInput.bind(this);
      this.handleSearchKeydown = this.handleSearchKeydown.bind(this);
      this.handleSearchClear = this.handleSearchClear.bind(this);
      this.handleAdultClick = this.handleAdultClick.bind(this);
      this.render = this.render.bind(this);
    }

    setSearch(text, mode) {
      this.search_text = text;
      if (text === Page.site_lists.search_text) return;
      if (text) {
        // The wrapper keeps this with the search history entry. Back and
        // Forward can then restore the right tab and category on clear.
        if (this.active !== "search") {
          var category = Page.site_lists.filter_category;
          var origin = "Home";
          if (this.active === "flagged") origin = "Flagged";
          else if (this.active === "new") origin = category ? "New&category=" + category : "New";
          else if (category) origin = "Category:" + category;
          Page.history_state.search_return = origin;
        }
        Page.setUrl("?Search:" + encodeURIComponent(text), mode || "replace");
      } else if (this.active === "search") {
        Page.setUrl("?" + (Page.history_state.search_return || "Home"), "replace");
      }
    }

    handleSearchInput(e) {
      var text = e.target.value;
      this.search_text = text;
      RateLimit(250, () => {
        this.setSearch(this.search_text, "replace");
      });
    }

    handleSearchKeydown(e) {
      if (e.keyCode === 13) {  // Enter: a persistent history entry
        this.setSearch(e.target.value, "push");
        e.target.blur();
        return false;
      }
      if (e.keyCode === 27) {  // Escape
        this.handleSearchClear();
        return false;
      }
      return true;
    }

    handleSearchClear() {
      this.setSearch("", "replace");
      var input = document.querySelector(".searchbox-input");
      if (input) input.focus();
      Page.projector.scheduleRender();
      return false;
    }

    handleAdultClick() {
      if (!Page.on_local_storage.resolved) return false;
      Page.site_lists.setHideAdult(!Page.site_lists.hide_adult);
      return false;
    }

    // An eye, open or struck through: the filter's state without a word for
    // it. Inline so it takes currentColor and stays crisp in both themes.
    renderEyeIcon(hidden) {
      var parts = [
        h("path", {
          key: "eye",
          "d": "M1.6 9s3-5.4 7.4-5.4S16.4 9 16.4 9s-3 5.4-7.4 5.4S1.6 9 1.6 9z",
          "fill": "none", "stroke": "currentColor", "stroke-width": "1.4",
          "stroke-linecap": "round", "stroke-linejoin": "round"
        }),
        h("circle", {key: "pupil", "cx": "9", "cy": "9", "r": "2.2", "fill": "none",
          "stroke": "currentColor", "stroke-width": "1.4"})
      ];
      if (hidden) {
        parts.push(h("path", {key: "slash", "d": "M3 15L15 3", "stroke": "currentColor",
          "stroke-width": "1.4", "stroke-linecap": "round"}));
      }
      return h("svg.adult-icon", {"viewBox": "0 0 18 18", "width": "18", "height": "18",
        "aria-hidden": "true", "focusable": "false"}, parts);
    }

    renderSyncBanner() {
      // The final database check and later background reads run silently.
      if (Page.site_lists.loaded && (!Page.sync_visible || Page.site_lists.policy_unavailable)) return null;
      var counts = [];
      if (Page.sync_visible && Page.sync_files) counts.push(_n(Page.sync_files, "{n} file", "{n} files"));
      if (Page.sync_visible && Page.sync_peers) counts.push(_n(Page.sync_peers, "{n} peer", "{n} peers"));
      return h("div.sync-banner", {role: "status"}, [
        h("div.sync-banner-bar", h("div.sync-banner-bar-fill")),
        h("div.sync-banner-body", [
          h("span.sync-banner-spinner", {"aria-hidden": "true"}),
          h("span.sync-banner-title", _("Loading listings…")),
          h("span.sync-banner-count", {"aria-live": "off"}, counts.join(" · "))
        ])
      ]);
    }

    render() {
      var hiding_adult = Page.site_lists ? Page.site_lists.hide_adult : true;
      return h("div#Head", [
        this.renderSyncBanner(),
        h("div.head-inner", [
          h("a.logo", {href: "?Home", onclick: Page.handleLinkClick}, [
            h("img", {"src": "img/logo.png", "width": 29, "height": 32, alt: "Epix"}),
            h("h1", "Epix Sites")
          ]),
          h("div.searchbox", {classes: {filled: !!this.search_text}}, [
            h("span.searchbox-icon"),
            h("input.searchbox-input", {
              type: "search", placeholder: _("Search all xites"), value: this.search_text,
              oninput: this.handleSearchInput, onkeydown: this.handleSearchKeydown,
              "aria-label": _("Search all xites"), spellcheck: "false", autocomplete: "off"
            }),
            this.search_text ? h("button.searchbox-clear", {type: "button", "aria-label": _("Clear search"), onclick: this.handleSearchClear}, "×") : null
          ]),
          h("button.adult-filter.tip", {type: "button", disabled: !Page.on_local_storage.resolved,
            onclick: this.handleAdultClick, classes: {showing: !hiding_adult},
            "data-tip": hiding_adult
              ? _("Adult-rated xites are hidden. Click to show them.")
              : _("Adult-rated xites are shown. Click to hide them."),
            "aria-label": hiding_adult ? _("Adult-rated xites are hidden") : _("Adult-rated xites are shown")},
            this.renderEyeIcon(hiding_adult))
        ]),
        h("div.head-tabs", [
          h("a.tab", {href: "?Home", name: "popular", classes: {active: this.active === "popular"}, onclick: Page.handleLinkClick}, _("Popular")),
          h("a.tab", {href: "?New", name: "new", classes: {active: this.active === "new"}, onclick: Page.handleLinkClick}, _("New")),
          h("a.tab.tab-audit", {href: "?Flagged", name: "flagged", classes: {active: this.active === "flagged"},
            onclick: Page.handleLinkClick, title: _("Listings the community has reported or delisted, kept auditable")}, _("Flagged"))
        ])
      ]);
    }
  }

  Object.assign(Head.prototype, LogMixin);
  window.Head = Head;

})();

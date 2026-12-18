(function() {

  var EpixFrame = window.EpixFrame;
  window.h = maquette.h;

  class EpixSites extends EpixFrame {
    init() {
      this.params = {};
      this.site_info = null;
      this.server_info = null;
      this.history_state = {};

      this.on_site_info = new Deferred();
      this.on_local_storage = new Deferred();
      this.on_loaded = new Deferred();

      this.sync_visible = false;
      this.sync_hide_timer = null;
      this.sync_files = 0;
      this.sync_peers = 0;

      this.user = new User();
      this.on_site_info.then(() => {
        this.user.setAuthAddress(this.site_info.auth_address);
      });

      this.local_storage = null;
      this.languages = [];
      this.categories = [];
      this.subcats = {};
      this.on_site_info.then(() => {
        var settings = this.site_info.content.settings || {};
        this.languages = settings.languages || [];
        this.categories = settings.categories || [];
        this.subcats = settings.subcats || {};
      });

      this.handleLinkClick = this.handleLinkClick.bind(this);
    }

    createProjector() {
      this.projector = maquette.createProjector();
      this.head = new Head();
      this.site_lists = new SiteLists();
      this.form_edit = null;

      if (base.href.indexOf("?") === -1) {
        this.route("");
      } else {
        var url = base.href.replace(/.*?\?/, "");
        this.route(url);
        this.history_state["url"] = url;
      }

      this.armLoaded();

      this.projector.replace($("#Head"), this.head.render);
      this.projector.replace($("#SiteLists"), this.site_lists.render);
      // One stable FormEdit projection; forms are swapped through
      // this.form_edit. Calling projector.replace per open would leak a
      // projection (maquette never drops replaced ones).
      this.projector.replace($("#FormEdit"), () => {
        var form = this.form_edit;
        var decision = form && form.removalTarget ? SiteRemoval.check(form.removalTarget) : {status: "allowed"};
        return h("div#FormEdit", [form && !form.hidden && decision.status !== "allowed"
          ? SiteRemoval.render(decision) : (form ? form.render() : null)]);
      });
      this.loadLocalStorage();

      // Update every minute to keep time since fields up-to date
      setInterval(function() {
        Page.projector.scheduleRender();
      }, 60 * 1000);
    }

    // Remove the fake long body once the current view has loaded. Deferred
    // callbacks are one-shot (resolve() clears the list), so every navigation
    // that resets on_loaded.resolved must re-arm this.
    armLoaded() {
      this.on_loaded.then(() => {
        this.log("onloaded");
        window.requestAnimationFrame(function() {
          document.body.classList.add("loaded");
        });
      });
    }

    // Category names come from the signed content.json, so they are data
    // rather than source literals; translate them where they are shown.
    translatedCategories() {
      return this.categories.map(function(pair) {
        return [pair[0], _(pair[1])];
      });
    }

    setFormEdit(form_edit) {
      form_edit.hidden = false;
      this.form_edit = form_edit;
      this.projector.scheduleRender();
    }

    route(query) {
      this.params = Text.parseQuery(query);
      var parts = ("" + (this.params.url || "")).split(":");
      var page = parts[0];
      var param = parts.slice(1).join(":");
      var previous = this.head.active;
      this.content = this.site_lists;
      if (page === "Category") {
        this.site_lists.setFilterCategory(parseInt(param));
        this.clearSearch();
        if (this.head.active === "flagged") this.head.active = "popular";
      } else if (page === "Search") {
        this.site_lists.setFilterCategory(null);
        if (this.head.active === "flagged") this.head.active = "popular";
        this.head.search_text = param;
        this.site_lists.setSearch(param);
      } else {
        this.head.active = page === "Flagged" ? "flagged" : page === "New" ? "new" : "popular";
        this.site_lists.setFilterCategory(null);
        this.clearSearch();
      }
      if (previous !== this.head.active && this.site_lists.loaded) this.site_lists.distribute();
      Page.projector.scheduleRender();
      this.log("Route", page, param);
    }

    clearSearch() {
      if (this.head.search_text) {
        this.head.search_text = "";
        this.site_lists.setSearch("");
      }
    }

    setUrl(url, mode) {
      if (mode === undefined) mode = "push";
      url = url.replace(/.*?\?/, "");
      this.log("setUrl", this.history_state["url"], "->", url);
      if (this.history_state["url"] === url) {
        this.content.update();
        return false;
      }
      this.history_state["url"] = url;
      if (mode === "replace") {
        this.cmd("wrapperReplaceState", [this.history_state, "", url]);
      } else {
        this.cmd("wrapperPushState", [this.history_state, "", url]);
      }
      this.route(url);
      return false;
    }

    handleLinkClick(e) {
      if (e.which === 2) {
        return true;
      } else {
        this.log("save scrollTop", window.pageYOffset);
        this.history_state["scrollTop"] = window.pageYOffset;
        this.cmd("wrapperReplaceState", [this.history_state, null]);

        if (window.pageYOffset > 100) {
          // document.body never scrolls in standards mode; the viewport
          // scroller is documentElement.
          anime({targets: document.scrollingElement || document.documentElement, scrollTop: 0, easing: "easeOutCubic", duration: 300});
        }

        this.history_state["scrollTop"] = 0;

        this.on_loaded.resolved = false;
        document.body.classList.remove("loaded");
        this.armLoaded();

        this.setUrl(e.currentTarget.search);
        return false;
      }
    }

    createUrl(key, val) {
      var params = JSON.parse(JSON.stringify(this.params));
      if (typeof key === "Object") {
        var vals = key;
        for (var k in vals) {
          params[k] = vals[k];
        }
      } else {
        params[key] = val;
      }
      return "?" + Text.queryEncode(params);
    }

    loadLocalStorage() {
      this.on_site_info.then(() => {
        this.log("Loading localstorage");
        this.cmd("wrapperGetLocalStorage", [], (local_storage) => {
          this.local_storage = local_storage;
          this.log("Loaded localstorage");
          if (this.local_storage == null) this.local_storage = {};
          if (this.local_storage.filter_lang == null) this.local_storage.filter_lang = {};
          this.on_local_storage.resolve();
        });
      });
    }

    saveLocalStorage(cb) {
      if (this.local_storage) {
        this.cmd("wrapperSetLocalStorage", this.local_storage, function(res) {
          if (cb) cb(res);
        });
      }
    }

    onCloseWebsocket() {
      super.onCloseWebsocket();
      // A reply lost with this connection must not block the next refresh.
      if (this.site_lists) this.site_lists.cancelUpdate();
      if (window.RemovalPolicy) RemovalPolicy.resetAliases();
    }

    onOpenWebsocket(e) {
      this.cmd("serverInfo", {}, (server_info) => {
        this.setServerInfo(server_info);
        // The node reports its UI language at the top level of serverInfo;
        // user_settings carries per-xite preferences and has no language key.
        var lang = null;
        if (server_info) {
          lang = server_info.language ||
            (server_info.user_settings ? server_info.user_settings.language : null);
        }
        loadLanguage(lang, () => {
          this.cmd("siteInfo", {}, (site_info) => {
            this.setSiteInfo(site_info);
          });
        });
      });
    }

    reloadSiteInfo() {
      this.cmd("siteInfo", {}, (site_info) => {
        this.setSiteInfo(site_info);
      });
    }

    reloadServerInfo() {
      this.cmd("serverInfo", {}, (server_info) => {
        this.setServerInfo(server_info);
      });
    }

    // Parse incoming requests from UiWebsocket server
    onRequest(cmd, message) {
      var params = message.params;
      if (cmd === "setSiteInfo") {
        this.setSiteInfo(params);
      } else if (cmd === "setServerInfo") {
        this.setServerInfo(params);
      } else if (cmd === "wrapperPopState") {
        this.log("wrapperPopState", params);
        if (params.state) {
          if (!params.state.url) {
            params.state.url = params.href.replace(/.*\?/, "");
          }
          this.history_state = params.state;
          this.on_loaded.resolved = false;
          document.body.classList.remove("loaded");
          this.armLoaded();
          window.scroll(window.pageXOffset, params.state.scrollTop || 0);
          this.route(params.state.url || "");
        }
      } else {
        this.log("Unknown command", cmd, params);
      }
    }

    // User files can start arriving after the root download reports zero tasks.
    // Allow a longer gap while connecting than between batches of files.
    updateSyncState(site_info) {
      var event = site_info.event || [];
      var userFile = (event[0] === "file_added" || event[0] === "file_done") &&
        typeof event[1] === "string" && event[1].startsWith("data/users/");
      var busy = (site_info.tasks || 0) > 0 || (site_info.bad_files || 0) > 0;
      if (!this.sync_visible) this.sync_files = 0;
      if (userFile && event[0] === "file_done") this.sync_files++;
      if (busy || userFile) this.sync_visible = true;
      if (!this.sync_visible) return;
      this.sync_peers = site_info.peers_serving || site_info.peers || 0;
      if (busy || userFile) {
        clearTimeout(this.sync_hide_timer);
        this.sync_hide_timer = null;
      }
      if (busy || this.sync_hide_timer) return;
      this.sync_hide_timer = setTimeout(() => {
        this.sync_hide_timer = null;
        this.sync_visible = false;
        // The last file notice can precede its database rows.
        if (this.on_local_storage.resolved) this.site_lists.scheduleUpdate();
        this.projector.scheduleRender();
      }, userFile && event[0] === "file_added" ? 30000 : 1500);
    }

    setSiteInfo(site_info) {
      if (!site_info || site_info.error) return;
      this.updateSyncState(site_info);
      // A progress event can omit the entire content summary. It must neither
      // initialize the directory nor erase settings while storage is loading.
      var first = !this.site_info;
      if (!site_info.content || site_info.content.address === undefined) {
        if (first) return;
        site_info = Object.assign({}, site_info, {content: this.site_info.content});
      }
      this.site_info = site_info;
      var policyChanged = false;
      if (window.RemovalPolicy) {
        var previous = RemovalPolicy.ready();
        policyChanged = RemovalPolicy.configure(site_info) !== previous;
      }
      // Startup already queries once preferences arrive. Each query waits
      // for the current policy before projecting any rows.
      if (first) {
        this.on_site_info.resolve();
      } else if (this.on_local_storage.resolved) {
        if (policyChanged) {
          this.site_lists.loaded = false;
          this.site_lists.update();
        } else {
          this.site_lists.onSiteInfo(site_info);
        }
      }
      this.user.onSiteInfo(site_info);
      this.projector.scheduleRender();
    }

    setServerInfo(server_info) {
      // When the node re-indexes previously unverified authors it sends
      // server info, even if no additional files were downloaded.
      var before = this.server_info && this.server_info.xid_trust;
      var after = server_info && server_info.xid_trust;
      this.server_info = server_info;
      if (before && after && this.on_local_storage.resolved &&
          ((before.state !== "anchored" && after.state === "anchored") ||
            after.deferred_xites < before.deferred_xites)) {
        this.site_lists.scheduleUpdate();
      }
      this.projector.scheduleRender();
    }

    returnFalse() {
      return false;
    }
  }

  window.Page = new EpixSites();
  window.Page.createProjector();

})();

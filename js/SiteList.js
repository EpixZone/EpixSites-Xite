(function() {

  class SiteList {
    constructor(row) {
      this.row = row;
      this.item_list = new ItemList(Site, "uri");
      this.sites = this.item_list.items;
      this.item_list.sync(this.row.sites);
      this.limit = 10;
      this.category_limit = 100;
      this.handleMoreClick = this.handleMoreClick.bind(this);
    }

    isHidden() {
      if (Page.site_lists.filter_category == null) {
        return false;
      } else {
        return Page.site_lists.filter_category !== this.row.id;
      }
    }

    handleMoreClick() {
      if (Page.site_lists.filter_category === this.row.id) this.category_limit += 20;
      else this.limit += 20;
      return false;
    }

    visibleCount() {
      var selected = Page.site_lists.filter_category === this.row.id;
      return Math.min(this.sites.length, selected ? this.category_limit : this.limit);
    }

    render(i) {
      var selected = Page.site_lists.filter_category === this.row.id;
      var limit = this.visibleCount();
      var total = this.sites.length;
      var count = total > limit ? _("{shown} of {total}", {shown: limit, total: total}) : String(total);
      var url = Page.head.active === "new" ? "?New&category=" + this.row.id
        : "?Category:" + this.row.id + ":" + Text.toUrl(this.row.title);
      return h("div.sitelist", {key: this.row.id, classes: {selected: selected, clear: i % Page.site_lists.cols === 1}}, [
        h("a.categoryname", {href: url, onclick: Page.handleLinkClick}, [
          _(this.row.title),
          h("span.categorycount", " " + count)
        ]),
        h("div.sites", [
          this.sites.slice(0, limit).map(function(item) {
            return item.render();
          }),
          total > limit
            ? h("button.more", {type: "button", onclick: this.handleMoreClick}, _("Show more…"))
            : null
        ])
      ]);
    }
  }

  Object.assign(SiteList.prototype, LogMixin);
  window.SiteList = SiteList;

})();

(function() {

  class Menu {
    constructor() {
      this.visible = false;
      this.items = [];
      this.node = null;
      this.show = this.show.bind(this);
      this.hide = this.hide.bind(this);
      this.toggle = this.toggle.bind(this);
      this.storeNode = this.storeNode.bind(this);
      this.position = this.position.bind(this);
      this.handleClick = this.handleClick.bind(this);
      this.renderItem = this.renderItem.bind(this);
      this.render = this.render.bind(this);
    }

    show(trigger) {
      if (window.visible_menu) window.visible_menu.hide();
      this.trigger = trigger;
      this.visible = true;
      window.visible_menu = this;
      window.addEventListener("scroll", this.position, true);
      window.addEventListener("resize", this.position);
    }

    hide(restoreFocus) {
      this.visible = false;
      window.visible_menu = null;
      window.removeEventListener("scroll", this.position, true);
      window.removeEventListener("resize", this.position);
      if (restoreFocus && this.trigger) this.trigger.focus({preventScroll: true});
      this.trigger = null;
      this.node = null;
      Page.projector.scheduleRender();
    }

    // The card menus sit inside a CSS multi-column masonry, and a multicol
    // fragment clips absolutely positioned descendants: the menu came out
    // sliced off mid-list and spilling into the next row. Position it fixed
    // against its trigger instead, which escapes that clipping, and flip it
    // above the trigger when the viewport runs out below.
    position() {
      var node = this.node;
      if (!node || !this.visible) return;
      if (!this.trigger || !this.trigger.isConnected) return this.hide();
      var rect = this.trigger.getBoundingClientRect();
      var width = node.offsetWidth;
      var height = node.offsetHeight;
      var margin = 8;
      var gap = 6;

      // Align to the edge the reader's eye starts from: the anchor's right
      // in a left-to-right layout, its left when the page is mirrored.
      var left = window.isRtl && window.isRtl() ? rect.left : rect.right - width;
      if (left + width > window.innerWidth - margin) {
        left = window.innerWidth - margin - width;
      }
      if (left < margin) left = margin;

      var top = rect.bottom + gap;
      if (top + height > window.innerHeight - margin) {
        var above = rect.top - height - gap;
        top = above >= margin ? above : Math.max(margin, window.innerHeight - margin - height);
      }
      node.style.left = Math.round(left) + "px";
      node.style.top = Math.round(top) + "px";
    }

    toggle(trigger) {
      if (this.visible) {
        this.hide(true);
      } else {
        this.show(trigger);
        Page.projector.scheduleRender();
      }
    }

    addItem(title, cb, selected) {
      if (selected === undefined) selected = false;
      this.items.push([title, cb, selected]);
    }

    storeNode(node) {
      this.node = node;
      this.position();
      var first = node.querySelector("button, a[href]");
      if (first) first.focus({preventScroll: true});
    }

    handleClick(e) {
      var item = this.items[e.currentTarget.getAttribute("data-item")];
      if (item[1](item) !== true) this.hide(true);
      return false;
    }

    renderItem(item, i) {
      var title = item[0];
      var selected = item[2];
      if (typeof selected === "function") {
        selected = selected();
      }
      if (title === "---") {
        // Keyed: two unkeyed same-selector siblings make maquette throw when
        // the item set changes on an already-created menu.
        return h("div.menu-item-separator", {key: "sep-" + i});
      }
      if (typeof title === "function") return h("div.menu-item.noaction", {key: "choices"}, title());
      return h("button.menu-item", {type: "button", onclick: this.handleClick, "data-item": String(i),
        key: title, classes: {selected: selected}}, title);
    }

    render(class_name) {
      if (class_name === undefined) class_name = "";
      if (this.visible) {
        return h("div.menu.visible" + class_name, {afterCreate: this.storeNode}, this.items.map(this.renderItem));
      }
    }
  }

  Object.assign(Menu.prototype, LogMixin);
  window.Menu = Menu;

  // Clicking or tabbing away should leave focus at the new destination.
  function dismissOutside(e) {
    var menu = window.visible_menu;
    if (!menu || !menu.node || menu.node.contains(e.target) || menu.trigger.contains(e.target)) return;
    menu.hide();
  }
  document.addEventListener("pointerdown", dismissOutside);
  document.addEventListener("focusin", dismissOutside);
  document.addEventListener("keydown", function(e) {
    if (!window.visible_menu || e.key !== "Escape") return;
    e.preventDefault();
    window.visible_menu.hide(true);
  });

})();

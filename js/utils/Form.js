(function() {

  var nextId = 0;

  class Form {
    constructor() {
      this.id = "form-" + (++nextId);
      this.hidden = false;
      this.attached = false;
      this.reset = this.reset.bind(this);
      this.setData = this.setData.bind(this);
      this.handleInput = this.handleInput.bind(this);
      this.storeNode = this.storeNode.bind(this);
      this.addField = this.addField.bind(this);
      this.h = this.h.bind(this);
      this.shouldBeZite = this.shouldBeZite.bind(this);
      this.validate = this.validate.bind(this);
      this.handleCancelClick = this.handleCancelClick.bind(this);
      this.handleSubmitClick = this.handleSubmitClick.bind(this);
      this.handleDeleteClick = this.handleDeleteClick.bind(this);
      this.handleRadioClick = this.handleRadioClick.bind(this);
      this.renderField = this.renderField.bind(this);
      this.render = this.render.bind(this);
      this.reset();
    }

    reset() {
      this.data = {};
      this.data_original = {};
      this.inputs = {};
      this.invalid = {};
      this.nodes = {};
      this.fields = [];
      this.submitting = false;
      this.retryPublish = null;
      this.error = null;
    }

    setData(data) {
      this.data = data;
      this.data_original = JSON.parse(JSON.stringify(data));
      this.invalid = {};
      this.retryPublish = null;
      this.error = null;
    }

    handleInput(e) {
      this.data[e.target.name] = e.target.value;
      this.invalid[e.target.name] = false;
      this.error = null;
      return false;
    }

    storeNode(node) {
      if (node.attributes.for && node.attributes.for.value) {
        this.nodes[node.attributes.for.value + "-label"] = node;
      } else {
        this.nodes[node.attributes.name.value] = node;
      }
    }

    addField(type, id, title, props) {
      if (props.values && Array.isArray(props.values)) {
        if (props.values.length && !Array.isArray(props.values[0])) {
          props.values = props.values.map(function(key) { return [key, key]; });
        }
      }
      if (props.values && !Array.isArray(props.values) && typeof props.values === "object") {
        var arr = [];
        for (var key in props.values) {
          arr.push([key, props.values[key]]);
        }
        props.values = arr;
      }
      this.fields.push({type: type, id: id, title: title, props: props});
    }

    h(tag, props, childs) {
      if (props.name) this.inputs[props.name] = props;
      if (props.value == null) props.value = this.data[props.name];
      if (props.id == null) props.id = props.name;
      if (props.oninput == null) props.oninput = this.handleInput;
      props.afterCreate = this.storeNode;
      props.afterUpdate = this.storeNode;
      var errorId = this.id + "-" + props.name + "-error";
      if (props.name) {
        props.inert = this.submitting || !!this.retryPublish;
        props["aria-invalid"] = String(!!this.invalid[props.name]);
        props["aria-describedby"] = this.invalid[props.name] ? errorId : null;
      }
      if (!props.classes) props.classes = {};
      if (this.invalid[props.name] || this.invalid[props.for]) {
        props.classes.invalid = true;
      } else {
        props.classes.invalid = false;
      }
      if (this.invalid[props.name]) {
        return [
          h(tag, props, childs),
          h("div.invalid-reason", {id: errorId, key: errorId}, this.invalid[props.name])
        ];
      } else {
        return h(tag, props, childs);
      }
    }

    shouldBeZite(value) {
      if (!SiteRemoval.clean(value)) {
        return _("Invalid site address: only EpixNet addresses supported");
      }
    }

    validate() {
      var first = null;
      this.invalid = {};
      this.error = null;
      for (var name in this.inputs) {
        var props = this.inputs[name];
        var value = this.data[name];
        if (props.required && typeof value === "string") value = this.data[name] = value.trim();
        if (props.required && !value) {
          this.invalid[name] = _("This field is required");
        } else if (props.validate) {
          for (var check of [].concat(props.validate)) {
            this.invalid[name] = check(value);
            if (this.invalid[name]) break;
          }
        }
        if (!first && this.invalid[name]) first = name;
      }
      Page.projector.scheduleRender();
      if (first && this.nodes[first]) {
        // Wait for inline errors to be laid out before centering the field.
        window.requestAnimationFrame(() => {
          var field = this.nodes[first];
          if (!field) return;
          var control = field.querySelector(".radio") || field;
          control.focus({preventScroll: true});
          field.scrollIntoView({block: "center", inline: "nearest"});
        });
      }
      return !first;
    }

    static saveError(result) {
      if (result && (result.cancelled || result.notified)) return null;
      if (result && typeof result.retryPublish === "function") return result.error;
      return _("Could not save your changes. Please try again.");
    }

    // The wrapper sends no response when its confirmation is closed with X.
    // Leave the draft editable until consent, and ignore stale confirmations.
    // The write itself still checks the current community rules.
    static waitingForRules(form, resume) {
      form.rulesRequest = null;
      if (Page.local_storage.community_rules_version === User.COMMUNITY_RULES_VERSION) return false;
      var request = form.rulesRequest = {};
      var draft = JSON.stringify(form.data);
      var directory = Page.user.getUserDirectory();
      Page.user.ensureCommunityRules(accepted => {
        if (accepted && form.rulesRequest === request && !form.hidden &&
            directory === Page.user.getUserDirectory() && draft === JSON.stringify(form.data)) resume();
      });
      return true;
    }

    save(action, onSuccess) {
      if (this.submitting) return;
      if (!this.retryPublish && action !== this.deleteRow &&
          Form.waitingForRules(this, () => this.save(action, onSuccess))) return;
      this.submitting = true;
      this.error = null;
      Page.projector.scheduleRender();
      if (this.retryPublish) return this.retryPublish();
      action((result) => {
        this.submitting = false;
        this.retryPublish = result && result.retryPublish;
        if (result === "ok") {
          if (onSuccess) onSuccess();
          else this.hidden = true;
        } else {
          this.error = Form.saveError(result);
        }
        Page.projector.scheduleRender();
      });
    }

    renderError() {
      return this.error ? h("div.form-error", {role: "alert"}, this.error) : null;
    }

    handleCancelClick() {
      if (this.submitting) return false;
      this.rulesRequest = null;
      this.hidden = true;
      for (var key in this.data_original) {
        this.data[key] = this.data_original[key];
      }
      Page.projector.scheduleRender();
      return false;
    }

    handleSubmitClick() {
      if (!this.submitting && (this.retryPublish || this.validate())) this.save(this.saveRow);
      return false;
    }

    handleDeleteClick() {
      if (this.submitting || this.retryPublish) return false;
      Page.cmd("wrapperConfirm", [_("Are you sure you want to delete this item?"), _("Delete")], (answer) => {
        if (answer === 1 || answer === true) this.save(this.deleteRow);
      });
      return false;
    }

    handleRadioClick(e) {
      var id = e.currentTarget.attributes.for.value;
      this.data[id] = e.currentTarget.value;
      this.invalid[id] = false;
      this.error = null;
      Page.projector.scheduleRender();
      return false;
    }

    renderField(field) {
      // Fresh vnode properties per render: maquette diffs previous vs current
      // properties by reference, so mutating one persistent object makes every
      // classes change (the invalid highlight) invisible to it.
      var props = Object.assign({}, field.props);
      props.classes = Object.assign({}, field.props.classes);
      props.value = this.data[field.id];
      props.name = field.id;
      // The radio links below are built before this.h() defaults the id, and
      // their click handler reads the field from their `for` attribute. With
      // fresh props per render that default never reached them, so every
      // radio in an edit form threw on click and the edit kept the old value.
      if (props.id == null) props.id = field.id;
      var values = props.values;
      if (field.type === "radio") {
        return h("div.formfield",
          this.h("label.title", {for: field.id}, field.title),
          this.h("div.radiogroup", props, [
            values.map((kv) => {
              var key = kv[0];
              var value = kv[1];
              return [h("a.radio", {for: props.id, key: key, href: "#" + key, onclick: this.handleRadioClick, value: key, classes: {active: this.data[field.id] === key}}, value), " "];
            })
          ])
        );
      } else {
        return h("div.formfield",
          this.h("label.title", {for: field.id}, field.title),
          this.h("input.text", props)
        );
      }
    }

    render(classname) {
      if (classname === undefined) classname = "";
      // Keyed by the form instance so swapping between different listings'
      // forms recreates the tree (their event handlers differ, and maquette
      // refuses handler updates on an existing node).
      return h("div.form-takeover-container", {key: this, afterCreate: Animation.show, classes: {hidden: this.hidden}}, [
        h("div.form.form-takeover" + classname, {afterCreate: Animation.slideDown, exitAnimation: Animation.slideUp},
          this.fields.map(this.renderField),
          this.renderError(),
          h("a.cancel.link", {href: "#Cancel", onclick: this.handleCancelClick}, _("Cancel")),
          this.deleteRow && !this.retryPublish ? h("a.button.button-submit.button-outline", {href: "#Delete", onclick: this.handleDeleteClick}, _("Delete")) : null,
          h("a.button.button-submit", {href: "#Modify", onclick: this.handleSubmitClick, classes: {loading: this.submitting}},
            this.retryPublish ? _("Retry publishing") : _("Modify"))
        )
      ]);
    }
  }

  Object.assign(Form.prototype, LogMixin);
  window.Form = Form;

})();

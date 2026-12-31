(function() {

  // Weights apply only to classification, stars and ranking feedback.
  // Only verified community decisions can remove a listing.
  //
  // Phase 1 weights (no witness snapshot yet): editors carry editor_weight,
  // any paid name.epix directory carries member_weight, and everything else
  // carries ZERO. The zero for non-.epix directories is a security rule, not
  // a style choice: raw-address directories cost nothing to mint, so they get
  // no standing in any tally, quorum, or reporter count.

  var DEFAULTS = {
    editor_weight: 3,
    member_weight: 1,
    member_pattern: "\\.epix$",
    warn_net: 2,
    settle_weight: 3,
    adult_abs: 1.5,
    adult_frac: 0.35,
    mature_abs: 1,
    mature_frac: 0.5
  };

  var SEV_RANK = {"g": 0, "m": 1, "a": 2};
  var LABELS = {"g": "General", "m": "Mature", "a": "Adult"};
  // Report reasons describe HARM, never legal status. "Illegal" would import
  // a jurisdiction it does not name: on a global network almost anything is
  // unlawful somewhere, so that label lets a brigade truthfully report a
  // political xite, a harm-reduction guide or a gambling site and erase it
  // for everyone. Every reason here is one any reader can judge without
  // knowing any country's law, and the delisting ones turn on a victim or a
  // technical fact rather than a statute.
  //
  // Content that is unlawful in a particular place is a LOCAL matter: a node
  // operator's own filtering, the gateway's content filter, or a personal
  // mute. It is deliberately not something a global vote can act on.
  var REASONS = {
    "malware": "Malware",
    "abuse": "Abuse or exploitation of a person",
    "scam": "Scam or phishing",
    "dead": "Dead or broken",
    "spam": "Spam or duplicate"
  };

  class Trust {
    config() {
      var settings = Page.site_info && Page.site_info.content && Page.site_info.content.settings;
      var trust = (settings && settings.trust) || {};
      var conf = {};
      for (var key in DEFAULTS) {
        conf[key] = trust[key] !== undefined ? trust[key] : DEFAULTS[key];
      }
      return conf;
    }

    editors() {
      var settings = Page.site_info && Page.site_info.content && Page.site_info.content.settings;
      return (settings && settings.editors) || [];
    }

    isEditor(directory) {
      return this.editors().indexOf(directory) !== -1;
    }

    // Which directories count as paid member identities. Owner-tunable like
    // every other trust constant (the chain supports more TLDs than .epix);
    // the default stays the chain-registered .epix name.
    memberRegex() {
      var pattern = this.config().member_pattern;
      if (this._member_src !== pattern) {
        try {
          this._member_re = new RegExp(pattern);
        } catch (err) {
          this._member_re = new RegExp(DEFAULTS.member_pattern);
        }
        this._member_src = pattern;
      }
      return this._member_re;
    }

    weightOf(directory) {
      if (!directory) return 0;
      if (this.isEditor(directory)) return this.config().editor_weight;
      if (this.memberRegex().test(directory)) return this.config().member_weight;
      return 0;
    }

    sevRank(label) {
      return SEV_RANK[label] !== undefined ? SEV_RANK[label] : 0;
    }

    labelName(label) {
      return _(LABELS[label] || LABELS["g"]);
    }

    reasonName(reason) {
      return REASONS[reason] ? _(REASONS[reason]) : reason;
    }

    reasons() {
      return REASONS;
    }

    compute(rows, ratings, feedback, stars) {
      var conf = this.config();
      var byUri = {};
      var i, row, uri;

      var weights = {};
      var weightOf = (dir) => {
        if (weights[dir] === undefined) weights[dir] = this.weightOf(dir);
        return weights[dir];
      };

      for (i = 0; i < rows.length; i++) {
        row = rows[i];
        uri = row.directory + "_" + row.site_id;
        var declared = SEV_RANK[row.rating] !== undefined ? row.rating : "g";
        byUri[uri] = {
          uri: uri,
          row: row,
          declared: declared,
          votes: {g: 0, m: 0, a: 0, count: 0},
          star_count: 0,
          star_w: 0,
          remove: row.ballot?.remove || 0,
          keep: row.ballot ? row.ballot.total - row.ballot.remove : 0,
          dead_w: 0,
          spam_w: 0,
          submitter_w: weightOf(row.directory),
          evidence: {ratings: [], feedback: []}
        };
        // The submitter's declared rating is their own classification vote.
        byUri[uri].votes[declared] += byUri[uri].submitter_w;
      }

      for (i = 0; i < ratings.length; i++) {
        var vote = ratings[i];
        uri = vote.target_dir + "_" + vote.target_site_id;
        var vinfo = byUri[uri];
        if (!vinfo) continue;
        if (SEV_RANK[vote.label] === undefined) continue;
        if (vote.voter === vinfo.row.directory) continue;  // self-votes count nothing
        var vw = weightOf(vote.voter);
        vinfo.votes[vote.label] += vw;
        vinfo.votes.count++;
        vinfo.evidence.ratings.push({voter: vote.voter, label: vote.label, weight: vw});
      }

      for (const item of feedback) {
        const listing = byUri[item.target_dir + "_" + item.target_site_id];
        if (!listing || item.author === listing.row.directory) continue;
        if (item.reason === "dead") listing.dead_w += weightOf(item.author);
        else if (item.reason === "spam") listing.spam_w += weightOf(item.author);
        else continue;
        listing.evidence.feedback.push({author: item.author, reason: item.reason});
      }

      var star_seen = {};
      for (i = 0; i < stars.length; i++) {
        var star = stars[i];
        var sinfo = byUri[star.site_uri];
        if (!sinfo) continue;
        if (star.starrer === sinfo.row.directory) continue;
        // Count a star at most once per voter and address.
        var star_key = star.starrer + "|" + star.site_uri;
        if (star_seen[star_key]) continue;
        star_seen[star_key] = true;
        sinfo.star_count++;
        sinfo.star_w += weightOf(star.starrer);
      }

      for (uri in byUri) {
        var info = byUri[uri];
        info.net = info.remove - info.keep;

        // Community label: safety-biased weighted thresholds over external
        // votes plus the submitter's declared vote.
        var w_a = info.votes.a;
        var w_ma = info.votes.m + info.votes.a;
        var wt = info.votes.g + info.votes.m + info.votes.a;
        var external_w = wt - info.submitter_w;
        if (w_a >= conf.adult_abs && w_a >= conf.adult_frac * wt) {
          info.effective = "a";
        } else if (w_ma >= conf.mature_abs && w_ma >= conf.mature_frac * wt) {
          info.effective = "m";
        } else {
          info.effective = "g";
        }
        info.settled = external_w >= conf.settle_weight;

        if (info.net >= conf.warn_net) {
          info.state = "warned";
        } else if (info.settled && SEV_RANK[info.effective] > SEV_RANK[info.declared]) {
          info.state = "mislabeled";
        } else if (info.settled && info.effective === info.declared) {
          info.state = "verified";
        } else {
          info.state = "unverified";
        }
        info.caution = info.net > 0 && info.state !== "warned";
        info.sandbox = info.submitter_w <= 0;

        // Display severity is always the worse of declared and settled labels.
        if (info.settled && SEV_RANK[info.effective] > SEV_RANK[info.declared]) {
          info.severity = info.effective;
        } else {
          info.severity = info.declared;
        }

        if (info.state === "warned" || info.state === "mislabeled") {
          info.rank_mult = 0.25;
        } else if (info.state === "unverified") {
          info.rank_mult = info.sandbox ? 0.5 : 0.75;
        } else {
          info.rank_mult = 1;
        }

        var peers = Math.min(200, info.row.peers || 0);
        var star_term = 20 * Math.min(15, info.star_w);
        info.score = (peers + star_term) * info.rank_mult - 0.2 * info.dead_w - 0.1 * info.spam_w;
      }

      return byUri;
    }
  }

  window.Trust = new Trust();

})();

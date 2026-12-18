const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {h} = require('../js/lib/maquette.js');

function directory() {
  const noop = () => {};
  const page = {
    head: {active: 'popular'}, categories: [[1, 'Forums'], [12, 'Games'], [13, 'Adult']],
    languages: ['fr', 'en'], user: {}, projector: {scheduleRender: noop},
    local_storage: {filter_lang: {}, blocked_contributors: ['blocked.epix'], hide_adult: true},
    saveLocalStorage: noop, on_site_info: {then: noop}, on_loaded: {resolve: noop},
    handleLinkClick(e) { if (e.currentTarget.href === '?Home') page.site_lists.setFilterCategory(null); }
  };
  const context = vm.createContext({
    Page: page, h, LogMixin: {}, Time: {timestamp: () => 10000000},
    Site: class {
      constructor(row) { this.row = row; }
      render() { return h('div.site-card', {key: this.row.uri}, this.row.title); }
    },
    SiteAdd: class { render() { return null; } },
    SiteRemoval: {check: () => ({status: 'allowed'}), records: () => []},
    document: {addEventListener(name, listener) { page[name] = listener; }},
    setTimeout: fn => fn(), addEventListener: noop, removeEventListener: noop,
    innerWidth: 320, innerHeight: 640
  });
  context.window = context;
  for (const file of ['utils/Text', 'utils/Translate', 'utils/Prototypes', 'utils/Menu', 'utils/ItemList', 'SiteList', 'SiteLists']) {
    const filename = path.join(__dirname, '..', 'js', file + '.js');
    vm.runInContext(fs.readFileSync(filename, 'utf8'), context, {filename});
  }
  const lists = page.site_lists = new context.SiteLists();
  for (const [id, title] of page.categories) {
    const list = new context.SiteList({id, title, sites: []});
    lists.site_lists_db[id] = list;
    lists.site_lists.push(list);
  }
  lists.loaded = true;
  lists.filter_lang = page.local_storage.filter_lang;
  return page;
}

function row(id, fields = {}) {
  return {uri: String(id), title: 'Chess ' + id, directory: 'player.epix',
    language: 'en', category: 12, date_sort: 9999999, ...fields};
}

function find(tree, selector) {
  const children = (tree.children || []).flatMap(child => find(child, selector));
  return tree.vnodeSelector === selector ? [tree, ...children] : children;
}

function click(node) {
  node.properties.onclick({currentTarget: node.properties});
}

test('a category with no matches offers safe alternatives that clear just one filter', () => {
  const page = directory(), lists = page.site_lists;
  lists.rows = [row(1), row(2), row(3), row(4), row(5, {category: 1, language: 'fr'}),
    row(6, {directory: 'blocked.epix'}), row(7, {owner_hidden: true}), row(8),
    row(9, {category: 13, language: 'fr'})];
  lists.trust['8'] = {severity: 'a'};
  lists.setFilterCategory(12);
  click(find(lists.renderFilterLanguage(), 'button').find(node => node.properties.value === 'fr'));
  const empty = lists.render();
  assert.equal(find(empty, 'div.site-card').length, 0);
  assert.equal(find(empty, 'h2.empty-state-title')[0].text, 'No games in French');
  assert.equal(find(empty, 'div.empty-state-text')[0].text, '4 in other languages · 1 in other categories');
  assert.equal(find(empty, 'a.filter-chip')[0].properties['aria-label'], 'Remove Games');
  assert.equal(find(empty, 'button.filter-chip')[0].properties['aria-label'], 'Remove French');
  const allGames = find(empty, 'button.empty-action')[0];
  const french = find(empty, 'a.empty-action')[0];
  assert.equal(allGames.text, 'Show all 4 games');
  assert.equal(french.text, 'Browse French xites');
  click(french);
  assert.equal(lists.filter_category, null);
  assert.deepEqual(page.local_storage.filter_lang, {fr: true});
  assert.equal(find(lists.render(), 'span.browse-count')[0].text, '1 xite');
  lists.setFilterCategory(12);
  click(allGames);
  assert.equal(lists.filter_category, 12);
  assert.deepEqual(page.local_storage.filter_lang, {});
  assert.equal(page.local_storage.hide_adult, true);
  assert.equal(find(lists.render(), 'div.site-card').length, 4);
});

test('empty filtered views remain provisional while files are arriving', () => {
  const page = directory(), lists = page.site_lists;
  page.sync_visible = true;
  lists.setFilterCategory(12);
  lists.filter_lang.fr = true;
  assert.match(JSON.stringify(lists.render()), /More listings may appear/);
  lists.setFilterCategory(null);
  lists.setSearch('Chess');
  const search = JSON.stringify(lists.render());
  assert.match(search, /More listings may appear/);
  assert.doesNotMatch(search, /Nothing found|0 results/);
  page.sync_visible = false;
  assert.match(JSON.stringify(lists.render()), /Nothing found/);
});

test('Popular and New count the cards shown across categories and can expand a large category', () => {
  const page = directory(), lists = page.site_lists;
  lists.rows = Array.from({length: 110}, (_, i) => row(i));
  lists.rows.push(row(111, {category: 1, date_sort: 1}));
  lists.distribute();
  const count = () => find(lists.render(), 'span.browse-count')[0].text;
  assert.equal(count(), 'Showing 11 of 111 xites');
  click(find(lists.render(), 'button.more')[0]);
  assert.equal(count(), 'Showing 31 of 111 xites');
  page.head.active = 'new';
  lists.distribute();
  assert.equal(count(), 'Showing 30 of 110 xites');
  assert.equal(find(lists.render(), 'a.categoryname')[0].properties.href, '?New&category=12');
  lists.setFilterCategory(12);
  assert.equal(count(), 'Showing 100 of 110 xites');
  click(find(lists.render(), 'button.more')[0]);
  assert.equal(count(), '110 xites');
  assert.equal(find(lists.render(), 'div.site-card').length, 110);
  assert.equal(find(lists.render(), 'button.more').length, 0);
});

test('search finds displayed names, honors blocks, and reaches every match', () => {
  const page = directory(), lists = page.site_lists;
  page.head.active = 'search';
  lists.rows = Array.from({length: 106}, (_, i) => row(i, {date_sort: 1}));
  lists.rows.push(row(107, {claimed_by: 'owner.epix'}), row(108, {claimed_by: 'blocked.epix'}));
  lists.setSearch('PLAYER.epix chess');
  for (const shown of [50, 100, 107]) {
    const tree = lists.render();
    assert.equal(find(tree, 'div.site-card').length, shown);
    const summary = find(tree, 'div.search-summary')[0];
    assert.equal(summary.children[0].text, 'Search all xites');
    assert.ok(summary.children[1].text.includes(shown === 107 ? '107 results' : shown + ' of 107 results'));
    if (shown < 107) click(find(tree, 'button.more')[0]);
    else assert.equal(find(tree, 'button.more').length, 0);
  }
  lists.setSearch('owner.epix');
  assert.equal(find(lists.render(), 'div.site-card').length, 1);
  lists.setSearch('player.epix');
  assert.equal(find(lists.render(), 'div.site-card').length, 50);
});

test('language picker has a keyboard trigger and safety settings wait for preferences', () => {
  const page = directory(), lists = page.site_lists;
  const trigger = () => find(lists.renderToolbar(), 'button.toolbar-filter')[0];
  assert.equal(trigger().properties['aria-expanded'], 'false');
  click(trigger());
  assert.equal(trigger().properties['aria-expanded'], 'true');
  page.local_storage = null;
  lists.setHideAdult(false);
  assert.equal(lists.hide_adult, true);
});

test('the language menu moves focus inside, closes on Escape and respects tabbing away', () => {
  const page = directory(), lists = page.site_lists;
  const focused = [];
  const trigger = {
    isConnected: true, focus: () => focused.push('trigger'), contains: () => false,
    getBoundingClientRect: () => ({right: 260, bottom: 400, top: 360})
  };
  const popup = {
    style: {}, offsetWidth: 304, offsetHeight: 260, contains: () => false,
    querySelector: () => ({focus: () => focused.push('inside')})
  };
  function open() {
    lists.handleFiltersClick({currentTarget: trigger});
    lists.menu_filters.render('.filter').properties.afterCreate(popup);
  }
  open();
  assert.equal(popup.style.left, '8px');
  assert.equal(popup.style.top, '94px');
  page.keydown({key: 'Escape', preventDefault() {}});
  assert.equal(lists.menu_filters.visible, false);
  assert.deepEqual(focused, ['inside', 'trigger']);
  open();
  page.focusin({target: {}});
  assert.equal(lists.menu_filters.visible, false);
  assert.deepEqual(focused, ['inside', 'trigger', 'inside']);
});

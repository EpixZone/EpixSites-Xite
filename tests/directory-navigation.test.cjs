const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {h} = require('../js/lib/maquette.js');

function directory(route, timers = {}) {
  const noop = () => {};
  const context = vm.createContext({
    EpixFrame: class {
      constructor() { this.init(); }
      log() {}
      cmd(command, args, done) {
        if (command === 'wrapperGetLocalStorage') done({filter_lang: {fr: true}, hide_adult: false});
        if (command === 'wrapperPushState' || command === 'wrapperReplaceState') this.url = args[2];
      }
    },
    maquette: {h, createProjector: () => ({replace: noop, scheduleRender: noop})},
    base: {href: 'http://localhost/?' + route}, $: noop,
    document: {querySelector: noop, body: {classList: {add: noop, remove: noop}}},
    setInterval: noop, setTimeout: fn => fn(), requestAnimationFrame: fn => fn(), scroll: noop,
    ...timers,
    User: class { setAuthAddress() {} }, Menu: class {}, LogMixin: {}, Animation: {},
    Time: {timestamp: () => 10000000}, isEmpty: object => !Object.keys(object).length,
    SiteRemoval: {clean: address => address, check: () => ({status: 'allowed'}), records: () => []}
  });
  context.window = context;
  for (const name of ['utils/Deferred', 'utils/Text', 'utils/Translate', 'utils/Form', 'utils/ItemList',
    'Head', 'Site', 'SiteList', 'SiteAdd', 'SiteLists', 'EpixSites']) {
    const file = path.join(__dirname, '..', 'js', name + '.js');
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, {filename: file});
  }

  const page = context.Page;
  const settings = {categories: [[1, 'Forums'], [12, 'Games']], languages: ['fr', 'en']};
  page.site_info = {cert_user_id: 'reader.epix@xid.epix', content: {settings}};
  const lists = page.site_lists;
  lists.rows = [
    {uri: 'old', title: 'Books', category: 1, language: 'fr', date_sort: 1},
    {uri: 'recent', title: 'Chess', category: 12, language: 'fr', date_sort: 9999999}
  ];
  lists.loaded = true;
  lists.update = () => lists.distribute();
  page.on_site_info.resolve();
  return page;
}

test('the footer spans gaps in user downloads and triggers one last read', () => {
  const timers = new Map();
  const page = directory('Home', {
    setTimeout(fn, delay) { timers.set(fn, delay); return fn; },
    clearTimeout(fn) { timers.delete(fn); }
  });
  let reads = 0;
  page.site_lists.scheduleUpdate = () => reads++;
  const banner = () => page.head.renderSyncBanner();
  assert.equal(banner(), null);
  const path = 'data/users/reader.epix/sites.json';
  page.updateSyncState({event: ['file_added', path], tasks: 0});
  assert.ok(banner());
  page.updateSyncState({event: ['file_done', path], peers_serving: 3});
  assert.match(JSON.stringify(banner()), /1 file · 3 peers/);
  assert.doesNotMatch(JSON.stringify(banner()), /reader.epix/);
  page.updateSyncState({tasks: 1});
  assert.equal(timers.size, 1, 'a stalled task cannot leave the footer up indefinitely');
  page.updateSyncState({tasks: 0});
  assert.ok(banner());
  page.site_lists.num_total = 2;
  page.updateSyncState({event: ['file_added', 'data/users/reader.epix/data.json'], tasks: 0, bad_files: 0});
  assert.equal(timers.size, 1);
  const [[finish, idleDelay]] = timers;
  assert.ok(idleDelay < 2000, 'a trailing file announcement must not restart the connection wait');
  finish();
  assert.equal(reads, 1);
  assert.equal(banner(), null);
});

test('the footer dismisses itself even with stale missing files and a pending refresh', () => {
  const timers = new Map();
  const page = directory('Home', {
    setTimeout(fn, delay) { timers.set(fn, delay); return fn; },
    clearTimeout(fn) { timers.delete(fn); }
  });
  const lists = page.site_lists;
  lists.num_total = 2;
  const banner = () => page.head.renderSyncBanner();
  const file = {event: ['file_done', 'data/users/reader.epix/sites.json'], tasks: 0, bad_files: 1};
  page.updateSyncState(file);
  assert.equal(banner(), null, 'one background file stays quiet');
  page.updateSyncState(file);
  assert.ok(banner());
  const [[idle, delay]] = timers;
  assert.ok(delay >= 3500 && delay <= 5000, 'span a pause between batches, then stop waiting');
  page.updateSyncState({tasks: 0, bad_files: 1, peers: 20});
  assert.ok(timers.has(idle), 'repeated status cannot keep the banner alive');
  timers.delete(idle);
  idle();
  assert.ok(lists.update_timer, 'one final read is queued');
  assert.equal(banner(), null);
  lists.updating = true;
  assert.equal(banner(), null);
  page.updateSyncState({tasks: 0, bad_files: 0});
  assert.equal(banner(), null);
});

test('recovered xID trust or fewer deferred xites refresh the directory without a file event', () => {
  const page = directory('Home');
  let reads = 0;
  page.site_lists.scheduleUpdate = () => reads++;
  const send = (state, deferred_xites) => page.onRequest('setServerInfo', {
    params: {xid_trust: {state, deferred_xites}}
  });
  send('establishing', 2);
  send('anchored', 2);
  send('anchored', 2);
  assert.equal(reads, 1);
  send('anchored', 0);
  assert.equal(reads, 2);
});

test('directory tabs leave a category and apply the selected view across categories', () => {
  const page = directory('Home');
  const lists = page.site_lists;
  const tabs = page.head.render().children.find(node => node.vnodeSelector === 'div.head-tabs');
  for (const [label, href] of [['New', '?New'], ['Popular', '?Home'], ['Flagged', '?Flagged']]) {
    page.setUrl('?Category:12:Games');
    assert.equal(lists.site_lists_db[1].isHidden(), true);
    assert.equal(lists.site_lists_db[12].isHidden(), false);
    const link = tabs.children.find(node => node.text === label).properties;
    assert.equal(link.href, href);
    link.onclick({currentTarget: {search: link.href}});
    assert.equal(page.url, href.slice(1));
    assert.equal(page.head.active, label.toLowerCase());
    assert.equal(lists.filter_category, null);
    if (label !== 'Flagged') assert.equal(lists.site_lists_db[1].sites.length, label === 'New' ? 0 : 1);
  }
});

test('Popular still clears the category after navigating back from Home', () => {
  const page = directory('Category:12:Games');
  page.setUrl('?Home');
  page.onRequest('wrapperPopState', {params: {state: {url: 'Category:12:Games'}}});
  assert.equal(page.site_lists.filter_category, 12);
  page.setUrl('?Home');
  assert.equal(page.site_lists.filter_category, null);
});

test('search covers all dates and clearing it restores the tab and category', () => {
  for (const [route, tab, category] of [
    ['Home', 'popular', null], ['New', 'new', null], ['New&category=12', 'new', 12],
    ['Category:12:Games', 'popular', 12], ['Flagged', 'flagged', null]
  ]) {
    const page = directory(route);
    const lists = page.site_lists;
    page.head.setSearch('Bo');
    page.head.setSearch('Books');
    assert.equal(page.head.active, 'search');
    assert.equal(lists.filter_category, null);
    assert.equal(lists.search_list.items.length, 1);
    assert.equal(lists.search_list.items[0].row.title, 'Books');
    page.head.handleSearchClear();
    assert.equal(page.head.active, tab);
    assert.equal(lists.filter_category, category);
    assert.equal(lists.search_text, '');
    assert.equal(lists.site_lists_db[1].sites.length, tab === 'new' ? 0 : 1);
  }
});

test('Back restores the original search context and direct search URLs clear to Popular', () => {
  const page = directory('Search:Books');
  page.head.handleSearchClear();
  assert.equal(page.head.active, 'popular');
  page.setUrl('?New');
  page.head.setSearch('Chess');
  const state = {...page.history_state};
  page.setUrl('?Flagged');
  page.head.setSearch('Books');
  page.onRequest('wrapperPopState', {params: {state}});
  page.head.handleSearchKeydown({keyCode: 27});
  assert.equal(page.head.active, 'new');
});

test('the content filter waits for the saved preference on startup', () => {
  const page = directory('Home');
  const button = () => page.head.render().children.find(n => n.vnodeSelector === 'div.head-inner')
    .children.find(n => n.vnodeSelector === 'button.adult-filter.tip').properties;
  page.on_local_storage.resolved = false;
  assert.equal(button().disabled, true);
  page.head.handleAdultClick();
  assert.equal(page.site_lists.hide_adult, false);
  page.on_local_storage.resolved = true;
  assert.equal(button().disabled, false);
  page.head.handleAdultClick();
  assert.equal(page.site_lists.hide_adult, true);
});

test('publishing returns to Popular without changing language or adult filters', () => {
  for (const route of ['Category:12:Games', 'Search:Chess', 'New']) {
    const page = directory(route);
    const lists = page.site_lists;
    const add = lists.site_add;
    lists.state = 'siteadd';
    add.form.setData({address: 'sudoku.epix', title: 'Sudoku', description: 'Daily puzzles',
      category: '12', rating: 'g', language: 'fr'});
    add.render();
    let publish;
    page.user.editRecord = (collection, key, fields, deleted, done) => { publish = done; };
    add.handleSubmit();
    assert.equal(page.history_state.url, route);
    publish('ok');
    assert.equal(page.url, 'Home');
    assert.equal(page.head.active, 'popular');
    assert.equal(lists.state, null);
    assert.equal(lists.filter_category, null);
    assert.equal(page.head.search_text, '');
    assert.equal(lists.search_text, '');
    assert.deepEqual(lists.filter_lang, {fr: true});
    assert.equal(lists.hide_adult, false);
    assert.equal(lists.site_lists_db[1].sites.length, 1);
  }
});

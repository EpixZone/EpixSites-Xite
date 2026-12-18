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
    document: {body: {classList: {add: noop, remove: noop}}},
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
  const timers = new Set();
  const page = directory('Home', {
    setTimeout(fn) { timers.add(fn); return fn; },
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
  assert.equal(timers.size, 0);
  page.updateSyncState({tasks: 0});
  assert.ok(banner());
  assert.equal(timers.size, 1);
  for (const finish of timers) finish();
  assert.equal(reads, 1);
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

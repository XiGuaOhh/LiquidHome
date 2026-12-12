import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { testSandbox } from './test-env.mjs';

function part(file, start, end) {
    const text = readFileSync(file, 'utf8');
    const from = text.indexOf(start);
    const to = text.indexOf(end, from);
    assert.ok(from >= 0 && to > from, 'Missing function in ' + file + ' at ' + start);
    return text.slice(from, to);
}

class Element {
    children = [];
    dataset = {};
    classList = { add() {}, toggle() {} };
    handlers = {};
    isConnected = true;
    setAttribute() {}
    addEventListener(event, fn) { this.handlers[event] = fn; }
    removeEventListener(event) { delete this.handlers[event]; }
    append(...items) { for (const item of items) this.appendChild(item); }
    appendChild(item) { this.children.push(item); item.parent = this; }
    insertBefore(item) { this.children.unshift(item); item.parent = this; }
    remove() { this.isConnected = false; this.parent.children.splice(this.parent.children.indexOf(this), 1); }
    get lastElementChild() { return this.children.at(-1); }
    get childNodes() { return this.children; }
    getBoundingClientRect() { return { top: 0 }; }
    set textContent(value) { this.text = value; this.children = []; }
    get textContent() { return this.text; }
    cloneNode() { const copy = new Element(); copy.textContent = this.text; return copy; }
    scrollIntoView() { this.scrolled = true; }
    scrollTo({ top }) { this.scrollTop = top; }
    set innerHTML(value) {
        this.children = [];
        // Fixture has 12 equal sized paragraphs.
        if (value === 'novel') {
            for (let i = 0; i < 12; i++) {
                const child = new Element();
                child.textContent = String(i).padEnd(300, '字');
                this.appendChild(child);
            }
        }
    }
}

function checkToasts() {
    const source = part('public/js/glass.js', 'var toastBox = null;', '/* ------------------------------------------------------------ shared music');
    for (const fourthAt of [2500, 2600, 2800, 3029, 3030, 3100]) {
        let now = 0;
        const timers = [];
        const context = vm.createContext({
            document: { body: new Element(), createElement: () => new Element() },
            icon: () => '', I: {}, esc: String, SITE_NAME: 'CI', reduced: () => false,
            setTimeout: (fn, ms) => timers.push({ at: now + ms, fn }),
        });
        function advance(time) {
            while (timers.sort((a, b) => a.at - b.at).length && timers[0].at <= time) {
                const task = timers.shift();
                now = task.at;
                task.fn();
            }
            now = time;
        }
        vm.runInContext(source, context);
        for (const time of [0, 1000, 2000, fourthAt]) {
            advance(time);
            vm.runInContext('toast("hello")', context, { timeout: 250 });
            assert.ok(context.toastBox.children.length <= 3);
        }
        advance(7000);
        assert.equal(context.toastBox.children.length, 0);
    }
}

async function checkEditorLoading() {
    const file = 'public/admin/assets/admin-app.js';
    const nodes = new Map();
    const $ = (selector) => {
        if (!nodes.has(selector)) nodes.set(selector, new Element());
        return nodes.get(selector);
    };
    const queue = [];
    let writes = 0;
    const context = vm.createContext({
        $, window: new Element(), toast() {}, esc: String,
        request: (path, options) => {
            if (options) {
                writes++;
                assert.equal(options.json.version, 'new');
                throw new Error('409');
            }
            return new Promise((resolve, reject) => queue.push({ resolve, reject }));
        },
    });
    vm.runInContext(part(file, 'const state = {', 'function fmtBytes') + part(file, 'function setAlbumsDirty(', 'async function loadInteractions(')
        + 'bindPhotoEvents(); this.data = state;', context);
    const add = $('#newAlbumBtn');
    const save = $('#saveAlbumsBtn');
    const failure = context.loadPhotos();
    queue.shift().reject(new Error('503'));
    await assert.rejects(failure, /503/);
    assert.ok(save.disabled && add.disabled);
    add.handlers.click();
    await save.handlers.click();
    assert.equal(writes, 0);
    assert.equal(context.data.albums.length, 0);

    for (const broken of [null, [null], [{ photos: [{}] }], [{ timeline: {} }]]) {
        const invalid = context.loadPhotos();
        queue.shift().resolve({ version: 'bad', data: broken });
        await assert.rejects(invalid, /不完整/);
        assert.ok(save.disabled && add.disabled);
    }
    const old = context.loadPhotos();
    const fresh = context.loadPhotos();
    queue[1].resolve({ version: 'new', data: [] });
    await fresh;
    assert.ok(!save.disabled && !add.disabled);
    add.handlers.click();
    queue[0].resolve({ version: 'old', data: [] });
    await old;
    await context.loadPhotos();
    assert.equal(queue.length, 2, 'Switching tabs must keep unsaved changes');
    await save.handlers.click();
    assert.equal(context.data.albums.length, 1);
    assert.ok(context.data.albumsDirty);
    assert.equal(writes, 1);
}

function checkNovel() {
    const records = new Map();
    const context = vm.createContext({
        window: {}, localStorage: { getItem: (k) => records.get(k), setItem: (k, v) => records.set(k, v) },
        document: { createElement: () => new Element() },
        linkifyBareUrls() {}, enhanceReaderContent() {}, buildTocBlock() {},
        clearTimeout, setTimeout, requestAnimationFrame: (fn) => fn(),
        headerRefs: {}, parent: new Element(), byline: new Element(), hero: new Element(), banner: null, divider: new Element(),
        scrollElement: Object.assign(new Element(), { scrollHeight: 200, clientHeight: 100, scrollTop: 0 }),
        post: { id: 'novel', content: 'novel', novel_mode: true, chars_per_page: 300 },
    });
    vm.runInContext(readFileSync('public/js/site-library.js', 'utf8'), context);
    context.window.SiteLibrary.safeHtml = String;
    const file = 'public/js/post-tools.js';
    const source = part(file, 'var saved = window.SiteLibrary.progress(', '// Action bindings')
        + part(file, "var content = document.createElement('div');", 'return cleanup;');
    function open() {
        context.scrollElement.scrollTop = 0;
        vm.runInContext(source, context);
    }
    open();
    for (let i = 0; i < 9; i++) context.nextPage.handlers.click();
    const progress = () => context.window.SiteLibrary.progress('novel').novel;
    assert.equal(progress().page, 9);
    context.scrollElement.scrollTop = 61;
    context.scrollElement.handlers.scroll();
    context.cleanup();
    assert.equal(progress().ratio, .61);
    open();
    assert.equal(context.pageIndex, 9);
    context.resumeBtn.handlers.click();
    assert.equal(context.scrollElement.scrollTop, 61);
    context.cleanup();
    context.post.chars_per_page = 600;
    open();
    assert.equal(context.pageIndex, 4);
    context.resumeBtn.handlers.click();
    assert.ok(context.content.childNodes[1].scrolled);
    assert.ok(context.content.childNodes[1].textContent.startsWith('9'));
}

async function checkDemo() {
    const sandbox = testSandbox();
    try {
        const out = join(sandbox.dir, 'demo');
        execFileSync(process.execPath, ['scripts/build-demo.mjs', out], { env: sandbox.env, windowsHide: true });
        assert.match(readFileSync(join(out, 'admin/dashboard.html'), 'utf8'), /id="createBackupBtn" disabled/);
        const initial = [{ id: 'a', published: false }, { id: 'b', published: true }, { id: 'c', published: false }];
        const stored = new Map([['lh_demo_v4_posts', JSON.stringify(initial)], ['lh_demo_v4_photos', '[]']]);
        const window = { fetch: () => assert.fail('Unexpected real fetch') };
        const localStorage = { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v) };
        vm.runInNewContext(readFileSync(join(out, 'demo-mock.js'), 'utf8'), {
            window, URL, Response, localStorage, navigator: {}, document: new Element(),
            location: new URL('http://localhost/admin/dashboard.html'),
        });
        const post = (action, data) => window.fetch('api.php?action=' + action, { method: 'POST', body: JSON.stringify(data) });
        const read = async () => (await (await window.fetch('api.php?action=get_all_posts')).json()).data;
        const ids = ['a', 'c'];
        for (const published of [true, false]) {
            assert.equal((await post('batch_update_posts_status', { ids, published })).status, 200);
            assert.deepEqual((await read()).map((p) => p.published), [published, true, published]);
        }
        assert.equal((await post('batch_delete_posts', { ids })).status, 200);
        assert.deepEqual(await read(), [initial[1]]);
        assert.equal((await post('unsupported_action', {})).status, 501);
        const version = (await (await window.fetch('photo-wall.php')).json()).version;
        const save = () => window.fetch('photo-wall.php', { method: 'POST', body: JSON.stringify({ version, albums: [{ title: 'Demo' }] }) });
        assert.equal((await save()).status, 200);
        assert.equal((await save()).status, 409);
        localStorage.setItem = () => { throw Error('quota'); };
        assert.equal((await post('batch_delete_posts', { ids: ['b'] })).status, 500);
        assert.deepEqual(await read(), [initial[1]]);
    } finally {
        sandbox.cleanup();
    }
}

checkToasts();
await checkEditorLoading();
checkNovel();
await checkDemo();
console.log('[PASS] F02/F05/F16/F17 stale reads, animation boundaries, repagination and built demo');

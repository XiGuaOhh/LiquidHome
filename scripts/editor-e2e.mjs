import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Run the site's album rendering, URL selection and lightbox with each runtime's real catalog links.
function openCarouselPhoto(albums, search, expected) {
    const js = readFileSync(new URL('../public/js/pages.js', import.meta.url), 'utf8');
    const part = (from, to) => {
        const start = js.indexOf('function ' + from + '(');
        const end = js.indexOf('function ' + to + '(', start);
        assert.ok(start >= 0 && end > start);
        return js.slice(start, end);
    };
    const element = () => ({
        style: {}, classList: { add() {} }, setAttribute() {}, focus() {}, appendChild() {}, querySelector() {},
        addEventListener(type, handler) { this[type] = handler; },
    });
    const card = { ...element(), getAttribute: () => '0' };
    const original = {}, lightboxImage = {};
    const context = {
        URLSearchParams, location: { search }, albums, lightboxImage, lightbox: element(),
        albumGrid: { isConnected: true, querySelector: () => card, querySelectorAll: () => [card] },
        document: { createElement: element, getElementById: () => original },
        window: { SiteLibrary: { safeUrl: url => url }, SiteUX: { openDialog() {} }, scrollTo() {} },
        galleryName: element(), galleryCount: element(), gallery: element(), albumList: element(), photoGrid: element(),
        lightboxCaption: null, lightboxCounter: null, previousPhoto: null, nextPhoto: null,
        filterAlbums() {}, renderTimelineNav() {}, observeTimeline() {},
    };
    vm.runInNewContext(part('displayCaption', 'filterAlbums') + part('getTimelinePhotos', 'renderTimelineNav')
        + part('appendTimeline', 'imageTag') + 'bindCards();', context, { timeout: 1000 });
    assert.equal(original.href, expected);
    assert.equal(lightboxImage.src, expected);
}

// Shared across PHP files, SQLite and local D1/R2.
export async function checkEditor(admin, csrf) {
    const headers = { 'X-CSRF-Token': csrf };
    const wall = '/admin/photo-wall.php';
    const api = '/admin/api.php?action=';
    function expect(res, code = 200) {
        assert.equal(res.status, code, res.text().slice(0, 300));
        return res.json();
    }
    const get = async (path) => expect(await admin.request('GET', path));
    const post = async (path, json, code) => expect(await admin.request('POST', path, { headers, json }), code);
    const restore = async (data, code) => {
        const checksum = createHash('sha256').update(JSON.stringify(data)).digest('hex');
        const bundle = { format: 'liquidhome-backup-v1', checksum, data };
        const body = new FormData();
        body.append('csrf_token', csrf);
        body.append('backup', new Blob([JSON.stringify(bundle)], { type: 'application/json' }), 'editor.json');
        return expect(await admin.request('POST', api + 'restore_backup', { headers, body }), code);
    };

    const original = await get(wall);
    const photo = (p, i) => ({ id: p + i, url: 'uploads/photo_wall/' + p + i + '.jpg', caption: '图 ' + i });
    const albums = Array.from({ length: 101 }, (_, i) => ({
        id: 'album' + i, title: '册 ' + i, date: '', description: '', photos: [], timeline: [],
    }));
    albums[0].photos = Array.from({ length: 1001 }, (_, i) => photo('direct', i));
    albums[0].timeline = Array.from({ length: 301 }, (_, i) => ({
        id: 'node' + i, date: '', title: '节点 ' + i, description: '', photos: [],
    }));
    albums[0].timeline[0].photos = Array.from({ length: 1001 }, (_, i) => photo('archive', i));
    await restore({ photos: albums });
    const loaded = await get(wall);
    assert.deepEqual(loaded.data, albums);
    assert.match(loaded.version, /^[a-f0-9]{64}$/);
    albums[0].title = '仅编辑标题';
    const saved = await post(wall, { albums, version: loaded.version });
    const { version } = saved;
    assert.notEqual(version, loaded.version);
    assert.deepEqual((await get(wall)).data, albums);
    await post(wall, { albums: [] }, 409);
    await post(wall, { albums: [], version: loaded.version }, 409);
    for (const invalid of [{}, [{ title: 'Invalid', photos: [null] }], [{ title: 'Invalid', timeline: {} }]]) {
        await post(wall, { albums: invalid, version }, 422);
        await restore({ photos: invalid }, 422);
    }
    const tooMany = Array.from({ length: 5001 }, (_, i) => ({ id: 'a' + i, title: 'x' }));
    await post(wall, { albums: tooMany, version }, 422);
    await restore({ photos: tooMany }, 422);
    const tooLarge = [{ title: 'Large', photos: Array(8200).fill({ url: 'uploads/photo_wall/big.jpg', caption: 'a'.repeat(200) }) }];
    assert.ok(Buffer.byteLength(JSON.stringify(tooLarge)) > 1_999_000);
    assert.ok(Buffer.byteLength(JSON.stringify(tooLarge)) < 2 ** 21 - 1024);
    await post(wall, { albums: tooLarge, version }, 422);
    await restore({ photos: tooLarge }, 422);
    assert.deepEqual((await get(wall)).data, albums, 'Rejected changes must preserve every photo and association');

    const a = photo('direct', 1), b = photo('archive', 2);
    const mixed = [{ id: 'mixed', title: 'Mix', photos: [a], timeline: [{ id: 'n', title: 'Node', photos: [b] }] }];
    const after = await post(wall, { albums: mixed, version });
    const { catalog } = (await get('/admin/home-carousel.php')).data;
    assert.equal(catalog.albums[0].count, 2);
    assert.equal(catalog.albums[0].nodes[0].count, 1);
    assert.deepEqual(catalog.photos.map((p) => p.url), [b.url, a.url]);
    for (const p of catalog.photos) {
        const q = new URL(p.link, 'http://localhost/').searchParams;
        assert.equal(q.get('album'), 'mixed');
        assert.equal([b, a][Number(q.get('photo'))].url, p.url);
        assert.equal([a, b].find((ph) => ph.id === q.get('photo_id')).url, p.url);
        openCarouselPhoto(mixed, q.toString(), p.url);
        const legacy = new URLSearchParams(q);
        legacy.delete('photo_id');
        openCarouselPhoto(mixed, legacy.toString(), p.url);
        q.set('photo', String(1 - Number(q.get('photo'))));
        openCarouselPhoto(mixed, q.toString(), p.url);
    }
    await post(wall, { albums: original.data, version: after.version });
    assert.deepEqual((await get(wall)).data, original.data);

    let id = '';
    const getPost = async () => (await get(api + 'get_post&id=' + id)).data;
    const markdown = (raw) => ({
        id, title: '原文', format: 'markdown', content_md: raw, content: '<p>' + raw + '</p>', published: false,
    });
    const prefix = '\n    code\n中文🌐';
    const raw = prefix + 'x'.repeat(200000 - Array.from(prefix).length - 3) + '尾  ';
    for (const source of [raw.slice(0, -1), raw]) {
        const result = await post(api + 'save_post', markdown(source));
        if (!id) id = result.data.id;
        assert.equal(result.data.id, id);
        const read = await getPost();
        assert.equal(read.content_md, source);
        assert.ok(read.content.includes('尾'));
    }
    const existing = await getPost();
    await post(api + 'save_post', markdown(raw + '!'), 422);
    await post(api + 'save_post', markdown('🌐'.repeat(200000)), 422);
    await restore({ posts: [markdown(raw + '!')] }, 422);
    assert.deepEqual(await getPost(), existing, 'Oversize Markdown must not change any fields');
    await post(api + 'delete_post', { id });
    console.log('[PASS] F01/F02/F03/F10 album restore, CAS, carousel and Markdown round-trips');
}

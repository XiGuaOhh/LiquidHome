import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

function sign(data, php) {
    const serialized = php
        ? JSON.stringify(data, null, 4).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
        : JSON.stringify(data);
    return { data, format: 'liquidhome-backup-v1', checksum: createHash('sha256').update(serialized).digest('hex') };
}

export async function checkBackup(admin, csrf, runtime) {
    const api = '/admin/api.php?action=';
    const fav = '/admin/favorability.php?action=';
    const hist = '/admin/content-history.php?action=';
    const headers = { 'X-CSRF-Token': csrf };
    const check = (r, status = 200) => {
        assert.equal(r.status, status, r.text().slice(0, 300));
        return r.json();
    };
    const post = async (path, json, status) => check(await admin.request('POST', path, { headers, json }), status);
    const get = async path => check(await admin.request('GET', path)).data;
    const restore = async (bundle, status) => {
        const body = new FormData();
        body.append('csrf_token', csrf);
        body.append('backup', new Blob([JSON.stringify(bundle)], { type: 'application/json' }), 'test.json');
        return check(await admin.request('POST', api + 'restore_backup', { body, headers }), status);
    };
    const tiers = [{ min: 0, label: '唯一', message: '保留此条' }];
    await post(fav + 'save_rules', { rules: { tiers } });
    const before = await get(api + 'get_admin_content');
    assert.deepEqual(before.favorability_rules.tiers, tiers);
    await post(api + 'save_content', { site_name: 'Rule test' });
    assert.deepEqual(await get(api + 'get_admin_content'), { ...before, site_name: 'Rule test' });
    await post(api + 'save_content', { site_name: before.site_name });

    const prefix = '友'.repeat(80);
    const users = ['a', 'b', '🌐'.repeat(20)].map((suffix, i) => ({ username: prefix + suffix, score: 13 + i }));
    const verify = async () => {
        for (const { username, score } of users) {
            const record = await get(fav + 'query&username=' + encodeURIComponent(username));
            assert.equal(record?.username, username);
            assert.equal(record.score, score);
        }
    };
    for (const user of users) await post(fav + 'save', user);
    await post(fav + 'save', { username: users[2].username + '!', score: 0 }, 422);
    const backup = await post(api + 'export_backup', { note: 'roundtrip' });
    const bundle = check(await admin.request('GET', api + 'download_backup&file=' + backup.data.filename));
    assert.equal(bundle.source, runtime);
    assert.equal(bundle.format_version, 1);
    assert.equal(sign(bundle.data, runtime === 'php').checksum, bundle.checksum);
    const change = () => post(fav + 'save', { ...users[0], score: 0 });
    await change();
    const snap = (await get(hist + 'list')).find(h => h.kind === 'favorability');
    await post(hist + 'restore', { id: snap.id });
    await verify();
    await change();
    await restore(bundle);
    await verify();

    // A long restored ID must still select the same record on the next ordinary save.
    const migrated = { id: 'm'.repeat(120), title: 'Original', content: '<p>text</p>', published: true,
        tags: Array.from({ length: 50 }, (_, i) => 'tag-' + i) };
    const foreign = data => sign(data, runtime !== 'php');
    await restore(foreign({ posts: [migrated] }));
    const renamed = { ...migrated, title: 'Renamed' };
    await post(api + 'save_post', renamed);
    const readPosts = () => get(api + 'get_all_posts');
    const beforeInvalid = await readPosts();
    assert.equal(beforeInvalid.length, 1);
    for (const [key, value] of Object.entries(renamed)) assert.deepEqual(beforeInvalid[0][key], value);
    const excess = { ...migrated, tags: [...migrated.tags, 'extra'] };
    await post(api + 'save_post', excess, 422);
    for (const invalid of [null, { id: 'bad id' }, migrated, { ...excess, id: 'overflow' }]) {
        await restore(foreign({ posts: [migrated, invalid], favorability: [] }), 422);
    }
    await restore(foreign({ posts: [migrated], content: null }), 422);
    assert.deepEqual(await readPosts(), beforeInvalid);
    await verify();
    await restore(foreign({ posts: bundle.data.posts }));

    // Old opposite-runtime v1, including empty maps/lists and historical count-only UV.
    const php = runtime !== 'php';
    const hash = 'a'.repeat(64);
    const data = {
        favorability: bundle.data.favorability,
        music: php ? [] : {},
        stats: { '2026-01-01': { pv: 13, ...(php ? { uv: [hash] } : { uv_count: 8, uv_hashes: [] }) } },
    };
    await change();
    await restore(sign(data, php));
    await verify();
    const row = (await get(api + 'get_stats')).find(d => d.date === '2026-01-01');
    assert.equal(row.uv, php ? 1 : 8);
    const tampered = sign(data, php);
    data.favorability = [{ ...users[0], score: 0 }];
    await restore(tampered, 422);
    data.favorability.push({ username: prefix + 'A ', score: 85 });
    await restore(sign(data, php), 422);
    await verify();
    console.log('[PASS] F07/F08/F09 long names, conflicts, rule preservation, v1 checksums and UV');
}

// Exchange only in-memory exports from the two freshly installed test sites.
// The normal single-runtime test commands need no partner or external files.
let exchanged = false;
export async function exchangeBackup(admin, csrf) {
    if (exchanged || !process.argv.includes('--exchange')) return;
    exchanged = true;
    const headers = { 'X-CSRF-Token': csrf };
    const api = '/admin/api.php?action=';
    const dump = async () => {
        const { data } = (await admin.request('POST', api + 'export_backup', { json: {}, headers })).json();
        return (await admin.request('GET', api + 'download_backup&file=' + data.filename)).text();
    };
    const own = await dump();
    const foreign = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Timed out waiting for isolated peer export')), 90000);
        process.once('message', value => { clearTimeout(timer); resolve(value); });
        process.send(own);
    });
    const expected = JSON.parse(foreign);
    assert.notEqual(JSON.parse(own).source, expected.source);
    for (const raw of [foreign, own]) {
        const body = new FormData();
        body.append('csrf_token', csrf);
        body.append('backup', new Blob([raw], { type: 'application/json' }), 'peer.json');
        const r = await admin.request('POST', api + 'restore_backup', { body, headers });
        assert.equal(r.status, 200, r.text().slice(0, 300));
        const { data } = JSON.parse(await dump());
        const source = JSON.parse(raw).data;
        assert.equal(data.content.site_name, source.content.site_name);
        for (const kind of ['posts', 'photos', 'favorability']) {
            const select = rows => rows.map(({ id, title, content_md, username, score, photos, timeline }) =>
                ({ id, title, content_md: content_md || '', username, score, photos, timeline }));
            assert.deepEqual(select(data[kind]), select(source[kind]));
        }
    }
    console.log('[PASS] F09 imported original ' + expected.source + ' export, read back and restored local export');
}

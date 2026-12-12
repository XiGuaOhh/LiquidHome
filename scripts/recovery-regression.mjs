import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { testSandbox } from './test-env.mjs';
import { bundleWorker } from './worker-test-utils.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const pages = [
    [...Array.from({ length: 10 }, (_, i) => ({ tag_name: 'v2.0.' + (11 - i) })),
        ...Array(5).fill({ tag_name: 'v3.0.0', prerelease: true })],
    [{ tag_name: 'v2.0.1', body: 'a'.repeat(3000) + '安全修复' }, { tag_name: 'v1.5.7' }],
];
const box = testSandbox();
try {
    const storage = path.join(box.dir, 'storage');
    fs.mkdirSync(storage);
    fs.mkdirSync(path.join(box.dir, 'public'));
    const app = path.join(box.dir, 'app');
    fs.mkdirSync(app);
    for (const entry of fs.readdirSync(path.join(repo, 'app'), { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith('.php')) {
            fs.copyFileSync(path.join(repo, 'app', entry.name), path.join(app, entry.name));
        }
    }
    const script = 'recovery-regression.php';
    fs.copyFileSync(path.join(repo, 'scripts', script), path.join(box.dir, script));
    fs.writeFileSync(path.join(box.dir, 'releases.json'), JSON.stringify(pages));
    const php = process.env.PHP_BINARY || (process.platform === 'win32'
        ? process.env.PATH.split(path.delimiter).map(folder => path.join(folder, 'php.exe')).find(file => fs.existsSync(file))
        : 'php');
    const opts = process.platform === 'win32'
        ? ['-n', '-d', 'extension_dir=' + path.join(path.dirname(php), 'ext'), '-d', 'extension=pdo_sqlite'] : [];
    execFileSync(php, [...opts, '-d', 'sys_temp_dir=' + box.dir, '-d', 'error_log=' + path.join(storage, 'errors.log'), script], {
        cwd: box.dir, windowsHide: true, stdio: 'inherit', env: { ...box.env, STORAGE_DIR: storage },
    });
} catch (error) {
    const log = path.join(box.dir, 'storage', 'errors.log');
    if (fs.existsSync(log)) console.error(fs.readFileSync(log, 'utf8'));
    throw error;
} finally {
    box.cleanup();
}

const { checkRemoteUpstream, cleanupOrphanedContentMedia, ensureSchema } =
    await bundleWorker('worker/src/routes/updater.ts', 'worker/src/db.ts');
const originalFetch = globalThis.fetch;
try {
    for (const failure of [false, true]) {
        globalThis.fetch = async (url) => {
            const page = Number(new URL(url).searchParams.get('page'));
            if (failure && page === 2) throw Error('simulated interruption');
            return Response.json(pages[page - 1] || []);
        };
        const result = await checkRemoteUpstream();
        assert.equal(result.partial, failure);
        assert.equal(result.skipped_count, failure ? 10 : 11);
        assert.equal(result.update_level, failure ? 'normal' : 'security');
        if (!failure) assert.equal(result.pending_releases.at(-1).notes.length, 1200);
        else assert.match(result.advisory, /部分/);
    }
} finally {
    globalThis.fetch = originalFetch;
}

const sql = new DatabaseSync(':memory:');
const DB = {
    prepare(query) {
        let args = [];
        return {
            bind(...values) { args = values; return this; },
            run() { return { meta: sql.prepare(query).run(...args) }; },
            all() { return { results: sql.prepare(query).all(...args) }; },
        };
    },
    batch(stmts) { return stmts.map(stmt => stmt.all()); },
};
await ensureSchema(DB);
const [old, fresh, stale, reused, live] = [1, 2, 3, 4, 5].map(id =>
    'uploads/avatars/avatar_' + String(id).padStart(16, '0') + '.png');
const history = JSON.stringify({ avatar: old });
const checksum = createHash('sha256').update(history).digest('hex');
sql.prepare("INSERT INTO lh_store VALUES ('content', ?, '')").run(JSON.stringify({ avatar: live }));
sql.prepare("INSERT INTO lh_history VALUES ('20260101000000_content_123456789abc','content','',1,'',?,'',?)")
    .run(checksum, history.length);
const files = new Map([old, fresh, stale, reused, live].map(key => [key, { version: 'one' }]));
let concurrent = false;
const MEDIA = {
    get: async () => null,
    async head(key) {
        if (concurrent && key === stale) {
            sql.prepare("UPDATE lh_store SET payload = ? WHERE kind = 'content'").run(JSON.stringify({ avatar: stale }));
        }
        return files.get(key);
    },
    async delete(keys) { for (const key of keys) files.delete(key); },
};
const purge = key => cleanupOrphanedContentMedia({ DB, MEDIA }, 'uploads/avatars/', key);
for (const key of [old, stale, reused, live]) await purge(key);
assert.equal(files.size, 5);
assert.equal(sql.prepare('UPDATE lh_media_purge SET due = 1').run().changes, 4);
files.set(reused, { version: 'two' });
await purge();
assert.equal(files.size, 5, 'missing snapshot must block all deletions');
MEDIA.get = async () => ({ size: history.length, text: async () => '{}' });
await purge();
assert.equal(files.size, 5, 'invalid checksum must block all deletions');
MEDIA.get = async () => ({ size: history.length, text: async () => history });
concurrent = true;
await purge();
assert.equal(files.size, 5, 'interleaved content update must defer deletion');
concurrent = false;
sql.prepare("UPDATE lh_store SET payload = ? WHERE kind = 'content'").run(JSON.stringify({ avatar: live }));
await purge();
assert.deepEqual([...files.keys()], [old, fresh, reused, live]);
assert.equal(sql.prepare('SELECT count(*) AS n FROM lh_media_purge').get().n, 2);
sql.close();
console.log('[PASS] Worker S03 F15');

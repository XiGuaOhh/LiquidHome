import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fork } from 'node:child_process';
import { testSandbox } from './test-env.mjs';

const outer = testSandbox();
try {
    const sentinel = path.join(outer.dir, 'content.json');
    fs.writeFileSync(sentinel, '{"untouched":true}');
    const exchange = process.argv.includes('--workers');
    const launch = script => fork('scripts/' + script, exchange ? ['--exchange'] : [], {
        windowsHide: true,
        env: {
            ...outer.env, STORAGE_DIR: outer.dir, DB_DRIVER: 'sqlite', DB_HOST: 'invalid.test',
            DB_SQLITE_PATH: path.join(outer.dir, 'outer.sqlite'), DB_PREFIX: '-invalid-',
            APP_SECRET: 'outer'.repeat(10), ENABLE_WEB_UPDATER: 'true', INSTALL_TOKEN: 'outer-test',
        },
    });
    const php = launch('ci-e2e.mjs');
    const children = [php];
    if (exchange) {
        const worker = launch('cf-e2e.mjs');
        children.push(worker);
        php.once('message', data => { if (worker.connected) worker.send(data); });
        worker.once('message', data => { if (php.connected) php.send(data); });
    }
    const codes = await Promise.all(children.map(child => new Promise(resolve => child.once('exit', resolve))));
    assert.ok(codes.every(code => code === 0), 'Runtime suites failed: ' + codes);
    assert.deepEqual(fs.readdirSync(outer.dir), ['content.json']);
    assert.equal(fs.readFileSync(sentinel, 'utf8'), '{"untouched":true}');
    console.log('[PASS] S01 outer storage, SQLite and temp sentinel');
} finally {
    outer.cleanup();
}

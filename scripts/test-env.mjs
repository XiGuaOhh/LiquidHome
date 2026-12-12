import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';

export function testSandbox() {
    const repo = fileURLToPath(new URL('../', import.meta.url));
    const dir = fs.mkdtempSync(path.join(repo, '.lh-test-'));
    // Pass a positive list, including on Windows where variable names are case insensitive.
    const env = { HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir,
        TEMP: dir, TMP: dir, TMPDIR: dir, CI: 'true', APP_TIMEZONE: 'Asia/Shanghai',
        WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false',
        WRANGLER_LOG_PATH: path.join(dir, 'wrangler.log') };
    for (const name of ['PATH', 'PATHEXT', 'SystemRoot', 'SystemDrive', 'ComSpec', 'WINDIR', 'LANG']) {
        if (process.env[name]) env[name] = process.env[name];
    }
    return { dir, env, cleanup() {
        if (path.dirname(dir) !== path.resolve(repo) || !path.basename(dir).startsWith('.lh-test-')) throw Error('Invalid sandbox');
        fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    } };
}

export function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, '127.0.0.1', () => {
            const port = srv.address().port;
            srv.close(() => resolve(port));
        });
        srv.on('error', reject);
    });
}

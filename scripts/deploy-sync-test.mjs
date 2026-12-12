import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { testSandbox } from './test-env.mjs';

// Exercise only the real selection block. There is no remote, secret, push or deployment step.
const workflow = fs.readFileSync(new URL('../.github/workflows/deploy-cloudflare.yml', import.meta.url), 'utf8')
    .replaceAll('\r\n', '\n');
assert.match(workflow, /fetch-depth: [^\n]*&& '0' \|\| '1'/);
const block = workflow.match(/- name: Select deployment commit\n[\s\S]+?run: \|\n((?:          [^\n]*\n)+)/)?.[1];
assert.ok(block && block.includes('git merge-base') && !/push|fetch|deploy --/.test(block));
const command = block.replace(/^          /gm, '');
const box = testSandbox();
try {
    const env = {
        ...box.env, GIT_CEILING_DIRECTORIES: box.dir, GIT_CONFIG_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: 'file', GIT_TERMINAL_PROMPT: '0',
        GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
        RUNNER_TEMP: '.git', GITHUB_OUTPUT: '.git/test-output',
    };
    const bash = process.platform === 'win32'
        ? env.PATH.split(path.delimiter).map(dir => path.resolve(dir, '../bin/bash.exe')).find(file => fs.existsSync(file))
        : 'bash';
    assert.ok(bash, 'Git Bash is required');
    for (const mode of ['equal', 'ahead', 'behind', 'bindings', 'diverged', 'unrelated', 'shallow']) {
        const cwd = path.join(box.dir, mode);
        fs.mkdirSync(cwd);
        const options = { cwd, env, windowsHide: true, encoding: 'utf8' };
        const git = (...args) => execFileSync('git', args, options).trim();
        const read = file => fs.readFileSync(path.join(options.cwd, file), 'utf8');
        const commit = (file, contents) => {
            fs.writeFileSync(path.join(cwd, file), contents);
            git('add', '--', file);
            git('commit', '-q', '-m', contents);
            return git('rev-parse', 'HEAD');
        };
        git('init', '-q', '-b', 'main');
        assert.equal(path.resolve(git('rev-parse', '--show-toplevel')), cwd);
        commit('wrangler.jsonc', 'default');
        const initial = commit('app.txt', 'initial');
        let upstream = initial;
        if (['behind', 'bindings', 'diverged', 'unrelated'].includes(mode)) {
            if (mode === 'unrelated') git('switch', '-q', '--orphan', 'upstream-local');
            else git('switch', '-q', '-c', 'upstream-local');
            upstream = commit('app.txt', 'upstream');
            git('switch', '-q', 'main');
        }
        if (['ahead', 'diverged', 'shallow'].includes(mode)) commit('app.txt', 'local');
        if (mode === 'bindings') commit('wrangler.jsonc', 'custom');
        const before = git('rev-parse', 'HEAD');
        if (mode === 'shallow') {
            const target = path.join(box.dir, 'shallow-clone');
            git('clone', '-q', '--depth=1', pathToFileURL(cwd).href, target);
            options.cwd = target;
            git('fetch', '-q', 'origin', initial);
        }
        git('update-ref', 'refs/remotes/upstream/main', upstream);
        const result = spawnSync(bash, ['--noprofile', '--norc', '-c', command], options);
        const blocked = ['diverged', 'unrelated', 'shallow'].includes(mode);
        assert.equal(result.status, blocked ? 1 : 0, mode + ' ' + result.stderr);
        if (blocked) assert.match(result.stdout, /::error::/);
        const move = mode === 'behind' || mode === 'bindings';
        assert.equal(git('rev-parse', 'HEAD'), move ? upstream : before, mode);
        assert.equal(git('rev-parse', 'main'), mode === 'behind' ? upstream : before, mode);
        assert.equal(read('app.txt'), move ? 'upstream' : git('show', before + ':app.txt'), mode);
        assert.equal(read('wrangler.jsonc'), mode === 'bindings' ? 'custom' : 'default', mode);
        if (mode === 'behind') assert.match(read(env.GITHUB_OUTPUT), /fast_forward=true/);
        else assert.ok(!fs.existsSync(path.join(options.cwd, env.GITHUB_OUTPUT)), mode);
        console.log('[PASS] S07 ' + mode);
    }
} finally {
    box.cleanup();
}

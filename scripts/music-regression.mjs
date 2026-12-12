import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { bundleWorker } from './worker-test-utils.mjs';

const { handleNeteasePublic } = await bundleWorker('worker/src/routes/modules.ts');
const tracks = {
    cookie: 'test', endpoint: 'https://music.invalid', enabled: true, revision: 1,
    catalog: [{ id: '1' }], selected: ['1'], tracks: { '1': { tracks: [{ id: '7' }] } },
};
const DB = {
    batch: async () => [],
    prepare() {
        return {
            bind(key) { this.key = key; return this; },
            async first() { return { payload: JSON.stringify(this.key === 'netease' ? tracks : { music_player: { enabled: true } }) }; },
            async run() { return { meta: { changes: 1 } }; },
        };
    },
};
const originalFetch = globalThis.fetch;
try {
    const media = 'https://m.music.126.net/test.mp3';
    for (const [url, lyric, status] of [[media, 200, 200], [media, 503, 200], ['', 503, 422], [null, 200, 503], [media, 409, 409]]) {
        globalThis.fetch = async input => {
            if (new URL(input).pathname === '/lyric') {
                if (lyric === 409) tracks.revision++;
                return Response.json({ lrc: { lyric: 'test' } }, { status: lyric });
            }
            return Response.json({ data: [{ url }] }, { status: url === null ? 503 : 200 });
        };
        const res = await handleNeteasePublic(new Request('http://localhost/?action=track&id=7'), { DB });
        const body = await res.json();
        assert.equal(res.status, status, JSON.stringify(body));
        if (status === 200) assert.deepEqual(body.data, { url, lyrics: lyric === 200 ? 'test' : '', trial: false });
        if (status === 422) assert.equal(body.code, 'TRACK_UNAVAILABLE');
    }
} finally {
    globalThis.fetch = originalFetch;
}
console.log('[PASS] F12 lyrics optional, unavailable track, service failure, revision change');

const elements = new Map(), connected = new Set(), frames = new Map();
let sequence = 0;
class Element extends EventTarget {
    dataset = {};
    style = {};
    classList = { toggle() {}, add() {}, remove() {} };
    paused = true;
    currentTime = 0;
    duration = 100;
    querySelector() { return new Element(); }
    setAttribute(name, value) { this[name] = value; }
    getAttribute(name) { return this[name]; }
    removeAttribute(name) { delete this[name]; }
    replaceWith(next) { elements.set(next.id, next); }
    load() { this.error = null; }
    pause() { this.paused = true; this.dispatchEvent(new Event('pause')); }
    async play() {
        if (this.crossOrigin && this.src.includes('denied.invalid')) {
            this.error = { code: 4 };
            this.dispatchEvent(new Event('error'));
            throw new DOMException('CORS', 'NotSupportedError');
        }
        this.paused = false;
        this.dispatchEvent(new Event('play'));
    }
}
const document = Object.assign(new EventTarget(), {
    createElement() { return new Element(); },
    getElementById(id) {
        if (!elements.has(id)) elements.set(id, new Element());
        return elements.get(id);
    },
});
class AudioContext {
    createAnalyser() { return { frequencyBinCount: 64, connect() {} }; }
    createMediaElementSource(el) { connected.add(el); return { connect() {} }; }
}
const songs = ['/same.mp3', 'https://allowed.invalid/song', 'https://denied.invalid/song'].map(url => ({ url }));
const window = Object.assign(new EventTarget(), { AudioContext, __musicPlayerConfig: { playlist: songs } });
const ready = new Promise(resolve => document.addEventListener('sitemusicready', resolve));
vm.runInNewContext(fs.readFileSync(new URL('../public/js/music-player.js', import.meta.url), 'utf8'), {
    window, document, navigator: {}, CustomEvent, AbortController, setTimeout, clearTimeout,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    fetch: async () => Response.json({ success: true, data: { enabled: false } }),
    requestAnimationFrame(cb) { frames.set(++sequence, cb); return sequence; },
    cancelAnimationFrame(id) { frames.delete(id); },
});
await ready;
const current = () => document.getElementById('musicAudio');
for (const i of [0, 1, 2, 1, 2, 0]) {
    assert.equal(await window.SiteMusicPlayer.select(i), true);
    const audio = current();
    assert.equal(audio.paused, false);
    assert.equal(audio.src, songs[i].url);
    assert.equal(connected.has(audio), i !== 2);
    assert.equal(!!window.__audioAnalyserState, i !== 2);
    assert.equal(audio.volume, 0.3);
    for (let j = 1; j <= 10; j++) {
        window.SiteMusicPlayer.seek(j);
        audio.dispatchEvent(new Event('seeked'));
    }
    assert.equal(document.getElementById('musicProgressBar').style.transform, 'scaleX(0.1)');
    assert.equal(frames.size, 1);
    const [id, draw] = frames.entries().next().value;
    frames.delete(id);
    draw();
    assert.equal(frames.size, 1);
}
current().pause();
assert.equal(frames.size, 0);
console.log('[PASS] F13/F18 same-origin, allowed and denied CORS, repeated seeking, pause');

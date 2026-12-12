(function () {
    'use strict';
    if (window.SiteLibrary) return;
    var indexPromise = null;
    var memory = {};
    var pendingMemory = {};
    function read(key, fallback) {
        if (pendingMemory[key]) return memory[key];
        try { var value = JSON.parse(localStorage.getItem(key) || 'null'); return value === null ? fallback : value; }
        catch (error) { return Object.prototype.hasOwnProperty.call(memory, key) ? memory[key] : fallback; }
    }
    function write(key, value) {
        memory[key] = value;
        try { localStorage.setItem(key, JSON.stringify(value)); delete pendingMemory[key]; }
        catch (error) { pendingMemory[key] = true; }
    }
    function text(html) {
        return (safeFragment(html).content.textContent || '').replace(/\s+/g, ' ').trim();
    }
    function safeUrl(value, images) {
        var raw = String(value || '').trim();
        if (!raw) return '';
        var postMedia = /^(?:(?:uploads|private)\/post_(?:covers|images)\/|admin\/post-media\.php\?file=)((?:cover|pimg)_[a-f0-9]+\.(?:jpe?g|png|gif|webp))$/i.exec(raw);
        if (images && postMedia) return 'admin/post-media.php?file=' + postMedia[1];
        if (/^(?:uploads|assets)\//i.test(raw) && raw.indexOf('..') === -1 && !(/^uploads\/.*\.svg$/i.test(raw))) return raw;
        if (images && /^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(raw)) return raw;
        try { var url = new URL(raw, location.href); return /^https?:$/.test(url.protocol) ? url.href : ''; }
        catch (error) { return ''; }
    }
    var SAFE_HTML_TAGS = new Set([
        'p', 'br', 'div', 'span', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
        'ul', 'ol', 'li', 'blockquote', 'pre', 'code',
        'strong', 'em', 'b', 'i', 'u', 's', 'del', 'hr',
        'a', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
        'figure', 'figcaption'
    ]);
    function safeFragment(html) {
        var template = document.createElement('template');
        template.innerHTML = String(html || '');
        template.content.querySelectorAll('script,style,iframe,object,embed,form,input,button,textarea,select,link,meta,svg,math,template,base,noscript').forEach(function (node) { node.remove(); });
        Array.from(template.content.querySelectorAll('*')).forEach(function (node) {
            var tag = node.tagName.toLowerCase();
            if (node.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
                node.remove();
                return;
            }
            if (!SAFE_HTML_TAGS.has(tag)) {
                var parent = node.parentNode;
                if (parent) {
                    while (node.firstChild) parent.insertBefore(node.firstChild, node);
                    parent.removeChild(node);
                }
                return;
            }
            Array.from(node.attributes).forEach(function (attribute) {
                var name = attribute.name.toLowerCase();
                var allowedAttr = ['alt', 'title', 'class', 'colspan', 'rowspan', 'width', 'height'].includes(name)
                    || (tag === 'a' && name === 'href')
                    || (tag === 'img' && name === 'src');
                if (!allowedAttr) node.removeAttribute(attribute.name);
                else if (name === 'href' || name === 'src') {
                    var url = safeUrl(attribute.value, name === 'src');
                    if (url) node.setAttribute(name, url); else node.removeAttribute(name);
                }
            });
            if (tag === 'a') { node.rel = 'noopener noreferrer'; node.target = '_blank'; }
            if (tag === 'img') { node.loading = 'lazy'; node.decoding = 'async'; }
        });
        return template;
    }
    function safeHtml(html) { return safeFragment(html).innerHTML; }
    function load() {
        if (!indexPromise) indexPromise = window.SiteUX.fetchJson('admin/public-content.php?action=index')
            .then(function (result) { return result.data || { posts: [], albums: [] }; })
            .catch(function (error) { indexPromise = null; throw error; });
        return indexPromise;
    }
    function bookmarked(id) {
        var values = read('sitePostBookmarks', []);
        return Array.isArray(values) && values.includes(String(id));
    }
    function toggleBookmark(id) {
        var values = read('sitePostBookmarks', []);
        if (!Array.isArray(values)) values = [];
        var enabled = !values.includes(String(id));
        values = values.filter(function (value) { return value !== String(id); });
        if (enabled) values.push(String(id));
        write('sitePostBookmarks', values.slice(-500));
        document.dispatchEvent(new CustomEvent('sitebookmarkchange', { detail: { id: String(id), enabled: enabled } }));
        return enabled;
    }
    function progress(id, value, novel) {
        var values = read('sitePostProgress', {});
        if (!values || typeof values !== 'object' || Array.isArray(values)) values = {};
        if (typeof value === 'number') {
            values[String(id)] = { ratio: Math.max(0, Math.min(1, value)), updatedAt: Date.now() };
            if (novel) values[String(id)].novel = novel;
            var keys = Object.keys(values).sort(function (a, b) { return values[b].updatedAt - values[a].updatedAt; });
            keys.slice(200).forEach(function (key) { delete values[key]; });
            write('sitePostProgress', values);
        }
        return values[String(id)] || { ratio: 0 };
    }
    function postUrl(id) { var entry = window.__lhDemoMockInstalled ? 'post.html' : 'post.php'; return new URL(entry + '?id=' + encodeURIComponent(id), document.baseURI).href; }
    function copy(value) {
        if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(value);
        var input = document.createElement('textarea');
        input.value = value; input.style.cssText = 'position:fixed;opacity:0;left:-9999px;';
        document.body.appendChild(input); input.select();
        var copied = document.execCommand('copy'); input.remove();
        return copied ? Promise.resolve() : Promise.reject(new Error('无法自动复制，请手动复制链接。'));
    }
    function highlight(node, value, query) {
        node.textContent = '';
        var terms = query.trim().split(/\s+/).filter(Boolean).slice(0, 8);
        var source = String(value || '');
        if (!terms.length) { node.textContent = source; return; }
        var escaped = terms.map(function (term) { return term.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&'); });
        var pattern = new RegExp('(' + escaped.join('|') + ')', 'gi');
        source.split(pattern).forEach(function (part, index) {
            if (index % 2) { var mark = document.createElement('mark'); mark.textContent = part; node.appendChild(mark); }
            else node.appendChild(document.createTextNode(part));
        });
    }
    function download(blob, name) {
        var url = URL.createObjectURL(blob);
        var link = document.createElement('a'); link.href = url; link.download = name;
        document.body.appendChild(link); link.click(); link.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
    }
    window.SiteLibrary = { read: read, write: write, text: text, safeUrl: safeUrl, safeHtml: safeHtml,
        load: load, bookmarked: bookmarked, toggleBookmark: toggleBookmark, progress: progress,
        postUrl: postUrl, copy: copy, highlight: highlight, download: download };
})();

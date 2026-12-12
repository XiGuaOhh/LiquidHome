(function () {
    function ensureMusicPlayer() {
        if (document.getElementById('musicPlayer')) return;
        var shell = document.createElement('div');
        shell.className = 'global-music-shell';
        shell.innerHTML =
            '<input type="checkbox" id="musicToggleCheckbox" hidden>' +
            '<div class="music-player" id="musicPlayer">' +
                '<div class="music-cover"><img id="musicCover" alt="封面"><div class="music-cover-placeholder" id="musicCoverPlaceholder"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg></div></div>' +
                '<div class="music-info"><div class="music-title" id="musicTitle">点击播放</div><div class="music-artist" id="musicArtist">随机音乐</div></div>' +
                '<div class="music-controls">' +
                    '<button class="music-btn" id="musicPrev" type="button" title="上一首"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6 8.5 6V6z"/></svg></button>' +
                    '<button class="music-btn music-play-btn" id="musicPlay" type="button" title="播放或暂停"><svg class="icon-play" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg><svg class="icon-pause" viewBox="0 0 24 24" fill="currentColor" style="display:none"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg></button>' +
                    '<button class="music-btn" id="musicNext" type="button" title="下一首"><svg viewBox="0 0 24 24" fill="currentColor"><path d="m6 18 8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg></button>' +
                    '<div class="music-volume-control" id="musicVolumeControl"><div class="music-volume-popover"><input class="music-volume-slider" id="musicVolume" type="range" min="0" max="100" value="30" aria-label="音量"></div><button class="music-btn music-volume-btn" id="musicMute" type="button" title="调节音量"><svg class="icon-volume" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/></svg><svg class="icon-muted" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" style="display:none"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="m16 9 5 5m0-5-5 5"/></svg></button></div>' +
                '</div>' +
                '<div class="music-visualizer" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div><audio id="musicAudio" preload="metadata"></audio>' +
                '<div class="music-progress-wrap" id="musicProgressWrap"><div class="music-progress-bar" id="musicProgressBar"></div><div class="music-progress-dot" id="musicProgressDot"></div></div>' +
            '</div>' +
            '<label class="music-standalone-toggle-btn" for="musicToggleCheckbox" title="展开或收起播放器"><svg class="icon-fold" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 18 6-6-6-6"/></svg><svg class="icon-unfold" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m15 18-6-6 6-6"/></svg></label>';
        document.body.appendChild(shell);
    }

    // The admin settings (content.json): one request per page load, shared with glass.js
    // (which applies the background, titles and switches) and music-player.js.
    function loadContent() {
        if (!window.__siteContentPromise) {
            window.__siteContentPromise = window.SiteUX.fetchJson('admin/api.php?action=get_content').then(function (result) {
                var content = (result && result.data ? result.data : result) || {};
                window.__globalSiteContent = content;
                return content;
            });
        }
        return window.__siteContentPromise.then(function (content) {
            document.dispatchEvent(new CustomEvent('sitecontentready', { detail: content || {} }));
            return content || {};
        }).catch(function () { return {}; });
    }

    function loadMusicScript() {
        if (window.__globalMusicLoading) return;
        window.__globalMusicLoading = true;
        var script = document.createElement('script');
        script.src = 'js/music-player.js?v=20261212-1';
        document.body.appendChild(script);
    }
    function init() {
        ensureMusicPlayer();
        var checkbox = document.getElementById('musicToggleCheckbox');
        try {
            if (checkbox) checkbox.checked = localStorage.getItem('globalMusicCollapsed') === '1';
        } catch (error) {}
        if (checkbox) checkbox.addEventListener('change', function () {
            try { localStorage.setItem('globalMusicCollapsed', checkbox.checked ? '1' : '0'); } catch (error) {}
        });
        loadContent().then(loadMusicScript);
        ensureQuickGuestNote();
    }

    function ensureQuickGuestNote() {
        if (document.getElementById('lhQuickNoteWrap')) return;
        var wrap = document.createElement('div');
        wrap.id = 'lhQuickNoteWrap';
        wrap.className = 'lh-quick-note-wrap';
        wrap.innerHTML =
            '<button type="button" class="lh-quick-note-fab" id="lhQuickNoteBtn" aria-expanded="false" aria-controls="lhQuickNotePanel" title="给站长留句悄悄话">' +
                '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5Z"/></svg>' +
                '<span>悄悄话</span>' +
            '</button>' +
            '<section class="lh-quick-note-panel feature-surface" id="lhQuickNotePanel" hidden aria-label="快速悄悄话">' +
                '<div class="lh-quick-note-head"><strong>快速悄悄话</strong><button type="button" class="lh-quick-note-close" id="lhQuickNoteClose" aria-label="收起">×</button></div>' +
                '<p class="lh-quick-note-desc">简短留言将私密发送至站长后台。</p>' +
                '<form id="guestMessageForm" method="post" action="admin/guest-messages.php?action=save">' +
                    '<textarea name="message" id="guestMessageInput" rows="3" maxlength="500" required placeholder="写下想对站长说的一句话…"></textarea>' +
                    '<div class="feature-honeypot" aria-hidden="true"><input name="website" type="text" tabindex="-1" autocomplete="off"></div>' +
                    '<div class="lh-quick-note-foot"><span id="guestMessageStatus" role="status" aria-live="polite"></span><button type="submit" class="feature-button">发送</button></div>' +
                '</form>' +
            '</section>';
        document.body.appendChild(wrap);

        var btn = document.getElementById('lhQuickNoteBtn');
        var panel = document.getElementById('lhQuickNotePanel');
        var closeBtn = document.getElementById('lhQuickNoteClose');
        var form = document.getElementById('guestMessageForm');
        var status = document.getElementById('guestMessageStatus');

        function toggle(open) {
            var next = typeof open === 'boolean' ? open : panel.hidden;
            panel.hidden = !next;
            btn.setAttribute('aria-expanded', String(next));
            if (next) {
                var ta = document.getElementById('guestMessageInput');
                if (ta) ta.focus();
            }
        }
        btn.addEventListener('click', function () { toggle(); });
        closeBtn.addEventListener('click', function () { toggle(false); });
        document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !panel.hidden) toggle(false); });

        form.addEventListener('submit', function (e) {
            e.preventDefault();
            var msg = form.elements.message.value.trim();
            if (!msg) return;
            var sub = form.querySelector('[type="submit"]');
            sub.disabled = true;
            status.textContent = '发送中…';
            window.SiteUX.fetchJson('admin/guest-messages.php?action=save', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ message: msg, website: form.elements.website.value })
            }).then(function (res) {
                form.reset();
                status.textContent = (res && res.message) || '已送达站长后台';
            }).catch(function (err) {
                status.textContent = (err && err.message) || '发送失败，请稍后再试';
            }).finally(function () {
                sub.disabled = false;
            });
        });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();

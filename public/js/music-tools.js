(function () {
    'use strict';
    if (window.MusicTools) return;
    var panel;
    var annotations = {};
    var lyricLines = [];
    var activeLyric = -1;
    var onlyFavorites = false;
    function parseLrc(source) {
        var offset = 0;
        var offsetMatch = String(source || '').match(/\[offset:([+-]?\d+)\]/i);
        if (offsetMatch) offset = Number(offsetMatch[1]) / 1000;
        var lines = [];
        String(source || '').split(/\r?\n/).forEach(function (line) {
            var stamps = Array.from(line.matchAll(/\[(\d{1,3}):(\d{1,2}(?:\.\d{1,3})?)\]/g));
            var words = line.replace(/\[[^\]]*\]/g, '').trim();
            if (!words) return;
            stamps.forEach(function (stamp) {
                if (Number(stamp[2]) >= 60) return;
                lines.push({ time: Math.max(0, Number(stamp[1]) * 60 + Number(stamp[2]) + offset), text: words });
            });
        });
        return lines.sort(function (a, b) { return a.time - b.time; });
    }
    function favorites() {
        var value = window.SiteLibrary.read('siteMusicFavorites', []);
        return Array.isArray(value) ? value : [];
    }
    function settings() {
        var value = window.SiteLibrary.read('siteSpectrumSettings', {});
        if (!value || typeof value !== 'object') value = {};
        return { color: ['rose', 'lavender', 'cyan'].includes(value.color) ? value.color : 'rose',
            intensity: Number.isFinite(Number(value.intensity)) ? Math.max(.5, Math.min(1.5, Number(value.intensity))) : 1 };
    }
    function applySettings(value) {
        window.SiteLibrary.write('siteSpectrumSettings', value);
        var colors = { rose: '#ff9abe', lavender: '#d2b4ff', cyan: '#91e1eb' };
        document.documentElement.style.setProperty('--site-spectrum-glow', colors[value.color]);
        document.dispatchEvent(new CustomEvent('sitespectrumsettingschange', { detail: value }));
    }
    function renderPlaylist() {
        if (!panel || !window.SiteMusicPlayer) return;
        var list = panel.querySelector('.music-library-list'); list.textContent = '';
        var songs = window.SiteMusicPlayer.playlist();
        var current = window.SiteMusicPlayer.current();
        var saved = favorites();
        songs.forEach(function (song, index) {
            if (onlyFavorites && !saved.includes(song.url)) return;
            var row = document.createElement('div'); row.className = 'music-library-row' + (current.index === index ? ' is-current' : '');
            var select = document.createElement('button'); select.type = 'button'; select.className = 'music-library-select';
            var title = document.createElement('strong'); title.textContent = song.name;
            var artist = document.createElement('span'); artist.textContent = song.artist; select.append(title, artist);
            select.addEventListener('click', function () {
                window.SiteMusicPlayer.select(index).then(function (played) {
                    if (!played && song.provider !== 'netease') panel.querySelector('.music-tools-status').textContent = '暂时无法播放，可以再点一次播放按钮。';
                });
            });
            var favorite = document.createElement('button'); favorite.type = 'button'; favorite.className = 'music-favorite';
            favorite.setAttribute('aria-label', '收藏歌曲：' + song.name); favorite.setAttribute('aria-pressed', String(saved.includes(song.url)));
            favorite.textContent = saved.includes(song.url) ? '♥' : '♡';
            favorite.addEventListener('click', function () {
                var values = favorites();
                if (values.includes(song.url)) values = values.filter(function (url) { return url !== song.url; }); else values.push(song.url);
                window.SiteLibrary.write('siteMusicFavorites', values.slice(-500)); renderPlaylist();
            });
            row.append(select, favorite);
            if (song.provider === 'netease' && /^https:\/\/music\.163\.com\/#\/song\?id=\d+$/.test(song.link)) {
                var open = document.createElement('a'); open.href = song.link; open.target = '_blank'; open.rel = 'noopener noreferrer';
                open.className = 'music-netease-link'; open.textContent = '↗'; open.title = '在网易云收听'; open.setAttribute('aria-label', '在网易云收听：' + song.name); row.append(open);
            }
            list.appendChild(row);
        });
        if (!list.children.length) list.innerHTML = '<p class="feature-empty">' + (onlyFavorites ? '还没有收藏的歌曲。' : '歌单暂时为空。') + '</p>';
    }
    function renderAlbums() {
        if (!panel || !window.SiteMusicPlayer.albums) return;
        var albums = window.SiteMusicPlayer.albums(); var label = panel.querySelector('.music-album-picker');
        label.hidden = !albums.some(function (item) { return item.id !== 'local'; });
        var select = label.querySelector('select'); select.textContent = '';
        albums.forEach(function (item) { var option = document.createElement('option'); option.value = item.id; option.textContent = item.name; select.append(option); });
        select.value = window.SiteMusicPlayer.album();
    }
    function renderLyrics() {
        if (!panel || !window.SiteMusicPlayer) return;
        var song = window.SiteMusicPlayer.current().song;
        var source = song && (song.lyrics || annotations[song.url]) || '';
        lyricLines = parseLrc(source); activeLyric = -1;
        var container = panel.querySelector('.music-lyrics'); container.textContent = '';
        if (!lyricLines.length) {
            container.innerHTML = '<p class="feature-empty">这首歌暂时没有歌词。<br>站长可以在后台导入 LRC 歌词。</p>'; return;
        }
        lyricLines.forEach(function (line) {
            var button = document.createElement('button'); button.type = 'button'; button.className = 'music-lyric-line'; button.textContent = line.text;
            button.addEventListener('click', function () { window.SiteMusicPlayer.seek(line.time); }); container.appendChild(button);
        });
        updateLyrics();
    }
    function updateLyrics() {
        if (!panel || panel.hidden || !lyricLines.length) return;
        var audio = document.getElementById('musicAudio');
        var index = -1;
        for (var i = 0; i < lyricLines.length && lyricLines[i].time <= audio.currentTime; i++) index = i;
        if (index === activeLyric) return;
        activeLyric = index;
        var container = panel.querySelector('.music-lyrics');
        var lines = container.querySelectorAll('.music-lyric-line');
        lines.forEach(function (line, number) { line.classList.toggle('is-active', number === index); });
        if (lines[index] && !container.parentElement.hidden) {
            container.scrollTo({ top: Math.max(0, lines[index].offsetTop - container.offsetTop - container.clientHeight / 2 + lines[index].offsetHeight / 2), behavior: window.SiteUX.reducedMotion() ? 'instant' : 'smooth' });
        }
    }
    function setExpanded(expanded) {
        panel.hidden = !expanded;
        document.getElementById('musicPlayer').classList.toggle('music-tools-open', expanded);
        var toggle = document.getElementById('musicToolsToggle');
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.setAttribute('aria-label', expanded ? '收起歌单' : '向上展开歌单');
        toggle.title = expanded ? '收起歌单' : '向上展开歌单 · 歌词 · 音阶';
    }
    function close(restoreFocus) {
        if (!panel) return;
        setExpanded(false);
        if (restoreFocus === true) document.getElementById('musicToolsToggle').focus();
    }
    function init() {
        if (!window.SiteMusicPlayer || !document.getElementById('musicPlayer') || document.getElementById('musicToolsToggle')) return;
        var player = document.getElementById('musicPlayer');
        if (player.style.display === 'none') return;
        var button = document.createElement('button'); button.id = 'musicToolsToggle'; button.type = 'button';
        button.className = 'music-btn music-tools-toggle';
        button.innerHTML = '<svg class="music-tools-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 15 6-6 6 6"/></svg><span class="music-tools-label">歌单</span><span class="music-tools-tip" id="musicToolsHint" role="tooltip">向上展开歌单 · 歌词 · 音阶</span>';
        button.setAttribute('aria-expanded', 'false'); button.setAttribute('aria-controls', 'musicToolsPanel');
        button.setAttribute('aria-describedby', 'musicToolsHint');
        panel = document.createElement('section'); panel.id = 'musicToolsPanel'; panel.className = 'music-tools-panel'; panel.hidden = true;
        panel.setAttribute('aria-label', '歌单、歌词与音阶设置');
        panel.innerHTML = '<header class="feature-dialog-head"><h2>陪你听一会儿</h2><button class="feature-close" type="button" aria-label="关闭歌单">×</button></header>' +
            '<p class="music-tools-intro">点歌播放 · 爱心收藏保存在本机</p>' +
            '<div class="feature-filters"><button type="button" data-music-tab="playlist" aria-pressed="true">歌单</button><button type="button" data-music-tab="lyrics" aria-pressed="false">歌词</button><button type="button" data-music-tab="spectrum" aria-pressed="false">音阶</button></div>' +
            '<div class="music-tools-pane" data-pane="playlist"><label class="music-album-picker" hidden>切换歌单<select aria-label="切换网易云歌单"></select></label><button type="button" class="feature-button music-favorites-filter" aria-pressed="false">只看收藏</button><div class="music-library-list"></div></div>' +
            '<div class="music-tools-pane" data-pane="lyrics" hidden><div class="music-lyrics"></div></div>' +
            '<div class="music-tools-pane" data-pane="spectrum" hidden><p class="feature-status">开启顶部音阶开关后，调整会随音乐一起显示。</p><label class="spectrum-setting">音阶颜色<select aria-label="音阶颜色"><option value="rose">樱花粉</option><option value="lavender">浅紫色</option><option value="cyan">湖水蓝</option></select></label><label class="spectrum-setting">音阶强度 <output>100%</output><input type="range" min="50" max="150" step="5" value="100" aria-label="音阶强度"></label></div>' +
            '<p class="music-tools-status feature-status" role="status" aria-live="polite"></p>';
        player.classList.add('has-music-tools');
        player.insertBefore(button, player.querySelector('.music-visualizer') || player.querySelector('audio'));
        player.appendChild(panel);
        setExpanded(false);
        button.addEventListener('click', function () {
            if (!panel.hidden) { close(true); return; }
            setExpanded(true); renderPlaylist(); updateLyrics();
        });
        panel.querySelector('.feature-close').addEventListener('click', function () { close(true); });
        panel.querySelector('.music-favorites-filter').addEventListener('click', function (event) {
            onlyFavorites = !onlyFavorites; event.currentTarget.setAttribute('aria-pressed', String(onlyFavorites)); renderPlaylist();
        });
        panel.querySelectorAll('[data-music-tab]').forEach(function (tab) {
            tab.addEventListener('click', function () {
                panel.querySelectorAll('[data-music-tab]').forEach(function (control) { control.setAttribute('aria-pressed', String(control === tab)); });
                panel.querySelectorAll('[data-pane]').forEach(function (pane) { pane.hidden = pane.dataset.pane !== tab.dataset.musicTab; }); updateLyrics();
            });
        });
        panel.querySelector('.music-album-picker select').addEventListener('change', function () {
            var select = this; select.disabled = true;
            window.SiteMusicPlayer.selectAlbum(select.value).finally(function () { select.disabled = false; renderAlbums(); });
        });
        var preference = settings();
        var spectrumSelect = panel.querySelector('.spectrum-setting select');
        spectrumSelect.value = preference.color;
        panel.querySelector('input[type="range"]').value = Math.round(preference.intensity * 100);
        panel.querySelector('output').textContent = Math.round(preference.intensity * 100) + '%';
        function changeSettings() {
            var value = { color: spectrumSelect.value, intensity: Number(panel.querySelector('input').value) / 100 };
            panel.querySelector('output').textContent = Math.round(value.intensity * 100) + '%'; applySettings(value);
        }
        spectrumSelect.addEventListener('change', changeSettings); panel.querySelector('input').addEventListener('input', changeSettings);
        applySettings(preference);
        window.SiteUX.fetchJson('admin/public-content.php?action=music').then(function (result) {
            (result.data || []).forEach(function (song) { annotations[song.url] = song.lyrics || ''; }); renderLyrics();
        }).catch(function () { panel.querySelector('.music-tools-status').textContent = '歌词暂时无法读取，歌单仍可使用。'; });
        document.getElementById('musicPlayer').addEventListener('timeupdate', updateLyrics, true);
        document.addEventListener('sitemusicchange', function () { renderPlaylist(); renderLyrics(); });
        document.addEventListener('sitemusicplaylistchange', function () { renderAlbums(); renderPlaylist(); renderLyrics(); });
        document.addEventListener('sitemusiclyrics', renderLyrics);
        document.addEventListener('sitemusicstatus', function (event) { panel.querySelector('.music-tools-status').textContent = event.detail.message; });
        document.addEventListener('click', function (event) {
            // The click path still includes the panel when a song row is replaced during the click.
            var path = event.composedPath();
            if (!path.includes(panel) && !path.includes(button)) close();
        });
        document.addEventListener('keydown', function (event) { if (event.key === 'Escape' && !panel.hidden) close(true); });
        var fold = document.getElementById('musicToggleCheckbox');
        if (fold) fold.addEventListener('change', function () { if (fold.checked) close(); });
        document.addEventListener('globalpagebeforechange', close);
        renderAlbums(); renderPlaylist(); renderLyrics();
        if (window.SiteMusicPlayer.status) panel.querySelector('.music-tools-status').textContent = window.SiteMusicPlayer.status();
    }
    window.MusicTools = { parseLrc: parseLrc, settings: settings };
    document.addEventListener('sitemusicready', function () { init(); renderAlbums(); renderPlaylist(); renderLyrics(); });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();

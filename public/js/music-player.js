/* js/music-player.js */
(function() {
    var AUTOPLAY_PAUSED_KEY = 'musicPlayerAutoplayPaused';
    var PLAYER_STATE_KEY = 'globalMusicPlayerState';
    var DEFAULT_VOLUME = 0.30;
    var userAdjustedVolume = false;
    var player = document.getElementById('musicPlayer');
    var audio = document.getElementById('musicAudio');

    if (!player || !audio) return;
    if (player.dataset.playerReady === '1') return;
    player.dataset.playerReady = '1';

    var coverImg = document.getElementById('musicCover');
    var coverPlaceholder = document.getElementById('musicCoverPlaceholder');
    var titleEl = document.getElementById('musicTitle');
    var artistEl = document.getElementById('musicArtist');
    var playBtn = document.getElementById('musicPlay');
    var prevBtn = document.getElementById('musicPrev');
    var nextBtn = document.getElementById('musicNext');
    var muteBtn = document.getElementById('musicMute');
    var volumeControl = document.getElementById('musicVolumeControl');
    var volumeSlider = document.getElementById('musicVolume');
    var iconPlay = playBtn.querySelector('.icon-play');
    var iconPause = playBtn.querySelector('.icon-pause');
    var iconVolume = muteBtn && muteBtn.querySelector('.icon-volume');
    var iconMuted = muteBtn && muteBtn.querySelector('.icon-muted');
    var progressWrap = document.getElementById('musicProgressWrap');
    var progressBar = document.getElementById('musicProgressBar');
    var progressDot = document.getElementById('musicProgressDot');

    var playlist = [];
    var plIdx = -1;
    var isPlaying = false;
    var progressRAF = null;
    var autoplayRetryPending = false;
    var audioContext = null;
    var analyser = null;
    var analyserData = null;
    var restoredState = null;
    var lastStateWrite = 0;
    var localPlaylist = [];
    var remoteAlbums = [];
    var albumId = 'local';
    var albumRequest = 0;
    var songEpoch = 0;
    var playRequest = 0;
    var playPending = false;
    var resolvePromise = null;
    var resolvedUntil = 0;
    var restoreListener = null;
    var statusMessage = '';
    var playMode = 'list';
    var unavailableTrackIds = {};
    var consecutiveUnavailable = 0;

    // A MediaElementSource permanently routes its element through Web Audio.
    // Only use the analyser on CORS-mode loads. Keep a separate, never-connected
    // element for direct links whose server does not authorize a CORS request.
    var corsAudio = audio;
    var nativeAudio = document.createElement('audio');
    nativeAudio.preload = 'metadata';
    audio.volume = DEFAULT_VOLUME;

    function onAudio(name, handler) {
        [corsAudio, nativeAudio].forEach(function (element) {
            element.addEventListener(name, function (event) {
                if (element === audio) handler(event);
            });
        });
    }

    function useAudio(next) {
        if (next === audio) return;
        var previous = audio;
        audio = next;
        if (restoreListener) {
            previous.removeEventListener('loadedmetadata', restoreListener);
            audio.addEventListener('loadedmetadata', restoreListener);
        }
        previous.pause();
        previous.removeAttribute('src');
        previous.load();
        previous.removeAttribute('id');
        audio.id = 'musicAudio';
        audio.volume = previous.volume;
        audio.muted = previous.muted;
        previous.replaceWith(audio);
        updatePlayState(false);
        cancelAnimationFrame(progressRAF);
        window.__audioAnalyserState = audio === corsAudio && analyser
            ? { analyser: analyser, data: analyserData, context: audioContext } : null;
    }

    function retryNative() {
        if (audio !== corsAudio || !audio.getAttribute('src')) return false;
        var url = audio.src;
        useAudio(nativeAudio);
        audio.src = url;
        return true;
    }

    function readPlayerState() {
        try {
            var value = JSON.parse(localStorage.getItem(PLAYER_STATE_KEY) || 'null');
            return value && typeof value === 'object' ? value : null;
        } catch (error) {
            return null;
        }
    }

    function savePlayerState(force) {
        var now = Date.now();
        if (!force && now - lastStateWrite < 1000) return;
        lastStateWrite = now;
        try {
            localStorage.setItem(PLAYER_STATE_KEY, JSON.stringify({
                index: plIdx,
                songUrl: playlist[plIdx] ? playlist[plIdx].url : '',
                albumId: albumId,
                time: isFinite(audio.currentTime) ? audio.currentTime : 0,
                volume: audio.volume,
                volumeCustom: userAdjustedVolume,
                playing: isPlaying,
                updatedAt: now
            }));
        } catch (error) {}
    }

    function getPausedPreference() {
        try {
            return localStorage.getItem(AUTOPLAY_PAUSED_KEY) === '1';
        } catch (error) {
            return false;
        }
    }

    function setPausedPreference(paused) {
        try {
            if (paused) localStorage.setItem(AUTOPLAY_PAUSED_KEY, '1');
            else localStorage.removeItem(AUTOPLAY_PAUSED_KEY);
        } catch (error) {
            // Storage may be unavailable in private or restricted browser modes.
        }
    }

    function normalizePlaylist(items) {
        if (!Array.isArray(items)) return [];
        return items.filter(function(song) {
            return song && typeof song.url === 'string' && song.url.trim();
        }).map(function(song) {
            return {
                name: typeof song.name === 'string' && song.name.trim() ? song.name.trim() : '未知歌曲',
                artist: typeof song.artist === 'string' && song.artist.trim() ? song.artist.trim() : '未知歌手',
                url: song.url.trim(),
                cover: typeof song.cover === 'string' ? song.cover.trim() : '',
                provider: song.provider === 'netease' ? 'netease' : 'local',
                id: typeof song.id === 'string' ? song.id : '',
                link: typeof song.link === 'string' ? song.link : '',
                lyrics: typeof song.lyrics === 'string' ? song.lyrics : ''
            };
        });
    }

    function musicStatus(message) {
        statusMessage = message || '';
        document.dispatchEvent(new CustomEvent('sitemusicstatus', { detail: { message: statusMessage } }));
    }
    function remoteData(action, id, timeout) {
        var controller = new AbortController(); var timer = setTimeout(function () { controller.abort(); }, timeout || 22000);
        var url = 'admin/netease-public.php?action=' + action + (id ? '&id=' + encodeURIComponent(id) : '');
        return fetch(url, { cache: 'no-store', credentials: 'same-origin', signal: controller.signal }).then(function (response) {
            return response.json().then(function (result) {
                if (!response.ok || !result.success) {
                    var err = new Error((result && result.message) || '网易云暂不可用');
                    err.status = response.status;
                    err.code = (result && result.code) || '';
                    throw err;
                }
                return result.data;
            });
        }).finally(function () { clearTimeout(timer); });
    }
    // NetEase first on every visit; the local songs are only the fallback when NetEase can't be
    // reached (a visit that fell back no longer pins later visits to the local list).
    function initialPlaylist(config) {
        localPlaylist = normalizePlaylist(config.playlist);
        restoredState = readPlayerState();
        unavailableTrackIds = {};
        consecutiveUnavailable = 0;
        return remoteData('catalog', '', 10000).then(function (data) {
            if (!data.enabled || !Array.isArray(data.playlists) || !data.playlists.length) return localPlaylist;
            remoteAlbums = data.playlists;
            var savedId = restoredState && restoredState.albumId;
            albumId = remoteAlbums.some(function (item) { return item.id === savedId; }) ? savedId : remoteAlbums[0].id;
            return remoteData('playlist', albumId, 10000).then(function (result) {
                if (result.stale) musicStatus('网易云连接暂不可用，正在显示上次同步的歌单。');
                if (result.truncated) musicStatus('歌单较大，当前展示前 2000 首。');
                return normalizePlaylist(result.tracks);
            });
        }).catch(function () { albumId = 'local'; return localPlaylist; });
    }
    function selectAlbum(id) {
        var request = ++albumRequest;
        if (id !== 'local' && !remoteAlbums.some(function (item) { return item.id === id; })) return Promise.resolve(false);
        var result = id === 'local' ? Promise.resolve({ tracks: localPlaylist }) : remoteData('playlist', id);
        return result.then(function (data) {
            if (request !== albumRequest) return false;
            var wasPlaying = isPlaying;
            playRequest++; playPending = false; audio.pause(); restoredState = null;
            unavailableTrackIds = {}; consecutiveUnavailable = 0; neteaseFailures = 0;
            albumId = id; playlist = normalizePlaylist(data.tracks); plIdx = -1; loadSong('init'); savePlayerState(true);
            document.dispatchEvent(new CustomEvent('sitemusicplaylistchange'));
            musicStatus(data.stale ? '正在显示上次同步的歌单。' : data.truncated ? '歌单较大，当前展示前 2000 首。' : '');
            if (wasPlaying) play(false);
            return true;
        }).catch(function () { if (request === albumRequest) musicStatus('网易云歌单暂时无法读取，可重试或选择原有歌单。'); return false; });
    }

    function loadConfig() {
        if (window.__musicPlayerConfig || window.__musicPlayerDisabled) {
            return Promise.resolve({
                disabled: window.__musicPlayerDisabled === true,
                config: window.__musicPlayerConfig || {}
            });
        }

        return (window.__siteContentPromise || window.SiteUX.fetchJson('admin/api.php?action=get_content'))
            .then(function(result) {
                var content = result && result.data ? result.data : result;
                var config = content && content.music_player ? content.music_player : {};
                return { disabled: config.enabled === false, config: config };
            })
            .catch(function() {
                return { disabled: false, config: {} };
            });
    }

    function initAudioReactiveState() {
        if (audio !== corsAudio || analyser) return;
        try {
            audioContext = new (window.AudioContext || window.webkitAudioContext)();
            analyser = audioContext.createAnalyser();
            analyser.fftSize = 128;
            analyser.smoothingTimeConstant = 0.78;
            var source = audioContext.createMediaElementSource(audio);
            source.connect(analyser);
            analyser.connect(audioContext.destination);
            analyserData = new Uint8Array(analyser.frequencyBinCount);
            window.__audioAnalyserState = { analyser: analyser, data: analyserData, context: audioContext };
        } catch (error) {
            window.__audioAnalyserState = null;
        }
    }

    function resumeAudioContext() {
        if (audioContext && audioContext.state === 'suspended') {
            audioContext.resume().catch(function() {});
        }
    }

    function applySong(song) {
        songEpoch++; resolvePromise = null; resolvedUntil = 0;
        if (restoreListener) { audio.removeEventListener('loadedmetadata', restoreListener); restoreListener = null; }
        progressBar.style.transform = 'scaleX(0)';
        if (progressDot) progressDot.style.left = '-5px';

        if (song.cover) {
            coverImg.src = song.cover;
            coverImg.onload = function() {
                coverImg.classList.add('loaded');
                coverPlaceholder.style.display = 'none';
            };
            coverImg.onerror = function() {
                coverImg.classList.remove('loaded');
                coverPlaceholder.style.display = 'flex';
            };
        } else {
            coverImg.removeAttribute('src');
            coverImg.classList.remove('loaded');
            coverPlaceholder.style.display = 'flex';
        }

        titleEl.textContent = song.name;
        artistEl.textContent = song.artist;
        useAudio(corsAudio);
        audio.crossOrigin = 'anonymous';
        if (song.provider === 'netease') { audio.removeAttribute('src'); audio.load(); }
        else audio.src = song.url;
        document.dispatchEvent(new CustomEvent('sitemusicchange', { detail: { song: song, index: plIdx } }));
        if (restoredState && restoredState.index === plIdx && restoredState.time > 0) {
            var restoreTime = restoredState.time;
            restoreListener = function restorePosition() {
                audio.removeEventListener('loadedmetadata', restoreListener); restoreListener = null;
                if (isFinite(audio.duration)) audio.currentTime = Math.min(restoreTime, Math.max(0, audio.duration - .25));
            };
            audio.addEventListener('loadedmetadata', restoreListener);
        }
    }

    function loadSong(direction) {
        if (!playlist.length) {
            titleEl.textContent = '暂无歌曲';
            artistEl.textContent = albumId === 'local' ? '请在后台添加歌曲' : '可以切换其他歌单';
            audio.removeAttribute('src');
            songEpoch++; resolvePromise = null; resolvedUntil = 0;
            return;
        }

        if (direction === 'next' || direction === 'prev') {
            var step = direction === 'next' ? 1 : -1;
            var attempts = 0;
            do {
                plIdx = (plIdx + step + playlist.length) % playlist.length;
                attempts++;
            } while (
                albumId !== 'local'
                && attempts < playlist.length
                && playlist[plIdx]
                && playlist[plIdx].id
                && unavailableTrackIds[playlist[plIdx].id]
            );
        } else if (plIdx < 0) {
            plIdx = 0;
        }

        applySong(playlist[plIdx]);
    }

    function play(userInitiated) {
        if (plIdx < 0) loadSong('init');
        if (!playlist[plIdx]) return Promise.resolve(false);
        var request = ++playRequest; var epoch = songEpoch; var song = playlist[plIdx];

        if (userInitiated) {
            setPausedPreference(false);
            initAudioReactiveState();
            resumeAudioContext();
        }

        playPending = true; playBtn.setAttribute('aria-busy', 'true');
        var ready = Promise.resolve();
        if (song.provider === 'netease' && (!audio.getAttribute('src') || Date.now() >= resolvedUntil)) {
            musicStatus('正在连接网易云…');
            if (!resolvePromise) resolvePromise = remoteData('track', song.id, 12000).then(function (data) {
                if (epoch !== songEpoch) return;
                if (!data || !data.url) {
                    var noUrlErr = new Error('该曲目暂不提供可播直链（可能需 VIP 或无版权）。');
                    noUrlErr.code = 'TRACK_UNAVAILABLE';
                    noUrlErr.status = 422;
                    throw noUrlErr;
                }
                var url = new URL(data.url);
                if (url.protocol !== 'https:' || !/(^|\.)music\.(126\.net|163\.com)$/.test(url.hostname)) throw new Error('歌曲地址无效');
                audio.src = url.href; resolvedUntil = Date.now() + 180000; song.lyrics = data.lyrics || '';
                document.dispatchEvent(new CustomEvent('sitemusiclyrics'));
                musicStatus(data.trial ? '这首歌当前提供试听片段，可前往网易云收听完整版。' : '');
            }).finally(function () { if (epoch === songEpoch) resolvePromise = null; });
            // Tag lookup failures (including its timeout, which surfaces as an AbortError) so they
            // are told apart from a play() that was merely interrupted.
            ready = resolvePromise.catch(function (e) {
                var err = new Error(e && e.message || '网易云暂不可用');
                err.name = 'NeteaseError';
                err.status = e && e.status;
                err.code = e && e.code;
                err.isTrackUnavailable = Boolean(e && (e.code === 'TRACK_UNAVAILABLE' || e.status === 422));
                throw err;
            });
        }
        return ready.then(function () {
            if (request !== playRequest || epoch !== songEpoch) return false;
            return audio.play().catch(function (error) {
                if (request !== playRequest || epoch !== songEpoch) throw error;
                if (error.name === 'NotAllowedError' || error.name === 'AbortError') throw error;
                if ((audio.error || error.name === 'NotSupportedError') && retryNative()) return audio.play();
                throw error;
            }).then(function () { return request === playRequest && epoch === songEpoch; });
        }).then(function(played) {
            if (!played) return false;
            autoplayRetryPending = false;
            removeAutoplayRetry();
            if (song.provider === 'netease') { neteaseFailures = 0; consecutiveUnavailable = 0; }
            return true;
        }).catch(function(error) {
            if (request !== playRequest) return false;
            // Blocked by the browser until the visitor interacts: not a NetEase problem.
            if (error.name === 'NotAllowedError') {
                autoplayRetryPending = true;
                addAutoplayRetry();
                return false;
            }
            if (song.provider === 'netease' && error.name !== 'AbortError') return neteaseFailed(song, error);
            return false;
        }).finally(function () {
            if (request === playRequest) { playPending = false; playBtn.removeAttribute('aria-busy'); }
        });
    }

    // Tracks without a playable URL are skipped within the NetEase playlist; only real upstream
    // failures (3 in a row) or an entirely unplayable playlist fall back to the local list.
    var neteaseFailures = 0;
    function neteaseFailed(song, error) {
        var isUnavailable = Boolean(error && (error.isTrackUnavailable || error.code === 'TRACK_UNAVAILABLE' || error.status === 422));
        if (isUnavailable) {
            if (song && song.id) unavailableTrackIds[song.id] = true;
            consecutiveUnavailable++;
            var hasCandidate = playlist.some(function (s, idx) {
                return idx !== plIdx && (!s.id || !unavailableTrackIds[s.id]);
            });
            var maxSkip = Math.min(playlist.length, 15);
            if (!hasCandidate || consecutiveUnavailable >= maxSkip) {
                consecutiveUnavailable = 0;
                neteaseFailures = 0;
                if (!localPlaylist.length || albumId === 'local') {
                    musicStatus('当前网易云歌单暂无可播直链，可切换其他歌单或稍后再试。');
                    return false;
                }
                return selectAlbum('local').then(function (ok) {
                    if (!ok) return false;
                    musicStatus('当前网易云歌单暂无可播直链，已切回原有歌单（可在后台开启“携带账号 Cookie 取链”）。');
                    return play(false);
                });
            }
            musicStatus('该曲目暂无播放直链，已自动跳过。');
            playRequest++; playPending = false;
            loadSong('next');
            savePlayerState(true);
            return play(false);
        }

        neteaseFailures++;
        if (neteaseFailures >= 3 || navigator.onLine === false) {
            neteaseFailures = 0;
            consecutiveUnavailable = 0;
            if (!localPlaylist.length || albumId === 'local') {
                musicStatus('网易云暂时连不上，可稍后再试。');
                return false;
            }
            return selectAlbum('local').then(function (ok) {
                if (!ok) return false;
                musicStatus('网易云暂时连不上，已改为播放原有歌单。');
                return play(false);
            });
        }
        musicStatus('这首歌暂时无法播放，已跳到下一首。');
        playRequest++; playPending = false;
        loadSong('next');
        savePlayerState(true);
        return play(false);
    }

    function togglePlay() {
        if (isPlaying || playPending) {
            playRequest++; playPending = false; playBtn.removeAttribute('aria-busy');
            setPausedPreference(true);
            autoplayRetryPending = false;
            removeAutoplayRetry();
            audio.pause();
            return;
        }
        play(true);
    }

    function updatePlayState(playing) {
        isPlaying = playing;
        iconPlay.style.display = playing ? 'none' : 'block';
        iconPause.style.display = playing ? 'block' : 'none';
        player.classList.toggle('playing', playing);
        if (playing) player.classList.add('show-progress');
    }

    function paintVolume(value) {
        volumeSlider.style.background = 'linear-gradient(90deg, var(--site-spectrum-glow) 0 ' + value + '%, rgba(255,255,255,.16) ' + value + '% 100%)';
    }

    function paintProgress() {
        if (audio.duration && isFinite(audio.duration)) {
            var pct = (audio.currentTime / audio.duration) * 100;
            progressBar.style.transform = 'scaleX(' + (pct / 100) + ')';
            if (progressDot) progressDot.style.left = 'calc(' + pct + '% - 5px)';
        }
    }

    function updateProgress() {
        paintProgress();
        if (isPlaying) progressRAF = requestAnimationFrame(updateProgress);
    }

    function changeSong(direction) {
        playRequest++; playPending = false;
        var shouldContinue = isPlaying;
        if (isPlaying) audio.pause();
        audio.currentTime = 0;
        loadSong(direction);
        savePlayerState(true);
        if (shouldContinue) play(false);
    }

    playBtn.addEventListener('click', togglePlay);
    prevBtn.addEventListener('click', function() { changeSong('prev'); });
    nextBtn.addEventListener('click', function() { changeSong('next'); });

    if (muteBtn) {
        muteBtn.addEventListener('click', function() {
            if (volumeControl) volumeControl.classList.toggle('open');
        });
    }

    if (volumeSlider) {
        volumeSlider.value = Math.round(DEFAULT_VOLUME * 100);
        paintVolume(volumeSlider.value);
        volumeSlider.addEventListener('input', function() {
            userAdjustedVolume = true;
            audio.volume = Number(this.value) / 100;
            paintVolume(this.value);
            if (audio.muted && audio.volume > 0) audio.muted = false;
            if (iconVolume) iconVolume.style.display = audio.muted ? 'none' : 'block';
            if (iconMuted) iconMuted.style.display = audio.muted ? 'block' : 'none';
            muteBtn.title = audio.muted ? '恢复声音' : '静音';
            savePlayerState(true);
        });
        onAudio('volumechange', function() {
            if (!audio.muted) {
                volumeSlider.value = Math.round(audio.volume * 100);
                paintVolume(volumeSlider.value);
            }
        });
    }

    document.addEventListener('click', function(event) {
        if (volumeControl && !volumeControl.contains(event.target)) volumeControl.classList.remove('open');
    });

    onAudio('play', function() {
        updatePlayState(true);
        cancelAnimationFrame(progressRAF);
        progressRAF = requestAnimationFrame(updateProgress);
        savePlayerState(true);
    });
    onAudio('pause', function() {
        updatePlayState(false);
        cancelAnimationFrame(progressRAF);
        savePlayerState(true);
    });
    onAudio('ended', function() {
        if (playMode === 'single') {
            audio.currentTime = 0;
            play(false);
            return;
        }
        if (playMode === 'random' && playlist.length > 1) {
            var nextIdx = plIdx;
            for (var tries = 0; tries < 5 && nextIdx === plIdx; tries++) {
                nextIdx = Math.floor(Math.random() * playlist.length);
            }
            if (nextIdx === plIdx) nextIdx = (plIdx + 1) % playlist.length;
            plIdx = nextIdx;
            applySong(playlist[plIdx]);
            savePlayerState(true);
            play(false);
            return;
        }
        loadSong('next');
        play(false);
    });
    onAudio('seeked', paintProgress);
    onAudio('error', function () {
        // Pending play() handles its own rejection. Metadata preloads can fail before play().
        if (!audio.getAttribute('src') || playPending) return;
        var resume = isPlaying;
        if (retryNative()) {
            if (resume) play(false);
            return;
        }
        resolvedUntil = 0;
        var cur = playlist[plIdx];
        if (cur && cur.provider === 'netease') {
            if (isPlaying || playPending) {
                neteaseFailed(cur, { isTrackUnavailable: false });
            } else {
                musicStatus('歌曲连接中断，可再次播放或前往网易云收听。');
            }
        }
    });
    onAudio('timeupdate', function() { savePlayerState(false); });
    onAudio('volumechange', function() { savePlayerState(false); });
    window.addEventListener('pagehide', function() { savePlayerState(true); });

    if (progressWrap) {
        progressWrap.addEventListener('click', function(event) {
            if (!audio.duration || !isFinite(audio.duration)) return;
            var rect = progressWrap.getBoundingClientRect();
            var ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
            audio.currentTime = ratio * audio.duration;
        });
    }

    player.addEventListener('click', function(event) {
        // Favoriting can replace the clicked song row before this handler runs.
        if (event.composedPath().some(function(element) {
            return element instanceof Element && element.matches('.music-btn, .music-progress-wrap, .music-tools-panel');
        })) return;
        player.classList.toggle('show-progress');
    });

    // Browsers only allow sound after the visitor's first click, tap or key press. Phones count
    // the end of a tap (pointerup / touchend / click), not its start, so all of those are listened to.
    // Controls that start or stop playback themselves are left alone, or a press on "play" would
    // start the music here and the click would then pause it again.
    function retryAutoplay(event) {
        if (!autoplayRetryPending || getPausedPreference()) return;
        if (event.target && event.target.closest && event.target.closest('#musicPlayer, .music-standalone-toggle-btn, [data-act="play"], [data-act="prev"], [data-act="next"], [data-row], .g-scard')) return;
        initAudioReactiveState();
        resumeAudioContext();
        play(false).then(function(played) {
            if (played) removeAutoplayRetry();
        });
    }

    var RETRY_EVENTS = ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'];
    function removeAutoplayRetry() {
        RETRY_EVENTS.forEach(function (name) { document.removeEventListener(name, retryAutoplay, true); });
    }

    function addAutoplayRetry() {
        RETRY_EVENTS.forEach(function (name) { document.addEventListener(name, retryAutoplay, { capture: true, passive: true }); });
    }

    // Lock-screen, headset and keyboard media keys go through the same play / pause as the
    // buttons, so a pause made there is remembered too.
    if ('mediaSession' in navigator) {
        try {
            navigator.mediaSession.setActionHandler('play', function () { if (!isPlaying && !playPending) togglePlay(); });
            navigator.mediaSession.setActionHandler('pause', function () { if (isPlaying || playPending) togglePlay(); });
            navigator.mediaSession.setActionHandler('previoustrack', function () { changeSong('prev'); });
            navigator.mediaSession.setActionHandler('nexttrack', function () { changeSong('next'); });
        } catch (error) {}
        document.addEventListener('sitemusicchange', function (event) {
            var song = event.detail && event.detail.song;
            if (!song || typeof MediaMetadata === 'undefined') return;
            try {
                navigator.mediaSession.metadata = new MediaMetadata({ title: song.name, artist: song.artist, artwork: song.cover ? [{ src: song.cover }] : [] });
            } catch (error) {}
        });
    }

    window.SiteMusicPlayer = {
        playlist: function () { return playlist.slice(); },
        current: function () { return { index: plIdx, song: playlist[plIdx] || null }; },
        albums: function () { return remoteAlbums.concat(localPlaylist.length ? [{ id: 'local', name: '原有歌单' }] : []); },
        album: function () { return albumId; },
        status: function () { return statusMessage; },
        selectAlbum: selectAlbum,
        select: function (index) {
            if (!Number.isInteger(index) || index < 0 || index >= playlist.length) return Promise.resolve(false);
            playRequest++; audio.pause(); audio.currentTime = 0; plIdx = index; restoredState = null;
            applySong(playlist[plIdx]); savePlayerState(true); return play(true);
        },
        seek: function (time) { if (Number.isFinite(time) && Number.isFinite(audio.duration)) audio.currentTime = Math.max(0, Math.min(time, audio.duration)); }
    };
    loadConfig().then(function(result) {
        if (result.disabled) {
            player.style.display = 'none';
            var toggle = document.querySelector('.music-standalone-toggle-btn');
            if (toggle) toggle.style.display = 'none';
            return;
        }
        var cfgMode = result.config && result.config.mode;
        playMode = (cfgMode === 'single' || cfgMode === 'random' || cfgMode === 'list') ? cfgMode : 'list';
        var cfgVolRaw = result.config && typeof result.config.default_volume === 'number' ? result.config.default_volume : 30;
        var cfgVol = Math.max(0, Math.min(100, cfgVolRaw)) / 100;
        var allowAutoplay = Boolean(result.config && result.config.autoplay === true);

        return initialPlaylist(result.config).then(function (songs) {
        playlist = songs;
        var targetVol = cfgVol;
        if (restoredState) {
            var savedIndex = playlist.findIndex(function (song) { return song.url === restoredState.songUrl; });
            if (savedIndex >= 0 && (!restoredState.albumId || restoredState.albumId === albumId)) { plIdx = savedIndex; restoredState.index = savedIndex; }
            else if (!restoredState.songUrl && albumId === 'local' && Number.isInteger(restoredState.index) && restoredState.index >= 0 && restoredState.index < playlist.length) plIdx = restoredState.index;
            else restoredState.time = 0;
            if (restoredState.volumeCustom === true && isFinite(restoredState.volume)) {
                userAdjustedVolume = true;
                targetVol = Math.max(0, Math.min(1, restoredState.volume));
            }
        }
        audio.volume = targetVol;
        if (volumeSlider) {
            volumeSlider.value = Math.round(targetVol * 100);
            paintVolume(volumeSlider.value);
        }
        loadSong('init');
        // 自动播放仅在后台开启时生效，且遵循访客上次手动暂停偏好
        var wasPlaying = allowAutoplay && !getPausedPreference();
        restoredState = null;
        document.dispatchEvent(new CustomEvent('sitemusicready'));

        if (playlist.length && wasPlaying) {
            play(false).then(function(played) {
                if (!played && audio.getAttribute('src')) {
                    autoplayRetryPending = true;
                    addAutoplayRetry();
                }
            });
        }
        });
    });
})();

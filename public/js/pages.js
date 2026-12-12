(function () {
    if (window.__pagesReady) return;
    window.__pagesReady = true;
    function initProjectSearch() {
        var input = document.getElementById('projectSearch');
        var entries = Array.prototype.slice.call(document.querySelectorAll('.project-entry'));
        var empty = document.getElementById('projectEmpty');
        if (!input || !entries.length || input.dataset.searchReady === '1') return;
        input.dataset.searchReady = '1';
        input.addEventListener('input', function () {
            var query = input.value.trim().toLowerCase();
            var visible = 0;
            entries.forEach(function (entry) {
                var matched = !query || (entry.getAttribute('data-search') || '').indexOf(query) !== -1;
                entry.hidden = !matched;
                if (matched) visible += 1;
            });
            if (empty) empty.style.display = visible ? 'none' : 'block';
        });
    }

    function initAlbums() {
        var search = document.getElementById('albumSearch');
        var albumList = document.getElementById('albumList');
        var albumGrid = document.getElementById('albumGrid');
        var gallery = document.getElementById('galleryView');
        var galleryName = document.getElementById('galleryName');
        var galleryCount = document.getElementById('galleryCount');
        var photoGrid = document.getElementById('photoGrid');
        var timelineNav = document.getElementById('galleryTimelineNav');
        var back = document.getElementById('galleryBack');
        var lightbox = document.getElementById('photoLightbox');
        var lightboxImage = document.getElementById('lightboxImage');
        var lightboxCaption = document.getElementById('lightboxCaption');
        var lightboxCounter = document.getElementById('lightboxCounter');
        var previousPhoto = document.getElementById('lightboxPrev');
        var nextPhoto = document.getElementById('lightboxNext');
        var searchEmpty = document.getElementById('albumSearchEmpty');
        var resultCount = document.getElementById('albumResultCount');
        if (!albumList || !albumGrid || !gallery || !photoGrid || albumList.dataset.initialized === '1') return;
        albumList.dataset.initialized = '1';
        // Fixed overlays must sit outside the page's stacking context.
        if (lightbox) document.body.appendChild(lightbox);
        var albums = [];
        var timelineObserver = null;
        var lightboxPhotos = [];
        var currentPhoto = 0;
        var activeCard = null;
        var albumsLoading = false;

        function escapeHtml(value) {
            return String(value || '').replace(/[&<>"']/g, function (char) {
                return {'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char];
            });
        }
        function displayCaption(photo) {
            var caption = String(photo.caption || '').trim();
            return /^(photo_[a-f0-9]+|[a-f0-9]{24,}|\d{8,})$/i.test(caption) ? '' : caption;
        }

        function showPhoto(index) {
            if (!lightboxPhotos[index]) return;
            currentPhoto = index;
            var photo = lightboxPhotos[index];
            var safePrev = (window.SiteLibrary && window.SiteLibrary.safeUrl) ? window.SiteLibrary.safeUrl(photo.preview_url || photo.url, true) : '';
            var safeOrig = (window.SiteLibrary && window.SiteLibrary.safeUrl) ? window.SiteLibrary.safeUrl(photo.url, true) : '';
            lightboxImage.src = safePrev || safeOrig || 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
            var original = document.getElementById('lightboxOriginal');
            if (original) {
                if (safeOrig) { original.href = safeOrig; original.hidden = false; }
                else { original.removeAttribute('href'); original.hidden = true; }
            }
            lightboxImage.alt = displayCaption(photo) || '第 ' + (index + 1) + ' 张相册照片';
            if (lightboxCaption) lightboxCaption.textContent = displayCaption(photo) || galleryName.textContent;
            if (lightboxCounter) lightboxCounter.textContent = (index + 1) + ' / ' + lightboxPhotos.length;
            if (previousPhoto) previousPhoto.disabled = index === 0;
            if (nextPhoto) nextPhoto.disabled = index === lightboxPhotos.length - 1;
        }
        function openLightbox(index) {
            if (!lightbox || !lightboxImage) return;
            showPhoto(index);
            lightbox.classList.add('is-open');
            window.SiteUX.openDialog(lightbox, closeLightbox, lightbox.querySelector('.lightbox-close'));
        }

        function closeLightbox() {
            if (!lightbox) return;
            lightbox.classList.remove('is-open');
            window.SiteUX.closeDialog(lightbox);
        }

        function filterAlbums() {
            var query = search ? search.value.trim().toLowerCase() : '';
            var visible = 0;
            albumGrid.querySelectorAll('.album-card').forEach(function (card) {
                card.hidden = !!query && (card.getAttribute('data-search') || '').indexOf(query) === -1;
                if (!card.hidden) visible += 1;
            });
            if (resultCount) resultCount.textContent = query ? '找到 ' + visible + ' 个相册' : '共 ' + albums.length + ' 个相册';
            if (searchEmpty) searchEmpty.hidden = !query || visible > 0 || !albums.length;
        }

        function getTimelinePhotos(album) {
            return (Array.isArray(album.timeline) ? album.timeline : []).reduce(function (all, node) {
                return all.concat(Array.isArray(node.photos) ? node.photos : []);
            }, []);
        }

        function photoButton(photo) {
            var item = document.createElement('button');
            item.type = 'button';
            item.className = 'photo-item';
            var photoIndex = lightboxPhotos.length;
            lightboxPhotos.push(photo);
            item.setAttribute('aria-label', '查看照片：' + (displayCaption(photo) || '第 ' + (photoIndex + 1) + ' 张'));
            var image = document.createElement('img');
            var original = window.SiteLibrary.safeUrl(photo.url, true);
            var thumbnail = window.SiteLibrary.safeUrl(photo.thumbnail || window.PhotoThumbnails && window.PhotoThumbnails[photo.url], true);
            if (thumbnail || original) image.src = thumbnail || original;
            image.addEventListener('error', function () { if (original && image.getAttribute('src') !== original) image.src = original; }, { once: true });
            image.alt = displayCaption(photo) || '第 ' + (photoIndex + 1) + ' 张相册照片';
            image.loading = 'lazy';
            image.decoding = 'async';
            var caption = document.createElement('span');
            caption.className = 'photo-caption';
            caption.textContent = displayCaption(photo);
            item.appendChild(image);
            item.appendChild(caption);
            item.addEventListener('click', function () { openLightbox(photoIndex); });
            return item;
        }

        function appendPhotoSection(parent, photos, label) {
            if (!photos.length) return;
            var section = document.createElement('section');
            section.className = 'gallery-photo-section';
            if (label) {
                var heading = document.createElement('h2');
                heading.className = 'gallery-section-title';
                heading.textContent = label;
                section.appendChild(heading);
            }
            var grid = document.createElement('div');
            grid.className = 'photo-grid';
            photos.forEach(function (photo) { grid.appendChild(photoButton(photo)); });
            section.appendChild(grid);
            parent.appendChild(section);
        }

        var timelineScrollHandler = null;
        function renderTimelineNav(album) {
            if (!timelineNav) return;
            timelineNav.innerHTML = '';
            var nodes = Array.isArray(album.timeline) ? album.timeline : [];
            if (!nodes.length) {
                timelineNav.hidden = true;
                return;
            }
            timelineNav.hidden = false;
            var navTitle = document.createElement('div');
            navTitle.className = 'gallery-timeline-nav-title';
            navTitle.textContent = '时间线 · ' + nodes.length + ' 节点';
            timelineNav.appendChild(navTitle);
            var navList = document.createElement('div');
            navList.className = 'gallery-timeline-nav-list';
            nodes.forEach(function (node, index) {
                var button = document.createElement('button');
                button.type = 'button';
                button.className = 'gallery-timeline-nav-item';
                button.setAttribute('data-timeline-index', String(index));
                var textWrap = document.createElement('span');
                textWrap.className = 'gallery-timeline-nav-text';
                var date = document.createElement('span');
                date.className = 'gallery-timeline-nav-date';
                date.textContent = node.date || '未标注日期';
                var title = document.createElement('span');
                title.className = 'gallery-timeline-nav-label';
                title.textContent = node.title || '未命名节点';
                textWrap.appendChild(date);
                textWrap.appendChild(title);
                var count = document.createElement('span');
                count.className = 'gallery-timeline-nav-count';
                count.textContent = String((Array.isArray(node.photos) ? node.photos.length : 0));
                button.appendChild(textWrap);
                button.appendChild(count);
                button.addEventListener('click', function () {
                    var target = photoGrid.querySelector('[data-timeline-index="' + index + '"]');
                    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                });
                navList.appendChild(button);
            });
            timelineNav.appendChild(navList);
        }

        function setActiveTimelineIndex(buttons, index) {
            buttons.forEach(function (button) {
                var active = button.getAttribute('data-timeline-index') === index;
                button.classList.toggle('is-active', active);
                button.setAttribute('aria-current', active ? 'true' : 'false');
                if (active && window.innerWidth <= 760 && button.scrollIntoView) {
                    button.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
                }
            });
        }

        function observeTimeline() {
            if (timelineObserver) { timelineObserver.disconnect(); timelineObserver = null; }
            if (timelineScrollHandler) { window.removeEventListener('scroll', timelineScrollHandler); timelineScrollHandler = null; }
            if (!timelineNav) return;
            var buttons = Array.prototype.slice.call(timelineNav.querySelectorAll('.gallery-timeline-nav-item'));
            var entries = Array.prototype.slice.call(photoGrid.querySelectorAll('.gallery-timeline-node'));
            if (!buttons.length || !entries.length) return;
            var syncActive = function () {
                if (!gallery.classList.contains('is-visible')) return;
                var picked = entries[0];
                var pivot = 160;
                entries.forEach(function (entry) {
                    if (entry.getBoundingClientRect().top <= pivot) picked = entry;
                });
                if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 24) {
                    picked = entries[entries.length - 1];
                }
                setActiveTimelineIndex(buttons, picked.getAttribute('data-timeline-index'));
            };
            if (window.IntersectionObserver) {
                timelineObserver = new IntersectionObserver(function () { syncActive(); }, { rootMargin: '-18% 0px -68% 0px', threshold: 0 });
                entries.forEach(function (entry) { timelineObserver.observe(entry); });
            }
            var ticking = false;
            timelineScrollHandler = function () {
                if (ticking) return;
                ticking = true;
                requestAnimationFrame(function () { ticking = false; syncActive(); });
            };
            window.addEventListener('scroll', timelineScrollHandler, { passive: true });
            syncActive();
        }

        function appendTimeline(parent, album) {
            var nodes = Array.isArray(album.timeline) ? album.timeline : [];
            if (!nodes.length) return;
            var timeline = document.createElement('div');
            timeline.className = 'gallery-timeline';
            nodes.forEach(function (node, index) {
                var entry = document.createElement('article');
                entry.className = 'gallery-timeline-node';
                entry.setAttribute('data-timeline-index', String(index));
                var marker = document.createElement('div');
                marker.className = 'gallery-timeline-marker';
                marker.setAttribute('aria-hidden', 'true');
                var content = document.createElement('div');
                content.className = 'gallery-timeline-content';
                var date = document.createElement('div');
                date.className = 'gallery-timeline-date';
                date.textContent = node.date || '';
                var title = document.createElement('h2');
                title.className = 'gallery-section-title';
                title.textContent = node.title || '未命名节点';
                content.appendChild(date);
                content.appendChild(title);
                if (node.description) {
                    var description = document.createElement('p');
                    description.className = 'gallery-timeline-description';
                    description.textContent = node.description;
                    content.appendChild(description);
                }
                if (Array.isArray(node.photos) && node.photos.length) {
                    var grid = document.createElement('div');
                    grid.className = 'timeline-photo-list';
                    node.photos.forEach(function (photo) { grid.appendChild(photoButton(photo)); });
                    content.appendChild(grid);
                }
                entry.appendChild(marker);
                entry.appendChild(content);
                timeline.appendChild(entry);
            });
            parent.appendChild(timeline);
        }

        function bindCards() {
            var cards = Array.prototype.slice.call(albumGrid.querySelectorAll('.album-card'));
            cards.forEach(function (card) {
                function openAlbum() {
                    var album = albums[Number(card.getAttribute('data-album-index'))];
                    if (!album) return;
                    activeCard = card;
                    lightboxPhotos = [];
                    var legacyPhotos = Array.isArray(album.photos) ? album.photos : [];
                    var archivedPhotos = getTimelinePhotos(album);
                    galleryName.textContent = album.title;
                    galleryCount.textContent = '共 ' + (legacyPhotos.length + archivedPhotos.length) + ' 张照片';
                    photoGrid.innerHTML = '';
                    renderTimelineNav(album);
                    appendTimeline(photoGrid, album);
                    appendPhotoSection(photoGrid, legacyPhotos, '未归档照片');
                    observeTimeline();
                    albumList.style.display = 'none';
                    gallery.classList.add('is-visible');
                    galleryName.setAttribute('tabindex', '-1');
                    galleryName.focus({ preventScroll: true });
                    window.scrollTo({ top: 0, behavior: 'instant' });
                }
                card.addEventListener('click', openAlbum);
                card.addEventListener('keydown', function (event) {
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        openAlbum();
                    }
                });
            });
            filterAlbums();
            openFromUrl();
        }
        function openFromUrl() {
            if (!albumGrid.isConnected) return;
            var params = new URLSearchParams(location.search);
            var index = albums.findIndex(function (album) { return album.id === params.get('album'); });
            if (index < 0) return;
            var card = albumGrid.querySelector('[data-album-index="' + index + '"]');
            if (!card) return;
            card.click();
            var photo = params.get('photo');
            var photoId = params.get('photo_id');
            if (photoId) {
                var match = lightboxPhotos.findIndex(function (item) { return item.id === photoId; });
                if (match >= 0) openLightbox(match);
            } else if (photo !== null && /^\d+$/.test(photo)) openLightbox(Number(photo));
        }

        function imageTag(photo) {
            if (!photo || !photo.url) return '<div class="album-empty-cover"></div>';
            var original = window.SiteLibrary.safeUrl(photo.url, true);
            var previewUrl = window.SiteLibrary.safeUrl(photo.thumbnail || window.PhotoThumbnails && window.PhotoThumbnails[photo.url], true) || original;
            if (!previewUrl) return '<div class="album-empty-cover"></div>';
            return '<img src="' + escapeHtml(previewUrl) + '" data-original="' + escapeHtml(original) + '" alt="" loading="lazy" decoding="async">';
        }

        if (back) back.addEventListener('click', function () {
            if (timelineObserver) { timelineObserver.disconnect(); timelineObserver = null; }
            if (timelineScrollHandler) { window.removeEventListener('scroll', timelineScrollHandler); timelineScrollHandler = null; }
            gallery.classList.remove('is-visible');
            albumList.style.display = '';
            if (activeCard) activeCard.focus();
        });
        if (lightbox) lightbox.addEventListener('click', function (event) {
            if (event.target === lightbox || event.target.closest('.lightbox-close')) closeLightbox();
        });
        document.addEventListener('keydown', function (event) {
            if (!lightbox || !lightbox.isConnected || !lightbox.classList.contains('is-open')) return;
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                event.preventDefault(); showPhoto(currentPhoto + (event.key === 'ArrowRight' ? 1 : -1));
            }
        });
        if (previousPhoto) previousPhoto.addEventListener('click', function () { showPhoto(currentPhoto - 1); });
        if (nextPhoto) nextPhoto.addEventListener('click', function () { showPhoto(currentPhoto + 1); });
        if (lightboxImage) {
            var touchStart = null;
            lightboxImage.addEventListener('touchstart', function (event) {
                touchStart = event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null;
            }, { passive: true });
            lightboxImage.addEventListener('touchend', function (event) {
                if (!touchStart || !event.changedTouches.length) return;
                var distance = event.changedTouches[0].clientX - touchStart.x;
                var vertical = event.changedTouches[0].clientY - touchStart.y;
                if (Math.abs(distance) > 60 && Math.abs(distance) > Math.abs(vertical) * 1.5) showPhoto(currentPhoto + (distance < 0 ? 1 : -1));
                touchStart = null;
            }, { passive: true });
            lightboxImage.addEventListener('touchcancel', function () { touchStart = null; }, { passive: true });
            lightboxImage.addEventListener('error', function () { if (lightboxCaption) lightboxCaption.textContent = '这张照片暂时无法加载，可以继续浏览其他照片。'; });
        }
        if (search) search.addEventListener('input', filterAlbums);
        var clearSearch = document.getElementById('albumSearchClear');
        if (clearSearch) clearSearch.addEventListener('click', function () { search.value = ''; filterAlbums(); search.focus(); });
        document.addEventListener('globalpagebeforechange', function () {
            if (timelineObserver) { timelineObserver.disconnect(); timelineObserver = null; }
            if (timelineScrollHandler) { window.removeEventListener('scroll', timelineScrollHandler); timelineScrollHandler = null; }
        });
        document.addEventListener('globalpagechange', function () { if (gallery.isConnected && gallery.classList.contains('is-visible')) observeTimeline(); });
        document.addEventListener('globalpagechange', function () { if (albumList.isConnected && albums.length) openFromUrl(); });

        function loadAlbums() {
        if (albumsLoading) return;
        albumsLoading = true;
        albumGrid.innerHTML = '<div class="posts-loading"><span>正在读取照片墙...</span></div>';
        albumGrid.setAttribute('aria-busy', 'true');
        return window.SiteUX.fetchJson('admin/photo-wall.php').then(function (result) {
            albums = result && result.success && Array.isArray(result.data) ? result.data : [];
            if (!albums.length) {
                albumGrid.innerHTML = '<div class="posts-empty"><p>照片墙暂时没有分组。</p></div>';
                if (resultCount) resultCount.textContent = '共 0 个相册';
                if (searchEmpty) searchEmpty.hidden = true;
                return;
            }
            albumGrid.innerHTML = albums.map(function (album, index) {
                var photos = Array.isArray(album.photos) ? album.photos : [];
                var allPhotos = photos.concat(getTimelinePhotos(album));
                var nodes = Array.isArray(album.timeline) ? album.timeline : [];
                var searchText = [album.title, album.description, album.date].concat(nodes.reduce(function (values, node) {
                    return values.concat([node.date, node.title, node.description], (node.photos || []).map(function (photo) { return photo.caption; }));
                }, [])).concat(photos.map(function (photo) { return photo.caption; })).join(' ').toLowerCase();
                return '<article class="album-card" role="button" aria-label="打开相册：' + escapeHtml(album.title || '未命名分组') + '" data-album-index="' + index + '" data-search="' + escapeHtml(searchText) + '" tabindex="0"><div class="album-stack"><div class="album-layer back">' + imageTag(allPhotos[2] || allPhotos[0]) + '</div><div class="album-layer middle">' + imageTag(allPhotos[1] || allPhotos[0]) + '</div><div class="album-cover">' + imageTag(allPhotos[0]) + '</div></div><div class="album-meta"><h2 class="album-title">' + escapeHtml(album.title || '未命名分组') + '</h2><span class="album-date">' + escapeHtml(album.date || '') + '</span><p class="album-description">' + escapeHtml(album.description || '') + '</p><span class="album-photo-count">' + allPhotos.length + ' 张照片</span></div></article>';
            }).join('');
            albumGrid.querySelectorAll('img[data-original]').forEach(function (image) {
                image.addEventListener('error', function () { image.src = image.getAttribute('data-original'); }, { once: true });
            });
            bindCards();
        }).catch(function () {
            albumGrid.innerHTML = '<div class="load-error"><p>照片墙暂时没有加载成功。</p><button type="button">重新加载</button></div>';
            albumGrid.querySelector('button').addEventListener('click', loadAlbums);
        }).finally(function () { albumsLoading = false; albumGrid.removeAttribute('aria-busy'); });
        }
        loadAlbums();
    }

    function initContactForm() {
        var form = document.getElementById('contactPageForm');
        if (!form) return;
        form.addEventListener('submit', function (event) {
            event.preventDefault();
            var name = form.elements.name.value.trim();
            var message = form.elements.message.value.trim();
            var targetMail = (window.__globalSiteContent && window.__globalSiteContent.contact && window.__globalSiteContent.contact.email) || 'hello@example.com'; window.location.href = 'mailto:' + encodeURIComponent(targetMail) + '?subject=' + encodeURIComponent('来自 ' + (name || '主页访客') + ' 的留言') + '&body=' + encodeURIComponent(message);
        });
    }

    function init() {
        initProjectSearch();
        initAlbums();
        initContactForm();
    }

    document.addEventListener('globalpagechange', init);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();

(function () {
    'use strict';
    if (window.PostTools) return;
    var dialog;
    var flushReading = null;
    var standaloneProgressEl = null;
    var openRequest = 0;

    var ICONS = {
        bookmark: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/></svg>',
        bookmarkOn: '<svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/></svg>',
        link: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>',
        share: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>',
        ext: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>'
    };

    function close() {
        ++openRequest;
        if (flushReading) { flushReading(); flushReading = null; }
        if (!dialog) return;
        dialog.classList.remove('is-open');
        window.SiteUX.closeDialog(dialog);
    }

    function escapeText(value) {
        return String(value || '').replace(/[&<>"]/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
        });
    }

    function drawWrapped(ctx, value, x, y, width, height, maxLines) {
        var chars = Array.from(String(value || ''));
        var line = ''; var lines = 0;
        for (var i = 0; i < chars.length; i++) {
            if (ctx.measureText(line + chars[i]).width > width && line) {
                ctx.fillText(line, x, y + lines * height); lines++; line = '';
                if (lines >= maxLines - 1) {
                    line = chars.slice(i).join('');
                    while (line && ctx.measureText(line + '…').width > width) line = line.slice(0, -1);
                    ctx.fillText(line + '…', x, y + lines * height); return;
                }
            }
            line += chars[i];
        }
        if (line) ctx.fillText(line, x, y + lines * height);
    }

    function roundRectPath(ctx, x, y, w, h, r) {
        ctx.beginPath();
        ctx.moveTo(x + r, y);
        ctx.lineTo(x + w - r, y);
        ctx.quadraticCurveTo(x + w, y, x + w, y + r);
        ctx.lineTo(x + w, y + h - r);
        ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
        ctx.lineTo(x + r, y + h);
        ctx.quadraticCurveTo(x, y + h, x, y + h - r);
        ctx.lineTo(x, y + r);
        ctx.quadraticCurveTo(x, y, x + r, y);
        ctx.closePath();
    }

    function shareCard(post) {
        var siteName = (window.__globalSiteContent && window.__globalSiteContent.site_name) || 'XiGua_Ohh';
        return Promise.resolve(document.fonts && document.fonts.ready).then(function () {
            var canvas = document.createElement('canvas'); canvas.width = 1200; canvas.height = 630;
            var ctx = canvas.getContext('2d');
            if (!ctx) throw new Error('浏览器无法生成分享卡片。');

            // Liquid Glass pastel ambient canvas
            var base = ctx.createLinearGradient(0, 0, 1200, 630);
            base.addColorStop(0, '#dbd4fa');
            base.addColorStop(0.52, '#edf2fc');
            base.addColorStop(1, '#f8dde9');
            ctx.fillStyle = base;
            ctx.fillRect(0, 0, 1200, 630);

            var g1 = ctx.createRadialGradient(180, 110, 20, 180, 110, 420);
            g1.addColorStop(0, 'rgba(162, 144, 248, 0.55)');
            g1.addColorStop(1, 'rgba(162, 144, 248, 0)');
            ctx.fillStyle = g1; ctx.fillRect(0, 0, 1200, 630);

            var g2 = ctx.createRadialGradient(1040, 520, 20, 1040, 520, 440);
            g2.addColorStop(0, 'rgba(224, 50, 91, 0.25)');
            g2.addColorStop(1, 'rgba(224, 50, 91, 0)');
            ctx.fillStyle = g2; ctx.fillRect(0, 0, 1200, 630);

            // Centered porcelain frosted glass sheet
            ctx.save();
            ctx.shadowColor = 'rgba(40, 40, 110, 0.16)';
            ctx.shadowBlur = 42;
            ctx.shadowOffsetY = 18;
            roundRectPath(ctx, 56, 52, 1088, 526, 34);
            ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
            ctx.fill();
            ctx.restore();

            roundRectPath(ctx, 56, 52, 1088, 526, 34);
            ctx.lineWidth = 2;
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.96)';
            ctx.stroke();

            // Header badge + brand
            ctx.font = '600 22px sans-serif';
            ctx.fillStyle = '#d92b55';
            ctx.fillText(siteName + ' · 帖子与动态', 108, 122);

            if (post.category) {
                var catText = String(post.category).slice(0, 16);
                ctx.font = '600 18px sans-serif';
                var cw = ctx.measureText(catText).width + 32;
                roundRectPath(ctx, 1092 - cw, 94, cw, 38, 19);
                ctx.fillStyle = 'rgba(224, 50, 91, 0.12)';
                ctx.fill();
                ctx.fillStyle = '#d92b55';
                ctx.fillText(catText, 1092 - cw + 16, 120);
            }

            // Title
            ctx.fillStyle = '#10101c';
            ctx.font = 'bold 48px sans-serif';
            drawWrapped(ctx, post.title || '无标题', 108, 206, 984, 68, 3);

            // Summary
            ctx.fillStyle = 'rgba(28, 28, 56, 0.68)';
            ctx.font = '25px sans-serif';
            var excerpt = post.subtitle || window.SiteLibrary.text(post.content || '');
            drawWrapped(ctx, excerpt, 108, 412, 984, 38, 2);

            // Footer hairline + URL
            ctx.strokeStyle = 'rgba(40, 40, 100, 0.1)';
            ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(108, 504); ctx.lineTo(1092, 504); ctx.stroke();

            ctx.fillStyle = '#d92b55';
            ctx.font = '600 19px sans-serif';
            drawWrapped(ctx, window.SiteLibrary.postUrl(post.id), 108, 542, 984, 24, 1);

            return new Promise(function (resolve, reject) {
                canvas.toBlob(function (blob) { if (blob) resolve(blob); else reject(new Error('分享卡片生成失败。')); }, 'image/png');
            });
        }).then(function (blob) {
            window.SiteLibrary.download(blob, '帖子分享卡-' + String(post.id).replace(/[^a-z0-9_-]/gi, '') + '.png');
        });
    }

    function safeMediaUrl(value) {
        if (!value) return '';
        return window.SiteLibrary && window.SiteLibrary.safeUrl ? window.SiteLibrary.safeUrl(value, true) : '';
    }

    function linkifyBareUrls(container) {
        if (!container || !window.TreeWalker) return;
        var walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, null);
        var textNodes = [];
        var node;
        while ((node = walker.nextNode())) {
            if (!node.nodeValue || node.nodeValue.indexOf('http') === -1) continue;
            var p = node.parentElement;
            if (p && p.closest('a, code, pre, script, style')) continue;
            textNodes.push(node);
        }
        var urlRe = /https?:\/\/[^\s<>"'\u3000]+/g;
        var trailRe = /[.,;:!?)\]\}，。；！？）】》]+$/;
        textNodes.forEach(function (tNode) {
            var val = tNode.nodeValue;
            urlRe.lastIndex = 0;
            var match;
            var lastIdx = 0;
            var frag = null;
            while ((match = urlRe.exec(val)) !== null) {
                var raw = match[0];
                var clean = raw.replace(trailRe, '');
                var trailing = raw.slice(clean.length);
                var safe = window.SiteLibrary && window.SiteLibrary.safeUrl ? window.SiteLibrary.safeUrl(clean, false) : clean;
                if (!safe) continue;
                if (!frag) frag = document.createDocumentFragment();
                if (match.index > lastIdx) frag.appendChild(document.createTextNode(val.slice(lastIdx, match.index)));
                var a = document.createElement('a');
                a.href = safe;
                a.target = '_blank';
                a.rel = 'noopener noreferrer';
                a.className = 'post-auto-link';
                a.textContent = clean;
                frag.appendChild(a);
                if (trailing) frag.appendChild(document.createTextNode(trailing));
                lastIdx = match.index + raw.length;
            }
            if (frag) {
                if (lastIdx < val.length) frag.appendChild(document.createTextNode(val.slice(lastIdx)));
                tNode.parentNode.replaceChild(frag, tNode);
            }
        });
    }

    function enhanceReaderContent(content) {
        content.querySelectorAll('pre').forEach(function (pre) {
            if (pre.parentElement && pre.parentElement.classList.contains('post-code-wrap')) return;
            var wrap = document.createElement('div');
            wrap.className = 'post-code-wrap';
            pre.parentNode.insertBefore(wrap, pre);
            wrap.appendChild(pre);
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'post-code-copy';
            btn.textContent = '复制代码';
            btn.addEventListener('click', function () {
                window.SiteLibrary.copy(pre.textContent || '').then(function () {
                    btn.textContent = '已复制 ✓';
                    setTimeout(function () { btn.textContent = '复制代码'; }, 1800);
                }).catch(function () { btn.textContent = '复制失败'; });
            });
            wrap.appendChild(btn);
        });
        var headings = Array.prototype.slice.call(content.querySelectorAll('h2, h3'));
        var tocItems = [];
        headings.forEach(function (h, i) {
            var text = (h.textContent || '').trim();
            if (!text) return;
            var hid = 'lh-sec-' + i;
            h.id = hid;
            tocItems.push({ el: h, level: h.tagName === 'H3' ? 3 : 2, text: text });
        });
        return tocItems;
    }

    function buildTocBlock(tocItems, scrollElement) {
        if (tocItems.length < 2) return null;
        var details = document.createElement('details');
        details.className = 'post-toc';
        details.open = tocItems.length <= 6;
        var summary = document.createElement('summary');
        summary.textContent = '文章目录（' + tocItems.length + ' 节）';
        details.appendChild(summary);
        var list = document.createElement('ul');
        tocItems.forEach(function (item) {
            var li = document.createElement('li');
            li.className = item.level === 3 ? 'is-sub' : '';
            var a = document.createElement('button');
            a.type = 'button';
            a.textContent = item.text;
            a.addEventListener('click', function () {
                if (scrollElement) {
                    var offset = item.el.getBoundingClientRect().top - scrollElement.getBoundingClientRect().top + scrollElement.scrollTop - 78;
                    scrollElement.scrollTo({ top: Math.max(0, offset), behavior: 'smooth' });
                } else {
                    item.el.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }
            });
            li.appendChild(a);
            list.appendChild(li);
        });
        details.appendChild(list);
        return details;
    }

    function makeIconBtn(iconSvg, label, cls) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = cls || 'post-bar-btn';
        btn.innerHTML = iconSvg + '<span>' + escapeText(label) + '</span>';
        btn.setAttribute('aria-label', label);
        return btn;
    }

    function setBtnLabel(btn, iconSvg, text) {
        btn.innerHTML = iconSvg + '<span>' + escapeText(text) + '</span>';
        btn.setAttribute('aria-label', text);
    }

    function flashBtn(btn, iconSvg, tempLabel, origLabel, origIcon) {
        setBtnLabel(btn, iconSvg, tempLabel);
        clearTimeout(btn._flashTimer);
        btn._flashTimer = setTimeout(function () {
            setBtnLabel(btn, origIcon || iconSvg, origLabel);
        }, 1800);
    }

    function ensureStandaloneProgress() {
        if (standaloneProgressEl && standaloneProgressEl.isConnected) return standaloneProgressEl;
        var bar = document.createElement('div');
        bar.className = 'post-read-progress post-standalone-progress';
        bar.innerHTML = '<div class="post-read-progress-fill"></div>';
        document.body.appendChild(bar);
        standaloneProgressEl = bar.firstElementChild;
        return standaloneProgressEl;
    }

    function render(post, parent, scrollElement, headerRefs) {
        parent.textContent = '';
        var plain = window.SiteLibrary ? window.SiteLibrary.text(post.content || '') : '';
        var chars = Array.from(plain.replace(/\s+/g, '')).length;
        var mins = Math.max(1, Math.ceil(chars / 350));
        var site = window.__globalSiteContent || {};
        var siteName = String(site.site_name || 'XiGua_Ohh').trim() || 'XiGua_Ohh';
        var avatarSrc = safeMediaUrl(site.avatar) || 'assets/avatar-default.svg';
        var ssrArticle = !scrollElement ? parent.closest('[data-has-ssr-title="1"]') : null;
        if (ssrArticle) {
            ssrArticle.setAttribute('data-js-rendered', '1');
            var oldSsrMeta = ssrArticle.querySelector('.standalone-post-meta');
            if (oldSsrMeta) oldSsrMeta.hidden = true;
            var oldSsrH1 = ssrArticle.querySelector('.standalone-post-ssr-title');
            if (oldSsrH1) oldSsrH1.hidden = true;
        }
        if (!scrollElement && post.title) {
            document.title = post.title + ' - ' + siteName;
        }

        // 1. Editorial Hero
        var hero = document.createElement('header');
        hero.className = 'post-hero';

        var badges = document.createElement('div');
        badges.className = 'post-hero-badges';
        if (post.pinned) {
            var pin = document.createElement('span');
            pin.className = 'post-meta-pill is-pin';
            pin.textContent = '置顶';
            badges.appendChild(pin);
        }
        if (post.category) {
            var cat = document.createElement('span');
            cat.className = 'post-meta-pill is-cat';
            cat.textContent = post.category;
            badges.appendChild(cat);
        }
        if (post.post_type === 'moment' || post.post_type === 'note') {
            var pt = document.createElement('span');
            pt.className = 'post-meta-pill is-type';
            pt.textContent = post.post_type === 'moment' ? '轻动态' : '笔记';
            badges.appendChild(pt);
        }
        if (Array.isArray(post.tags) && post.tags.length) {
            post.tags.slice(0, 5).forEach(function (t) {
                var tg = document.createElement('span');
                tg.className = 'post-meta-pill';
                tg.textContent = '#' + t;
                badges.appendChild(tg);
            });
        }
        if (badges.childNodes.length) hero.appendChild(badges);

        var heroTitle = document.createElement(scrollElement ? 'h2' : 'h1');
        heroTitle.className = 'post-hero-title';
        heroTitle.textContent = post.title || '无标题';
        hero.appendChild(heroTitle);

        var subText = String(post.subtitle || '').trim();
        if (subText && plain.indexOf(subText) !== 0) {
            var lead = document.createElement('p');
            lead.className = 'post-hero-lead';
            lead.textContent = subText;
            hero.appendChild(lead);
        }

        // Author + reading metadata byline
        var byline = document.createElement('div');
        byline.className = 'post-byline';
        var avImg = document.createElement('img');
        avImg.className = 'post-byline-avatar';
        avImg.src = avatarSrc;
        avImg.alt = siteName;
        avImg.width = 30;
        avImg.height = 30;
        var byText = document.createElement('div');
        byText.className = 'post-byline-meta';
        var authorSpan = document.createElement('strong');
        authorSpan.textContent = siteName;
        byText.appendChild(authorSpan);
        if (post.created_at) {
            var dot1 = document.createElement('span'); dot1.className = 'post-byline-sep'; dot1.textContent = '·';
            var dt = document.createElement('time'); dt.textContent = String(post.created_at).slice(0, 16);
            byText.append(dot1, dt);
        }
        var dot2 = document.createElement('span'); dot2.className = 'post-byline-sep'; dot2.textContent = '·';
        var statSpan = document.createElement('span');
        statSpan.textContent = chars + ' 字 · 约 ' + mins + ' 分钟阅读';
        byText.append(dot2, statSpan);
        byline.append(avImg, byText);

        var saved = window.SiteLibrary.progress(post.id);
        var savedNovel = post.novel_mode && saved.novel;
        var finished = saved.ratio >= .98 && (!savedNovel || savedNovel.finished);
        var resumeBtn = document.createElement('button');
        resumeBtn.type = 'button';
        resumeBtn.className = 'post-resume-pill';
        resumeBtn.textContent = finished ? '已读完 · 回顶部' : '继续上次阅读';
        resumeBtn.hidden = saved.ratio < .05 && !(savedNovel && savedNovel.page > 0);
        byline.appendChild(resumeBtn);
        hero.appendChild(byline);

        // Action bindings (either in modal sticky bar or standalone toolbar)
        var actionContainer = headerRefs ? headerRefs.actionsEl : null;
        var toolsBar = null;
        if (!actionContainer) {
            toolsBar = document.createElement('div');
            toolsBar.className = 'post-tools';
            actionContainer = toolsBar;
        } else {
            // Reset dynamic buttons before close button
            Array.from(actionContainer.querySelectorAll('[data-post-action]')).forEach(function (n) { n.remove(); });
        }

        var closeBtn = headerRefs ? headerRefs.closeEl : null;
        function mountAction(el) {
            el.setAttribute('data-post-action', '1');
            if (closeBtn && closeBtn.parentNode === actionContainer) {
                actionContainer.insertBefore(el, closeBtn);
            } else {
                actionContainer.appendChild(el);
            }
        }

        var btnClass = headerRefs ? 'post-bar-btn' : 'post-bar-btn is-surface';
        var bookmarkBtn = makeIconBtn(ICONS.bookmark, '收藏', btnClass);
        function syncBookmark() {
            var isSaved = window.SiteLibrary.bookmarked(post.id);
            setBtnLabel(bookmarkBtn, isSaved ? ICONS.bookmarkOn : ICONS.bookmark, isSaved ? '已收藏' : '收藏');
            bookmarkBtn.setAttribute('aria-pressed', String(isSaved));
        }
        bookmarkBtn.addEventListener('click', function () {
            window.SiteLibrary.toggleBookmark(post.id);
            syncBookmark();
        });
        syncBookmark();

        var copyBtn = makeIconBtn(ICONS.link, '复制链接', btnClass);
        copyBtn.addEventListener('click', function () {
            window.SiteLibrary.copy(window.SiteLibrary.postUrl(post.id)).then(function () {
                flashBtn(copyBtn, ICONS.link, '已复制 ✓', '复制链接');
            }).catch(function () {
                flashBtn(copyBtn, ICONS.link, '复制失败', '复制链接');
            });
        });

        var shareBtn = makeIconBtn(ICONS.share, '分享卡', btnClass);
        shareBtn.addEventListener('click', function () {
            shareBtn.disabled = true;
            setBtnLabel(shareBtn, ICONS.share, '生成中…');
            shareCard(post).then(function () {
                flashBtn(shareBtn, ICONS.share, '已保存 ✓', '分享卡');
            }).catch(function () {
                flashBtn(shareBtn, ICONS.share, '生成失败', '分享卡');
            }).finally(function () {
                shareBtn.disabled = false;
            });
        });

        mountAction(bookmarkBtn);
        mountAction(copyBtn);
        mountAction(shareBtn);

        if (headerRefs) {
            var extLink = document.createElement('a');
            extLink.className = 'post-bar-btn post-bar-link';
            extLink.href = window.SiteLibrary.postUrl(post.id);
            extLink.innerHTML = ICONS.ext + '<span>独立页</span>';
            extLink.setAttribute('aria-label', '在新页面阅读全文');
            mountAction(extLink);

            if (headerRefs.badgeEl) {
                var badgeText = post.category || (post.post_type === 'moment' ? '轻动态' : post.post_type === 'note' ? '笔记' : '文章');
                headerRefs.badgeEl.textContent = badgeText;
            }
            if (headerRefs.titleEl) {
                headerRefs.titleEl.textContent = post.title || '无标题';
            }
        }

        if (toolsBar) hero.appendChild(toolsBar);

        var cov = safeMediaUrl(post.cover);
        var banner = null;
        if (cov) {
            banner = document.createElement('img');
            banner.className = 'post-reader-cover';
            banner.src = cov;
            banner.alt = post.title || '文章封面';
            banner.loading = 'lazy';
        }

        var divider = document.createElement('hr');
        divider.className = 'post-hero-divider';

        var content = document.createElement('div');
        content.className = 'post-reader-content';
        var sanitizedHtml = window.SiteLibrary.safeHtml(post.content || '<p>暂无正文</p>');
        var pager = null;
        var pageIndex = 0;
        var pageStarts = [0];
        var resumePage = 0;
        var renderNovelPage;

        if (post.novel_mode) {
            var charsLimit = Math.max(300, Math.min(10000, Number(post.chars_per_page) || 1800));
            var tmpWrap = document.createElement('div');
            tmpWrap.innerHTML = sanitizedHtml;
            var blocks = Array.from(tmpWrap.childNodes).filter(function (n) {
                return n.nodeType !== 3 || n.textContent.trim();
            });
            var pages = [];
            var currentNodes = [];
            var currentLen = 0;
            blocks.forEach(function (node, blockIndex) {
                var len = (node.textContent || '').trim().length;
                if (currentNodes.length && currentLen + len > charsLimit) {
                    pages.push(currentNodes);
                    pageStarts.push(blockIndex);
                    currentNodes = [];
                    currentLen = 0;
                }
                currentNodes.push(node.cloneNode(true));
                currentLen += len;
            });
            if (currentNodes.length) pages.push(currentNodes);
            if (pages.length > 1) {
                pager = document.createElement('div'); pager.className = 'post-reader-pager';
                var prevPage = document.createElement('button'); prevPage.type = 'button'; prevPage.textContent = '← 上一页';
                var pageInfo = document.createElement('span'); pageInfo.className = 'post-reader-page-info';
                var nextPage = document.createElement('button'); nextPage.type = 'button'; nextPage.textContent = '下一页 →';
                pager.append(prevPage, pageInfo, nextPage);
                renderNovelPage = function (idx, doScroll) {
                    pageIndex = Math.max(0, Math.min(pages.length - 1, idx));
                    content.textContent = '';
                    pages[pageIndex].forEach(function (n) { content.appendChild(n.cloneNode(true)); });
                    linkifyBareUrls(content);
                    enhanceReaderContent(content);
                    pageInfo.textContent = '第 ' + (pageIndex + 1) + ' / ' + pages.length + ' 页';
                    prevPage.disabled = pageIndex <= 0;
                    nextPage.disabled = pageIndex >= pages.length - 1;
                    if (doScroll) {
                        moved = true;
                        resumeBtn.hidden = true;
                        if (scrollElement) scrollElement.scrollTop = 0;
                        else content.scrollIntoView({ behavior: 'instant', block: 'start' });
                        save();
                    }
                };
                prevPage.addEventListener('click', function () { renderNovelPage(pageIndex - 1, true); });
                nextPage.addEventListener('click', function () { renderNovelPage(pageIndex + 1, true); });
                if (savedNovel && !finished) {
                    // 同样的段落可能在调整每页字数后移动到另一页。
                    pageStarts.forEach(function (start, i) {
                        if (start <= savedNovel.block) resumePage = i;
                    });
                }
                renderNovelPage(resumePage, false);
            } else {
                content.innerHTML = sanitizedHtml;
                linkifyBareUrls(content);
            }
        } else {
            content.innerHTML = sanitizedHtml;
            linkifyBareUrls(content);
        }

        var tocItems = !pager ? enhanceReaderContent(content) : [];
        var tocBlock = !pager ? buildTocBlock(tocItems, scrollElement) : null;

        var footnote = document.createElement('div');
        footnote.className = 'post-read-footnote';
        footnote.textContent = '阅读进度自动保存于本地浏览器';

        parent.append(hero);
        if (banner) parent.append(banner);
        parent.append(divider);
        if (tocBlock) parent.append(tocBlock);
        parent.append(content);
        if (pager) parent.append(pager);
        parent.append(footnote);

        if (scrollElement && Array.isArray(window.__lhPostsCache) && window.__lhPostsCache.length > 1) {
            var idx = window.__lhPostsCache.findIndex(function (x) { return String(x.id) === String(post.id); });
            if (idx >= 0) {
                var nav = document.createElement('div');
                nav.className = 'post-adj-nav';
                var prevPost = idx > 0 ? window.__lhPostsCache[idx - 1] : null;
                var nextPost = idx < window.__lhPostsCache.length - 1 ? window.__lhPostsCache[idx + 1] : null;
                if (prevPost) {
                    var bPrev = document.createElement('button');
                    bPrev.type = 'button';
                    bPrev.innerHTML = '<small>← 上一篇</small><strong>' + escapeText(prevPost.title || '无标题') + '</strong>';
                    bPrev.addEventListener('click', function () { open(prevPost); });
                    nav.appendChild(bPrev);
                }
                if (nextPost) {
                    var bNext = document.createElement('button');
                    bNext.type = 'button';
                    bNext.className = 'is-next';
                    bNext.innerHTML = '<small>下一篇 →</small><strong>' + escapeText(nextPost.title || '无标题') + '</strong>';
                    bNext.addEventListener('click', function () { open(nextPost); });
                    nav.appendChild(bNext);
                }
                if (nav.childNodes.length) parent.appendChild(nav);
            }
        }

        // Scroll & reading progress
        var scroller = scrollElement || window;
        var progressFill = headerRefs ? headerRefs.progressFillEl : ensureStandaloneProgress();
        var timer = null;
        var moved = false;

        function currentRatio() {
            if (scrollElement) {
                var max = scrollElement.scrollHeight - scrollElement.clientHeight;
                return max > 16 ? Math.max(0, Math.min(1, scrollElement.scrollTop / max)) : 0;
            }
            var rect = content.getBoundingClientRect();
            var readable = Math.max(0, rect.bottom + window.scrollY - window.innerHeight);
            if (readable <= 16) return 0;
            return Math.max(0, Math.min(1, window.scrollY / readable));
        }

        function overallRatio(ratio) {
            return pager ? (pageIndex + ratio) / pages.length : ratio;
        }

        function syncChrome() {
            var ratio = currentRatio();
            if (progressFill) {
                progressFill.style.transform = 'scaleX(' + overallRatio(ratio).toFixed(4) + ')';
                if (progressFill.parentElement) {
                    progressFill.parentElement.classList.toggle('is-hidden', ratio <= 0.001 && (scrollElement ? (scrollElement.scrollHeight - scrollElement.clientHeight <= 16) : (content.getBoundingClientRect().bottom + window.scrollY - window.innerHeight <= 16)));
                }
            }
            if (headerRefs && headerRefs.headerEl && scrollElement) {
                var showTitle = scrollElement.scrollTop > 76;
                if (heroTitle) {
                    var hr = headerRefs.headerEl.getBoundingClientRect();
                    var tr = heroTitle.getBoundingClientRect();
                    showTitle = tr.bottom < hr.bottom + 8;
                }
                headerRefs.headerEl.classList.toggle('is-scrolled', showTitle);
            }
            return ratio;
        }

        function save() {
            if (!parent.isConnected) return;
            clearTimeout(timer);
            var ratio = syncChrome();
            var pct = Math.round(overallRatio(ratio) * 100);
            footnote.textContent = pct > 0 ? ('已读 ' + pct + '% · 进度自动保存于此浏览器') : '阅读进度自动保存于此浏览器';
            if (moved || (!savedNovel && saved.ratio < .01)) {
                var novel = pager ? {
                    page: pageIndex, block: pageStarts[pageIndex], ratio: ratio, chars: charsLimit,
                    finished: pageIndex === pages.length - 1 && ratio >= .98,
                } : null;
                window.SiteLibrary.progress(post.id, overallRatio(ratio), novel);
            }
        }

        function onScroll() {
            moved = true;
            syncChrome();
            clearTimeout(timer);
            timer = setTimeout(save, 250);
        }

        scroller.addEventListener('scroll', onScroll, { passive: true });
        requestAnimationFrame(syncChrome);

        function cleanup() {
            save();
            scroller.removeEventListener('scroll', onScroll);
            clearTimeout(timer);
            if (!scrollElement && standaloneProgressEl && standaloneProgressEl.parentElement) {
                standaloneProgressEl.parentElement.remove();
                standaloneProgressEl = null;
            }
        }

        resumeBtn.addEventListener('click', function () {
            if (pager) renderNovelPage(resumePage, false);
            var ratio = finished ? 0 : (savedNovel ? savedNovel.ratio : saved.ratio);
            var anchor = savedNovel && !finished && savedNovel.chars !== charsLimit
                ? content.childNodes[savedNovel.block - pageStarts[pageIndex]] : null;
            if (anchor && anchor.scrollIntoView) {
                anchor.scrollIntoView({ behavior: 'instant', block: 'start' });
            } else if (scrollElement) {
                scrollElement.scrollTo({ top: ratio * (scrollElement.scrollHeight - scrollElement.clientHeight), behavior: 'instant' });
            } else {
                var height = content.getBoundingClientRect().bottom + window.scrollY - window.innerHeight;
                window.scrollTo({ top: ratio * Math.max(0, height), behavior: 'instant' });
            }
            moved = true;
            resumeBtn.hidden = true;
            save();
        });

        return cleanup;
    }

    function open(post) {
        var requestId = ++openRequest;
        if (post && post.id && !Object.prototype.hasOwnProperty.call(post, 'content')) {
            window.SiteUX.fetchJson('admin/public-content.php?action=post&id=' + encodeURIComponent(post.id)).then(function (result) {
                if (requestId !== openRequest) return;
                if (!result.data || typeof result.data.content !== 'string') throw new Error('加载文章失败');
                open(result.data);
            }).catch(function () {
                if (requestId === openRequest) location.href = window.SiteLibrary.postUrl(post.id);
            });
            return;
        }
        if (flushReading) { flushReading(); flushReading = null; }
        if (!dialog) {
            dialog = document.createElement('div');
            dialog.id = 'pagePostLightbox';
            dialog.className = 'page-post-lightbox';
            dialog.innerHTML =
                '<article class="page-post-dialog" role="dialog" aria-modal="true" aria-labelledby="pagePostTitle">' +
                    '<header class="page-post-header">' +
                        '<div class="page-post-bar-left">' +
                            '<span class="page-post-bar-badge">文章</span>' +
                            '<h2 class="page-post-bar-title" id="pagePostTitle"></h2>' +
                        '</div>' +
                        '<div class="page-post-bar-actions">' +
                            '<button class="page-post-close" type="button" aria-label="关闭帖子">×</button>' +
                        '</div>' +
                        '<div class="post-read-progress"><div class="post-read-progress-fill"></div></div>' +
                    '</header>' +
                    '<div class="page-post-body"></div>' +
                '</article>';
            document.body.appendChild(dialog);
            dialog.addEventListener('click', function (event) {
                if (event.target === dialog || event.target.closest('.page-post-close')) close();
            });
        }
        var headerEl = dialog.querySelector('.page-post-header');
        headerEl.classList.remove('is-scrolled');
        var scroller = dialog.querySelector('.page-post-dialog');
        scroller.scrollTop = 0;

        var headerRefs = {
            headerEl: headerEl,
            badgeEl: headerEl.querySelector('.page-post-bar-badge'),
            titleEl: headerEl.querySelector('.page-post-bar-title'),
            actionsEl: headerEl.querySelector('.page-post-bar-actions'),
            closeEl: headerEl.querySelector('.page-post-close'),
            progressFillEl: headerEl.querySelector('.post-read-progress-fill')
        };

        flushReading = render(post, dialog.querySelector('.page-post-body'), scroller, headerRefs);
        dialog.classList.add('is-open');
        window.SiteUX.openDialog(dialog, close, headerRefs.closeEl);
    }

    function initStandalone() {
        var parent = document.getElementById('standalonePostContent');
        if (!parent || parent.dataset.loading === '1') return;
        parent.dataset.loading = '1';
        var id = parent.dataset.postId || new URLSearchParams(location.search).get('id') || (window.__lhDemoMockInstalled ? 'post_welcome_demo' : '');
        if (id && !parent.dataset.postId) parent.dataset.postId = id;
        window.SiteUX.fetchJson('admin/public-content.php?action=post&id=' + encodeURIComponent(id)).then(function (result) {
            if (!parent.isConnected) return;
            var cleanup = render(result.data, parent, null, null);
            var before = function () {
                cleanup();
                document.removeEventListener('globalpagebeforechange', before);
                window.removeEventListener('pagehide', cleanup);
            };
            document.addEventListener('globalpagebeforechange', before);
            window.addEventListener('pagehide', cleanup, { once: true });
        }).catch(function (error) {
            if (!parent.isConnected) return;
            parent.textContent = '';
            var message = document.createElement('p');
            message.className = 'feature-empty';
            message.textContent = error.message;
            var retry = document.createElement('button');
            retry.className = 'feature-button';
            retry.textContent = '重新加载';
            retry.addEventListener('click', initStandalone);
            parent.append(message, retry);
        }).finally(function () { delete parent.dataset.loading; });
    }

    window.PostTools = { open: open, close: close, render: render };
    document.addEventListener('globalpagebeforechange', close);
    document.addEventListener('globalpagechange', initStandalone);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initStandalone); else initStandalone();
})();

(function () {
    'use strict';
    if (window.__favorabilityReady) return;
    window.__favorabilityReady = true;

    function initFavorability() {

    var input = document.getElementById('favorabilityUsername');
    var button = document.getElementById('favorabilityQuery');
    var result = document.getElementById('favorabilityResult');
    var form = document.getElementById('favorabilityForm');
    if (!input || !button || !result || !form || form.dataset.queryReady === '1') return;
    form.dataset.queryReady = '1';

    function escapeHtml(value) {
        return String(value == null ? '' : value).replace(/[&<>"']/g, function (char) {
            return {'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char];
        });
    }

    function messageIcon(type) {
        if (type === 'is-error') {
            return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><path d="M12 8v5M12 16.5h.01"/></svg>';
        }
        if (type === 'is-loading') {
            return '<span class="favorability-message-spinner"></span>';
        }
        return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M20.8 8.7c0 5.3-8.8 10.8-8.8 10.8S3.2 14 3.2 8.7A4.6 4.6 0 0 1 12 6.1a4.6 4.6 0 0 1 8.8 2.6Z"/><path d="M8.5 11.5h7"/></svg>';
    }

    function showMessage(message, type, title) {
        result.className = 'favorability-result ' + (type || '');
        result.innerHTML = '<div class="favorability-message"><div class="favorability-message-icon" aria-hidden="true">' + messageIcon(type) + '</div>' +
            '<span class="favorability-message-kicker">' + (type === 'is-loading' ? 'Searching' : type === 'is-error' ? 'Notice' : 'No Record') + '</span>' +
            '<h2>' + escapeHtml(title || '没有找到记录') + '</h2><p>' + escapeHtml(message) + '</p></div>';
    }

    var DEFAULT_RULES = {
        tiers: [
            { min: 90, label: '特别在意', message: '特别珍视的挚友！' },
            { min: 80, label: '关系很好', message: '关系很好的朋友，相处时留下了许多开心回忆' },
            { min: 70, label: '相处愉快', message: '会认真记住名字的好朋友' },
            { min: 60, label: '颇有好感', message: '熟悉感正在一点点累积' },
            { min: 40, label: '普通朋友', message: '认识的普通朋友' },
            { min: 0,  label: '慢慢了解', message: '还在慢慢了解与熟悉中' }
        ],
        unknown_label: '未知',
        unknown_message: '暂未公开具体好感度数值',
        not_found_title: '没有找到记录',
        not_found_message: '这个名字暂时不在公开名单中，可能尚未录入或同步。'
    };

    function getRules(serverRules) {
        if (!serverRules || typeof serverRules !== 'object') return DEFAULT_RULES;
        var tiers = Array.isArray(serverRules.tiers) && serverRules.tiers.length
            ? serverRules.tiers.slice().sort(function (a, b) { return Number(b.min) - Number(a.min); })
            : DEFAULT_RULES.tiers;
        return {
            tiers: tiers,
            unknown_label: serverRules.unknown_label || DEFAULT_RULES.unknown_label,
            unknown_message: serverRules.unknown_message || DEFAULT_RULES.unknown_message,
            not_found_title: serverRules.not_found_title || DEFAULT_RULES.not_found_title,
            not_found_message: serverRules.not_found_message || DEFAULT_RULES.not_found_message
        };
    }

    function matchTier(score, rules) {
        if (score === -1) {
            return { status: rules.unknown_label, note: rules.unknown_message, tone: 'is-unknown' };
        }
        var tone = score >= 80 ? 'is-high' : score >= 60 ? 'is-medium' : 'is-low';
        for (var i = 0; i < rules.tiers.length; i++) {
            var tier = rules.tiers[i];
            if (score >= Number(tier.min)) {
                return { status: tier.label || '已记录', note: tier.message || '', tone: tone };
            }
        }
        var last = rules.tiers[rules.tiers.length - 1] || {};
        return { status: last.label || '慢慢了解', note: last.message || '', tone: tone };
    }

    function renderRecord(record, rules) {
        var score = Number(record.score);
        var unknown = score === -1;
        var matched = matchTier(score, rules || DEFAULT_RULES);
        var safeScore = unknown ? 0 : Math.max(0, Math.min(100, score));
        result.className = 'favorability-result ' + matched.tone;
        result.innerHTML = '<div class="favorability-result-top"><span><i aria-hidden="true"></i>查询完成</span><time>' + escapeHtml(record.update_date || '未标注日期') + '</time></div>' +
            '<div class="favorability-result-body">' +
                '<div class="favorability-score-ring" style="--favorability-score:' + safeScore + '" role="img" aria-label="好感度' + (unknown ? escapeHtml(matched.status) : safeScore + '分') + '">' +
                    '<div class="favorability-score-inner"><strong>' + (unknown ? '?' : escapeHtml(score)) + '</strong>' + (unknown ? '<span>UNKNOWN</span>' : '<span>/ 100</span>') + '</div>' +
                '</div>' +
                '<div class="favorability-result-copy"><span class="favorability-status">' + escapeHtml(matched.status) + '</span><h2>' + escapeHtml(record.username) + '</h2><p>' + escapeHtml(matched.note) + '</p></div>' +
            '</div>' +
            '<div class="favorability-meter" aria-hidden="true"><span style="width:' + safeScore + '%"></span></div>' +
            '<div class="favorability-result-foot"><span>Relation Index</span><span>' + (unknown ? 'Private' : safeScore + '%') + '</span></div>';
    }

    function query() {
        if (button.disabled) return;
        var username = input.value.trim();
        if (Array.from(username).length > 100) {
            showMessage('用户名不得超过 100 个字符。', 'is-error', '名字过长');
            input.focus();
            return;
        }
        if (!username) {
            showMessage('先写下你的 VRC 名字。', 'is-error', '还差一个名字');
            input.focus();
            return;
        }
        button.disabled = true;
        button.classList.add('is-loading');
        button.setAttribute('aria-busy', 'true');
        showMessage('正在翻找这份朋友名单。', 'is-loading', '正在查询');
        window.SiteUX.fetchJson('admin/favorability.php?action=query&username=' + encodeURIComponent(username), {credentials: 'same-origin'})
            .then(function (data) {
                var rules = getRules(data && data.rules);
                if (!data.found) showMessage(rules.not_found_message, 'is-empty', rules.not_found_title);
                else renderRecord(data.data, rules);
            })
            .catch(function (error) { showMessage(error.message || '网络连接异常，请稍后重试。', 'is-error', '查询没有完成'); })
            .finally(function () {
                button.disabled = false;
                button.classList.remove('is-loading');
                button.removeAttribute('aria-busy');
            });
    }

    form.addEventListener('submit', function (event) {
        event.preventDefault();
        query();
    });
    }
    document.addEventListener('globalpagechange', initFavorability);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initFavorability); else initFavorability();
})();

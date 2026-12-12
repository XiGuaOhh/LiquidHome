<?php
declare(strict_types=1);

/**
 * LiquidHome 统一管理控制台（8 大模块 · Liquid Glass 主题）
 */

require_once __DIR__ . '/../../app/bootstrap.php';
lh_require_login_page();

$csrf = lh_csrf_token();
$content = lh_public_content();
$siteName = (string) ($content['site_name'] ?? 'LiquidHome');
$avatar = (string) ($content['avatar'] ?? 'assets/avatar-default.svg');
$avatarSrc = strpos($avatar, 'http') === 0 ? $avatar : '../' . ltrim($avatar, '/');
$adminUser = (string) ($_SESSION['lh_admin_user'] ?? 'admin');
$pageNonce = lh_admin_page_nonce();
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="csrf-token" content="<?= lh_escape($csrf) ?>">
    <title>管理控制台 - <?= lh_escape($siteName) ?></title>
    <link rel="icon" href="../assets/app-icon.svg" type="image/svg+xml">
    <script nonce="<?= lh_escape($pageNonce) ?>">(function(r){try{var d=localStorage.getItem('gScheme')==='dark';r.setAttribute('data-g-scheme',d?'dark':'light');var th=localStorage.getItem('gSiteTheme');if(th&&th!=='liquid-glass')r.setAttribute('data-g-theme',th);}catch(e){r.setAttribute('data-g-scheme','light');}})(document.documentElement);</script>
    <link rel="stylesheet" href="../style/glass-tokens.css?v=20261208-1">
    <link rel="stylesheet" href="../style/admin-glass.css?v=20261209-1">
    <script src="../js/site-library.js?v=20261212-1" defer></script>
    <script src="assets/admin-app.js?v=20261212-1" defer></script>
</head>
<body>
    <div class="lh-bg" aria-hidden="true"></div>

    <div class="lh-layout">
        <!-- 悬浮玻璃侧边栏 -->
        <aside class="lh-glass lh-sidebar" id="lhSidebar" aria-label="后台导航">
            <div class="lh-sidebar-brand">
                <img id="sbAvatar" src="<?= lh_escape($avatarSrc) ?>" alt="<?= lh_escape($siteName) ?>">
                <div>
                    <strong id="sbSiteName"><?= lh_escape($siteName) ?></strong>
                    <span><?= lh_escape($adminUser) ?> · v<?= lh_escape(LH_APP_VERSION) ?></span>
                </div>
            </div>

            <nav class="lh-nav" id="lhNav">
                <button type="button" class="lh-nav-item is-active" data-section="overview">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="9" rx="2"/><rect x="14" y="3" width="7" height="5" rx="2"/><rect x="14" y="12" width="7" height="9" rx="2"/><rect x="3" y="16" width="7" height="5" rx="2"/></svg>
                    <span>概览与统计</span>
                </button>
                <button type="button" class="lh-nav-item" data-section="site">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.79 1 1.44 1.07H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
                    <span>站点与外观</span>
                </button>
                <button type="button" class="lh-nav-item" data-section="posts">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>
                    <span>帖子管理</span>
                </button>
                <button type="button" class="lh-nav-item" data-section="photos">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>
                    <span>照片墙管理</span>
                </button>
                <button type="button" class="lh-nav-item" data-section="interactions">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
                    <span>互动与好感度</span>
                    <span class="lh-nav-badge" id="badgeInteract" hidden>0</span>
                </button>
                <button type="button" class="lh-nav-item" data-section="media">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
                    <span>音乐与状态联动</span>
                </button>
                <button type="button" class="lh-nav-item" data-section="smtp">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>
                    <span>邮件通知</span>
                </button>
                <button type="button" class="lh-nav-item" data-section="security">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>
                    <span>数据与安全</span>
                </button>
            </nav>

            <div class="lh-sidebar-foot">
                <a class="lh-btn lh-btn-sm" href="../index.html" target="_blank" rel="noopener">预览前台首页 ↗</a>
                <form method="post" action="logout.php" style="margin:0;">
                    <input type="hidden" name="csrf_token" value="<?= lh_escape($csrf) ?>">
                    <button type="submit" class="lh-btn lh-btn-sm lh-btn-danger" style="width:100%;">退出登录</button>
                </form>
            </div>
        </aside>

        <!-- 主工作区 -->
        <div class="lh-main">
            <header class="lh-topbar">
                <div class="lh-topbar-left">
                    <button type="button" class="lh-btn lh-btn-icon lh-mobile-toggle" id="mobileMenuBtn" aria-label="打开菜单">☰</button>
                    <h1 class="lh-topbar-title" id="topbarTitle">概览与统计</h1>
                </div>
                <div class="lh-topbar-actions">
                    <button type="button" class="lh-btn lh-btn-sm" id="schemeBtn">日/夜切换</button>
                </div>
            </header>

            <!-- 1. 概览与统计 -->
            <section class="lh-section" data-pane="overview">
                <div class="lh-grid-4" id="overviewCards">
                    <div class="lh-stat-card"><div class="lh-stat-label">今日 PV / UV</div><div class="lh-stat-value" id="statToday">--</div><div class="lh-stat-sub" id="statTotal">累计 --</div></div>
                    <div class="lh-stat-card"><div class="lh-stat-label">已发布 / 总帖子</div><div class="lh-stat-value" id="statPosts">--</div><div class="lh-stat-sub" id="statAlbums">相册 -- 组</div></div>
                    <div class="lh-stat-card"><div class="lh-stat-label">待审核公开留言</div><div class="lh-stat-value" id="statWall">--</div><div class="lh-stat-sub">前往「互动与好感度」处理</div></div>
                    <div class="lh-stat-card"><div class="lh-stat-label">未读私信 / 访客留言</div><div class="lh-stat-value" id="statUnread">--</div><div class="lh-stat-sub">联系面板实时汇总</div></div>
                </div>
                <div class="lh-card">
                    <h2 class="lh-card-title">近 14 天访问趋势 (PV)</h2>
                    <p class="lh-card-desc">UV 统计采用带应用密钥的当日 HMAC 哈希去重，不落盘明文访客 IP。</p>
                    <div class="lh-chart" id="pvChart"></div>
                </div>
                <div class="lh-card">
                    <h2 class="lh-card-title">运行环境与安全自检</h2>
                    <p class="lh-card-desc">确认隔离存储目录、上传目录权限及 PHP 核心扩展状态。</p>
                    <div class="lh-env-grid" id="envChecks"></div>
                </div>
                <div class="lh-card">
                    <div class="lh-row" style="justify-content:space-between;align-items:center;gap:12px;">
                        <div>
                            <h2 class="lh-card-title" style="margin:0;">🎁 免费申领专属子域名（*.kipfel.fans）</h2>
                            <p class="lh-card-desc" style="margin:6px 0 0;">使用 LiquidHome 原版或二次开发搭建主页，凭 GitHub 账号即可免费注册 1 个 <code>你的名字.kipfel.fans</code> 二级域名并自助管理 A / AAAA / CNAME / TXT 解析（适合 PHP/服务器部署及支持自定义域名的托管平台；Cloudflare Workers 跨账号 CNAME 指向 <code>*.workers.dev</code> 受平台 Error 1014 限制）。</p>
                        </div>
                        <a class="lh-btn lh-btn-primary lh-btn-sm" href="https://kipfel.fans" target="_blank" rel="noopener noreferrer" style="white-space:nowrap;">前往 kipfel.fans 免费申请 ↗</a>
                    </div>
                </div>
            </section>

            <!-- 2. 站点与外观 -->
            <section class="lh-section" data-pane="site" hidden>
                <div class="lh-tabs" data-subtabs="site">
                    <button type="button" class="lh-tab is-active" data-subtab="site-base">基础信息与简介</button>
                    <button type="button" class="lh-tab" data-subtab="site-layout">首页布局与板块</button>
                    <button type="button" class="lh-tab" data-subtab="site-appearance">外观与主题</button>
                    <button type="button" class="lh-tab" data-subtab="site-projects">友链与联系</button>
                    <button type="button" class="lh-tab" data-subtab="site-carousel">首页照片轮播</button>
                </div>

                <div class="lh-card" data-subpane="site-base">
                    <h2 class="lh-card-title">站点基础信息与多元化简介</h2>
                    <p class="lh-card-desc">控制网页标题、Hero 欢迎语、公告条与页脚文案；个人简介支持积木块可视化自由拼装，也兼容传统纯文本。</p>
                    <div class="lh-grid-3">
                        <div class="lh-field"><label>站点名称（导航与标题）</label><input class="lh-input" id="cSiteName" maxlength="60"></div>
                        <div class="lh-field"><label>主标题前缀</label><input class="lh-input" id="cTitlePrefix" maxlength="60"></div>
                        <div class="lh-field"><label>主标题</label><input class="lh-input" id="cTitle" maxlength="100"></div>
                    </div>

                    <div class="lh-bio-builder">
                        <div class="lh-row" style="justify-content:space-between;margin-bottom:8px;">
                            <div>
                                <strong style="font-size:14px;">个人简介积木块</strong>
                                <span id="bioModeHint" style="font-size:12px;color:var(--g-text-2);margin-left:8px;"></span>
                            </div>
                            <div class="lh-row" style="gap:6px;">
                                <button type="button" class="lh-btn lh-btn-sm" id="splitPlainIntroBtn">从下方纯文本一键拆分为积木</button>
                                <button type="button" class="lh-btn lh-btn-sm lh-btn-danger" id="clearBioBlocksBtn">清空积木切回纯文本</button>
                            </div>
                        </div>
                        <div class="lh-bio-toolbar" id="bioAddToolbar">
                            <button type="button" class="lh-btn lh-btn-sm" data-bio-add="text">+ 富文本段落</button>
                            <button type="button" class="lh-btn lh-btn-sm" data-bio-add="tags">+ 彩韵标签组</button>
                            <button type="button" class="lh-btn lh-btn-sm" data-bio-add="kv">+ 属性资料卡</button>
                            <button type="button" class="lh-btn lh-btn-sm" data-bio-add="quote">+ 语录 / 座右铭</button>
                            <button type="button" class="lh-btn lh-btn-sm" data-bio-add="stats">+ 数值 / 进度条</button>
                            <button type="button" class="lh-btn lh-btn-sm" data-bio-add="callout">+ 须知 / 提示卡</button>
                        </div>
                        <div class="lh-list" id="bioBlocksList"></div>
                    </div>

                    <div class="lh-field" style="margin-top:14px;">
                        <label>纯文本个人简介（未添加积木块时前台按此渲染，支持空行分段与 / 分隔标签）</label>
                        <textarea class="lh-textarea" id="cIntro" rows="5"></textarea>
                    </div>

                    <div class="lh-grid-2">
                        <div class="lh-field"><label>页脚备案/版权文案</label><input class="lh-input" id="cIcpText" placeholder="留空默认显示 Powered by LiquidHome · by XiGua_Ohh"></div>
                        <div class="lh-field"><label>页脚链接 URL（留空则纯文本）</label><input class="lh-input" id="cIcpUrl" placeholder="https://..."></div>
                    </div>
                    <hr class="lh-divider">
                    <div class="lh-row" style="margin-bottom:12px;">
                        <label class="lh-switch"><input type="checkbox" id="cAnnounceEnabled"><span>开启顶部公告条</span></label>
                        <span style="font-size:12.5px;color:var(--g-text-2);">需要调整页面/板块开关或排序请前往上方「首页布局与板块」标签页</span>
                    </div>
                    <div class="lh-grid-2">
                        <div class="lh-field"><label>公告内容</label><input class="lh-input" id="cAnnounceText" maxlength="200"></div>
                        <div class="lh-field"><label>公告跳转链接（可选）</label><input class="lh-input" id="cAnnounceLink"></div>
                    </div>
                    <button type="button" class="lh-btn lh-btn-primary" id="saveSiteBaseBtn">保存基础信息与简介</button>
                </div>

                <div class="lh-card" data-subpane="site-layout" hidden>
                    <div class="lh-row" style="justify-content:space-between;margin-bottom:6px;">
                        <h2 class="lh-card-title" style="margin:0;">首页 Bento 板块自由编排</h2>
                        <button type="button" class="lh-btn lh-btn-sm" id="resetHomeLayoutBtn">恢复默认布局</button>
                    </div>
                    <p class="lh-card-desc">自由控制首页各板块的显示开关、前后顺序、所占列宽（3 列网格下 1 栏=三分之一、2 栏=三分之二、3 栏=整行通栏）及标题文案。</p>
                    <div class="lh-list" id="homeLayoutList"></div>

                    <hr class="lh-divider">
                    <h3 class="lh-card-title" style="font-size:16px;">全站栏目与功能模块开关</h3>
                    <p class="lh-card-desc">关闭对应栏目后，前台顶部导航与对应快捷入口会自动隐藏。</p>
                    <div class="lh-vrc-switch-grid" style="margin-bottom:14px;">
                        <label class="lh-switch"><input type="checkbox" id="cPostsEnabled"><span>启用帖子与动态栏目</span></label>
                        <label class="lh-switch"><input type="checkbox" id="mPhotowallEnabled"><span>启用照片墙栏目</span></label>
                        <label class="lh-switch"><input type="checkbox" id="cFavPublic"><span>启用公开好感度查询</span></label>
                        <label class="lh-switch"><input type="checkbox" id="mCommunityEnabled"><span>启用公开留言墙栏目</span></label>
                        <label class="lh-switch"><input type="checkbox" id="mContactEnabled"><span>启用联系我栏目</span></label>
                        <label class="lh-switch"><input type="checkbox" id="cVrcPublic"><span>公开展示 VRChat 状态</span></label>
                        <label class="lh-switch"><input type="checkbox" id="mQuickNoteEnabled"><span>显示右下角快速留言悬浮球</span></label>
                        <label class="lh-switch"><input type="checkbox" id="mIntroAnimationEnabled"><span>启用前台加载开场动画</span></label>
                        <label class="lh-switch"><input type="checkbox" id="mFriendsEnabled"><span>启用友链卡片板块</span></label>
                        <label class="lh-switch"><input type="checkbox" id="mLangSwitcherEnabled"><span>显示前台语言切换按钮</span></label>
                        <label class="lh-switch"><input type="checkbox" id="cLinkConfirm"><span>外链跳转前二次确认</span></label>
                    </div>
                    <div class="lh-field" style="max-width:260px;margin-bottom:14px;">
                        <label>前台默认界面语言</label>
                        <select class="lh-select" id="cDefaultLang">
                            <option value="zh-CN">简体中文</option>
                            <option value="en">English</option>
                            <option value="ja">日本語</option>
                        </select>
                    </div>
                    <button type="button" class="lh-btn lh-btn-primary" id="saveSiteLayoutBtn">保存布局与栏目开关</button>
                </div>

                <div class="lh-card" data-subpane="site-appearance" hidden>
                    <h2 class="lh-card-title">头像、主题风格与前台背景</h2>
                    <p class="lh-card-desc">内置 6 套主流审美主题（均适配浅色/深色双模式），点击即可实时预览并保存；更换头像或背景图会自动清理服务器旧图。</p>
                    <div class="lh-row" style="margin-bottom:18px;">
                        <img id="avatarPreview" src="<?= lh_escape($avatarSrc) ?>" alt="头像预览" style="width:68px;height:68px;border-radius:50%;object-fit:cover;border:2px solid var(--g-rim);">
                        <input type="file" id="avatarFile" accept="image/jpeg,image/png,image/gif,image/webp" hidden>
                        <button type="button" class="lh-btn" id="uploadAvatarBtn">上传新头像</button>
                        <button type="button" class="lh-btn lh-btn-danger" id="resetAvatarBtn">恢复默认头像</button>
                    </div>

                    <div class="lh-field">
                        <label>选择整体界面主题（浅色 / 深色均已同步适配）</label>
                        <div class="lh-theme-grid" id="themePresetGrid"></div>
                    </div>
                    <div class="lh-row" style="margin-bottom:14px;">
                        <label class="lh-switch"><input type="checkbox" id="cAllowVisitorTheme"><span>允许访客在前台顶部自行切换尝试这 6 套主题</span></label>
                    </div>

                    <div class="lh-grid-3">
                        <div class="lh-field"><label>主题强调色（切换主题时会自动匹配推荐色，也可微调）</label><input class="lh-input" id="cAccentColor" type="color" value="#d92b55" style="height:44px;padding:4px;"></div>
                        <div class="lh-field"><label>背景模式</label><select class="lh-select" id="bgMode"><option value="default">跟随当前主题动态流动背景</option><option value="image">自定义背景图片</option></select></div>
                        <div class="lh-field"><label>自定义背景 URL（或下方上传）</label><input class="lh-input" id="bgImageUrl" placeholder="https://..."></div>
                    </div>
                    <div class="lh-grid-2">
                        <div class="lh-field"><label>背景模糊度：<span id="bgBlurVal">8</span>px</label><input type="range" id="bgBlur" min="0" max="30" value="8"></div>
                        <div class="lh-field"><label>背景遮罩不透明度：<span id="bgOpacityVal">72</span>%</label><input type="range" id="bgOpacity" min="0" max="100" value="72"></div>
                    </div>
                    <div class="lh-row">
                        <input type="file" id="bgFile" accept="image/jpeg,image/png,image/gif,image/webp" hidden>
                        <button type="button" class="lh-btn" id="pickBgFileBtn">选择本地背景图</button>
                        <span id="bgFileName" style="font-size:13px;color:var(--g-text-2);"></span>
                        <button type="button" class="lh-btn lh-btn-primary" id="saveBgBtn">保存主题与背景设置</button>
                        <button type="button" class="lh-btn lh-btn-danger" id="resetBgBtn">恢复默认流动背景</button>
                    </div>
                </div>

                <div class="lh-card" data-subpane="site-projects" hidden>
                    <h2 class="lh-card-title">友链卡片与联系方式</h2>
                    <p class="lh-card-desc">管理首页展示的项目/社交链接卡片与联系页公开信息，支持单项展示开关与平台图标直选。</p>
                    <div class="lh-grid-2">
                        <div class="lh-field">
                            <div class="lh-field-head-row"><label>QQ</label><label class="lh-switch"><input type="checkbox" id="ctShowQq" checked><span>公开显示</span></label></div>
                            <input class="lh-input" id="ctQq">
                        </div>
                        <div class="lh-field">
                            <div class="lh-field-head-row"><label>微信</label><label class="lh-switch"><input type="checkbox" id="ctShowWechat" checked><span>公开显示</span></label></div>
                            <input class="lh-input" id="ctWechat">
                        </div>
                        <div class="lh-field">
                            <div class="lh-field-head-row"><label>邮箱</label><label class="lh-switch"><input type="checkbox" id="ctShowEmail" checked><span>公开显示</span></label></div>
                            <input class="lh-input" id="ctEmail">
                        </div>
                        <div class="lh-field">
                            <div class="lh-field-head-row"><label>GitHub / 主页链接</label><label class="lh-switch"><input type="checkbox" id="ctShowGithub" checked><span>公开显示</span></label></div>
                            <input class="lh-input" id="ctGithub">
                        </div>
                    </div>
                    <hr class="lh-divider">
                    <div class="lh-row" style="justify-content:space-between;margin-bottom:12px;">
                        <div class="lh-row" style="gap:14px;">
                            <strong>友链列表</strong>
                            <label class="lh-switch"><input type="checkbox" id="projSectionEnabled" checked><span>前台展示友链板块</span></label>
                        </div>
                        <button type="button" class="lh-btn lh-btn-sm" id="addProjectBtn">+ 添加友链</button>
                    </div>
                    <div class="lh-list" id="projectsList"></div>
                    <div style="margin-top:16px;"><button type="button" class="lh-btn lh-btn-primary" id="saveProjectsBtn">保存友链与联系方式</button></div>
                </div>

                <div class="lh-card" data-subpane="site-carousel" hidden>
                    <h2 class="lh-card-title">首页照片轮播设置</h2>
                    <p class="lh-card-desc">选择从照片墙的哪些相册或全部照片中轮播展示在首页卡片。</p>
                    <div class="lh-row" style="margin-bottom:14px;">
                        <label class="lh-switch"><input type="checkbox" id="carEnabled"><span>启用首页轮播</span></label>
                    </div>
                    <div class="lh-grid-3">
                        <div class="lh-field"><label>图片来源范围</label><select class="lh-select" id="carSource"><option value="all">全部相册照片</option><option value="albums">指定相册</option></select></div>
                        <div class="lh-field"><label>切换间隔（3–30 秒）</label><input class="lh-input" id="carInterval" type="number" min="3" max="30" value="6"></div>
                        <div class="lh-field"><label>展示顺序</label><select class="lh-select" id="carOrder"><option value="wall">按照片墙顺序</option><option value="random">随机顺序</option></select></div>
                    </div>
                    <div class="lh-field" id="carAlbumPickWrap" hidden>
                        <label>勾选参与轮播的相册</label>
                        <div class="lh-row" id="carAlbumChecks"></div>
                    </div>
                    <button type="button" class="lh-btn lh-btn-primary" id="saveCarouselBtn">保存轮播配置</button>
                </div>
            </section>

            <!-- 3. 帖子管理 -->
            <section class="lh-section" data-pane="posts" hidden>
                <div class="lh-card">
                    <div class="lh-row" style="justify-content:space-between;margin-bottom:14px;">
                        <div>
                            <h2 class="lh-card-title">帖子与动态管理</h2>
                            <p class="lh-card-desc" style="margin-bottom:0;">所有正文在服务端均经过白名单 HTML XSS 净化。</p>
                        </div>
                        <div class="lh-row">
                            <input class="lh-input" id="postSearchInput" placeholder="搜索标题或标签..." style="width:200px;">
                            <button type="button" class="lh-btn lh-btn-primary" id="newPostBtn">+ 撰写新帖子</button>
                        </div>
                    </div>
                    <div class="lh-row" style="margin-bottom:12px;">
                        <button type="button" class="lh-btn lh-btn-sm" id="batchPublishBtn">批量发布</button>
                        <button type="button" class="lh-btn lh-btn-sm" id="batchDraftBtn">批量设为草稿</button>
                        <button type="button" class="lh-btn lh-btn-sm lh-btn-danger" id="batchDeletePostBtn">批量删除</button>
                    </div>
                    <div class="lh-list" id="postsList"></div>
                </div>
            </section>

            <!-- 4. 照片墙管理 -->
            <section class="lh-section" data-pane="photos" hidden>
                <div class="lh-card">
                    <div class="lh-row" style="justify-content:space-between;margin-bottom:16px;">
                        <div>
                            <div class="lh-row" style="gap:10px;">
                                <h2 class="lh-card-title" style="margin:0;">照片墙相册与时间线</h2>
                                <span class="lh-badge lh-badge-warn" id="albumsDirtyBadge" hidden>有未保存更改</span>
                            </div>
                            <p class="lh-card-desc" style="margin:4px 0 0;">支持拖拽多图上传、相册/节点排序、照片跨节点移动；保存后同步更新。</p>
                        </div>
                        <div class="lh-row">
                            <button type="button" class="lh-btn lh-btn-sm" id="toggleAlbumsBtn" disabled>全部折叠</button>
                            <button type="button" class="lh-btn" id="newAlbumBtn" disabled>+ 新建相册</button>
                            <button type="button" class="lh-btn lh-btn-primary" id="saveAlbumsBtn" disabled>保存全部相册更改</button>
                        </div>
                    </div>
                    <div class="lh-list" id="albumsWrap"></div>
                </div>
            </section>

            <!-- 5. 互动与好感度 -->
            <section class="lh-section" data-pane="interactions" hidden>
                <div class="lh-tabs" data-subtabs="interactions">
                    <button type="button" class="lh-tab is-active" data-subtab="int-wall">公开留言墙审核</button>
                    <button type="button" class="lh-tab" data-subtab="int-messages">联系消息与回复</button>
                    <button type="button" class="lh-tab" data-subtab="int-guest">右下角访客留言</button>
                    <button type="button" class="lh-tab" data-subtab="int-fav">好感度名单管理</button>
                </div>

                <div class="lh-card" data-subpane="int-wall">
                    <div class="lh-row" style="justify-content:space-between;margin-bottom:14px;">
                        <h2 class="lh-card-title" style="margin:0;">留言墙审核</h2>
                        <select class="lh-select" id="wallFilter" style="width:160px;">
                            <option value="pending">待审核</option>
                            <option value="approved">已公开</option>
                            <option value="private">私密留言</option>
                            <option value="rejected">已隐藏</option>
                            <option value="all">全部</option>
                        </select>
                    </div>
                    <div class="lh-list" id="wallList"></div>
                </div>

                <div class="lh-card" data-subpane="int-messages" hidden>
                    <h2 class="lh-card-title">联系页私信消息</h2>
                    <p class="lh-card-desc">支持回复并勾选通过 SMTP 发送邮件通知，或将回复摘要公开展示。</p>
                    <div class="lh-list" id="messagesList"></div>
                </div>

                <div class="lh-card" data-subpane="int-guest" hidden>
                    <h2 class="lh-card-title">右下角快速留言</h2>
                    <p class="lh-card-desc">所有已读/删除操作均通过 POST + CSRF 令牌校验执行。</p>
                    <div class="lh-list" id="guestList"></div>
                </div>

                <div data-subpane="int-fav" hidden style="display:grid;gap:18px;">
                    <div class="lh-card">
                        <div id="favVrcPendingHint" class="lh-alert" hidden style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
                            <span id="favVrcPendingText">检测到待整理的 VRChat 新好友</span>
                            <button type="button" class="lh-btn lh-btn-sm lh-btn-primary" id="favGoVrcPendingBtn">去一键打分导入 →</button>
                        </div>
                        <div class="lh-row" style="justify-content:space-between;margin-bottom:12px;">
                            <h2 class="lh-card-title" style="margin:0;">好感度查询记录</h2>
                            <div class="lh-row">
                                <input class="lh-input" id="favSearchInput" placeholder="搜索用户名..." style="width:180px;">
                                <select class="lh-select" id="favRangeFilter" style="width:150px;">
                                    <option value="all">全部分数段</option>
                                    <option value="unknown">未知 (-1)</option>
                                    <option value="high">80 – 100 分</option>
                                    <option value="mid">60 – 79 分</option>
                                    <option value="low">0 – 59 分</option>
                                </select>
                                <button type="button" class="lh-btn lh-btn-primary lh-btn-sm" id="addFavBtn">+ 新增记录</button>
                            </div>
                        </div>
                        <div class="lh-fav-toolbar">
                            <label class="lh-row" style="gap:8px;cursor:pointer;font-size:13.5px;font-weight:600;">
                                <input type="checkbox" id="favSelectAll">
                                <span>全选当前列表</span>
                            </label>
                            <span class="lh-badge" id="favSelectedCount">已选 0 项</span>
                            <button type="button" class="lh-btn lh-btn-sm" id="favBatchScoreBtn">批量改分</button>
                            <button type="button" class="lh-btn lh-btn-sm lh-btn-danger" id="favBatchDelBtn">批量删除</button>
                        </div>
                        <div class="lh-list" id="favList"></div>
                    </div>

                    <div class="lh-card">
                        <div class="lh-row" style="justify-content:space-between;margin-bottom:12px;">
                            <div>
                                <h2 class="lh-card-title" style="margin:0;">不同分数段自定义寄语</h2>
                                <p class="lh-card-desc" style="margin:4px 0 0;">查询好感度时，前台按分数从高到低匹配第一条符合 <code>分数 &ge; 阈值</code> 的状态与寄语。</p>
                            </div>
                            <div class="lh-row">
                                <button type="button" class="lh-btn lh-btn-sm" id="addFavTierBtn">+ 添加分数段</button>
                                <button type="button" class="lh-btn lh-btn-sm" id="resetFavRulesBtn">恢复默认</button>
                                <button type="button" class="lh-btn lh-btn-primary lh-btn-sm" id="saveFavRulesBtn">保存寄语规则</button>
                            </div>
                        </div>
                        <div class="lh-list" id="favRulesTiers" style="margin-bottom:16px;"></div>
                        <hr class="lh-divider">
                        <div class="lh-grid-2">
                            <div class="lh-field"><label>未知分数 (-1) 状态标签</label><input class="lh-input" id="favRuleUnkLabel" maxlength="30" placeholder="例如：未知"></div>
                            <div class="lh-field"><label>未知分数 (-1) 展示寄语</label><input class="lh-input" id="favRuleUnkMsg" maxlength="200" placeholder="例如：暂未公开具体好感度数值"></div>
                            <div class="lh-field"><label>未查到记录标题</label><input class="lh-input" id="favRuleNfTitle" maxlength="40" placeholder="例如：没有找到记录"></div>
                            <div class="lh-field"><label>未查到记录提示语</label><input class="lh-input" id="favRuleNfMsg" maxlength="200" placeholder="例如：这个名字暂时不在公开名单中"></div>
                        </div>
                    </div>
                </div>
            </section>

            <!-- 6. 音乐与状态联动 -->
            <section class="lh-section" data-pane="media" hidden>
                <div class="lh-tabs" data-subtabs="media">
                    <button type="button" class="lh-tab is-active" data-subtab="med-local">本地歌单与歌词</button>
                    <button type="button" class="lh-tab" data-subtab="med-netease">网易云音乐联动</button>
                    <button type="button" class="lh-tab" data-subtab="med-vrc">VRChat 状态 Bridge</button>
                </div>

                <div class="lh-card" data-subpane="med-local">
                    <h2 class="lh-card-title">本地播放器歌单</h2>
                    <div class="lh-row" style="margin-bottom:14px;flex-wrap:wrap;gap:12px;">
                        <label class="lh-switch"><input type="checkbox" id="mpEnabled"><span>启用音乐播放器</span></label>
                        <label class="lh-switch"><input type="checkbox" id="mpAutoplay"><span>打开网站自动播放</span></label>
                        <label class="lh-row" style="gap:8px;font-size:13px;"><span>默认音量：<strong id="mpDefaultVolumeVal">30</strong>%</span><input type="range" id="mpDefaultVolume" min="0" max="100" value="30" style="width:110px;"></label>
                        <select class="lh-select" id="mpMode" style="width:140px;"><option value="list">列表循环</option><option value="random">随机播放</option><option value="single">单曲循环</option></select>
                        <button type="button" class="lh-btn lh-btn-sm" id="addTrackBtn">+ 添加歌曲</button>
                        <button type="button" class="lh-btn lh-btn-primary lh-btn-sm" id="savePlaylistBtn">保存歌单与播放设置</button>
                    </div>
                    <div class="lh-list" id="playlistWrap" style="margin-bottom:18px;"></div>
                    <hr class="lh-divider">
                    <h3 class="lh-card-title">LRC 歌词编辑</h3>
                    <div class="lh-field"><label>选择歌曲</label><select class="lh-select" id="lyricsSongSelect"></select></div>
                    <div class="lh-field"><label>歌词内容（支持导入 .lrc）</label><textarea class="lh-textarea" id="lyricsText" rows="7" placeholder="[00:12.50] 第一句歌词"></textarea></div>
                    <div class="lh-row">
                        <input type="file" id="lrcFile" accept=".lrc,text/plain" hidden>
                        <button type="button" class="lh-btn" id="importLrcBtn">导入 .lrc 文件</button>
                        <button type="button" class="lh-btn lh-btn-primary" id="saveLyricsBtn">保存歌词</button>
                    </div>
                </div>

                <div class="lh-card" data-subpane="med-netease" hidden>
                    <h2 class="lh-card-title">网易云音乐接口集成（可选）</h2>
                    <p class="lh-card-desc">连接自建 NeteaseCloudMusicApi 服务并扫码绑定，账号凭据安全保存在 Web 根外。</p>
                    <div class="lh-row" style="margin-bottom:10px;">
                        <input class="lh-input" id="ncEndpoint" placeholder="例如：http://netease-api:3000" style="flex:1;">
                        <button type="button" class="lh-btn lh-btn-primary" id="ncSaveEndpointBtn">连接测试</button>
                    </div>
                    <p class="lh-card-desc" style="margin:0 0 14px;font-size:12.5px;">提示：若 API 部署在同一台服务器容器内，可填 <code>http://127.0.0.1:3000</code> 或容器名 <code>http://netease-api:3000</code>（需在站点 <code>.env</code> 设置 <code>ALLOW_PRIVATE_NETEASE_ENDPOINT=true</code>）；若使用域名反代，填写完整 <code>https://域名</code>。</p>
                    <div id="ncStatusBox" class="lh-alert">正在读取状态...</div>
                    <div class="lh-row" style="margin-bottom:14px;">
                        <button type="button" class="lh-btn" id="ncQrBtn">生成扫码二维码</button>
                        <button type="button" class="lh-btn" id="ncRefreshBtn">刷新歌单</button>
                        <button type="button" class="lh-btn lh-btn-danger" id="ncDisconnectBtn">解除绑定</button>
                    </div>
                    <div id="ncQrWrap" hidden style="margin-bottom:14px;"><img id="ncQrImg" alt="网易云登录二维码" style="width:180px;border-radius:14px;border:1px solid var(--g-rim);"><p id="ncQrState" style="font-size:13px;color:var(--g-text-2);"></p></div>
                    <div class="lh-row" style="margin-bottom:10px;"><label class="lh-switch"><input type="checkbox" id="ncEnabled"><span>公开启用网易云歌单替换本地歌单</span></label></div>
                    <div class="lh-row" style="margin-bottom:10px;"><label class="lh-switch"><input type="checkbox" id="ncUseCookieForTracks"><span>取曲目直链时携带已绑定账号 Cookie（解锁 VIP/需登录曲目；默认关闭，高频公网访问可能触发账号风控）</span></label></div>
                    <div class="lh-list" id="ncCatalogList" style="margin-bottom:14px;"></div>
                    <button type="button" class="lh-btn lh-btn-primary" id="ncPublishBtn">保存歌单展示设置</button>
                </div>

                <div data-subpane="med-vrc" hidden style="display:grid;gap:18px;">
                    <div class="lh-card">
                        <h2 class="lh-card-title">VRChat 监控状态与共享密钥</h2>
                        <p class="lh-card-desc">支持 <strong>1Panel / Docker 云端监控容器</strong>（源码见仓库 <code>vrc-cloud-bridge/</code>，无需在本地电脑挂载软件），也兼容传统本地桥接器。推送地址：<code>admin/vrc-ingest.php</code>。</p>
                        <div id="vrcAlertBanner" class="lh-alert lh-alert-err" hidden style="display:flex;align-items:center;justify-content:space-between;gap:12px;">
                            <span id="vrcAlertText"></span>
                            <button type="button" class="lh-btn lh-btn-sm" id="vrcClearAlertBtn">已知晓</button>
                        </div>
                        <div id="vrcCurrentStatus" class="lh-alert">正在读取 VRChat 状态...</div>
                        <div class="lh-field" style="margin-bottom:0;">
                            <label>VRChat Bridge 共享密钥（留空表示保留或改由环境变量 <code>VRC_INGEST_SECRET</code> 提供，不少于 32 位）</label>
                            <div class="lh-row">
                                <input class="lh-input" id="vrcSecretInput" type="text" placeholder="点击右侧生成随机 64 位密钥" style="flex:1;">
                                <button type="button" class="lh-btn" id="genVrcSecretBtn">随机生成</button>
                                <button type="button" class="lh-btn lh-btn-primary" id="saveVrcSecretBtn">保存密钥</button>
                            </div>
                        </div>
                    </div>

                    <div class="lh-card">
                        <div class="lh-row" style="justify-content:space-between;margin-bottom:12px;">
                            <div>
                                <h2 class="lh-card-title" style="margin:0;">展示内容与隐私/效率开关</h2>
                                <p class="lh-card-desc" style="margin:4px 0 0;">不希望公开的信息可直接关闭；私密房脱敏会在服务端直接裁剪，绝不回传前端。</p>
                            </div>
                            <button type="button" class="lh-btn lh-btn-primary lh-btn-sm" id="saveVrcSettingsBtn">保存开关设置</button>
                        </div>
                        <div class="lh-vrc-switch-grid">
                            <label class="lh-switch"><input type="checkbox" id="vrcSetPublic"><span>公开展示 VRChat 状态模块</span></label>
                            <label class="lh-switch"><input type="checkbox" id="vrcSetStealth"><span>临时隐身（对外强制显示离线）</span></label>
                            <label class="lh-switch"><input type="checkbox" id="vrcSetWorld"><span>展示当前所在世界</span></label>
                            <label class="lh-switch"><input type="checkbox" id="vrcSetHidePrivate"><span>私密 / 邀请房自动脱敏</span></label>
                            <label class="lh-switch"><input type="checkbox" id="vrcSetDesc"><span>展示自定义状态文案</span></label>
                            <label class="lh-switch"><input type="checkbox" id="vrcSetDuration"><span>展示今日 / 本次在线时长</span></label>
                            <label class="lh-switch"><input type="checkbox" id="vrcSetHeatmap"><span>展示 30 天在线热力图与常去世界</span></label>
                            <label class="lh-switch"><input type="checkbox" id="vrcSetProfileCard"><span>允许点击卡片展开完整名片</span></label>
                            <label class="lh-switch"><input type="checkbox" id="vrcSetJoinGlow"><span>Join Me 蓝灯头像呼吸光环联动</span></label>
                            <label class="lh-switch"><input type="checkbox" id="vrcSetFriendSync"><span>云端发现新好友自动加入待整理队列</span></label>
                            <label class="lh-switch"><input type="checkbox" id="vrcSetAlertEmail"><span>Cookie 失效或异常时 SMTP 邮件提醒</span></label>
                        </div>
                        <hr class="lh-divider">
                        <div class="lh-grid-2">
                            <div class="lh-field" style="margin:0;">
                                <label>私密房脱敏替换文案</label>
                                <input class="lh-input" id="vrcSetPrivateLabel" maxlength="40" placeholder="例如：私密空间">
                            </div>
                            <div class="lh-field" style="margin:0;">
                                <label>异常提醒接收邮箱（留空则发到 SMTP 默认发件邮箱）</label>
                                <input class="lh-input" id="vrcSetAlertEmailTo" type="email" maxlength="120" placeholder="you@example.com">
                            </div>
                        </div>
                    </div>

                    <div class="lh-card" id="vrcPendingCard">
                        <div class="lh-row" style="justify-content:space-between;margin-bottom:12px;">
                            <div class="lh-row" style="gap:10px;">
                                <h2 class="lh-card-title" style="margin:0;">VRChat 新好友待整理队列</h2>
                                <span class="lh-badge lh-badge-accent" id="vrcPendingCount">0 人待整理</span>
                            </div>
                            <button type="button" class="lh-btn lh-btn-sm" id="vrcResetIgnoredBtn">重置已忽略名单</button>
                        </div>
                        <p class="lh-card-desc">开启「自动加入待整理队列」后，监控同步到不在好感度表内的新好友会出现在这里；你可以勾选后一键设初始分导入或永久忽略。</p>
                        <div class="lh-fav-toolbar">
                            <label class="lh-row" style="gap:8px;cursor:pointer;font-size:13.5px;font-weight:600;">
                                <input type="checkbox" id="vrcPendingSelectAll">
                                <span>全选</span>
                            </label>
                            <label class="lh-row" style="gap:6px;font-size:13px;">
                                <span>默认好感度：</span>
                                <input class="lh-input" id="vrcPendingScore" type="number" min="-1" max="100" value="-1" style="width:86px;padding:5px 8px;">
                            </label>
                            <button type="button" class="lh-btn lh-btn-primary lh-btn-sm" id="vrcPendingImportBtn">批量导入好感度名单</button>
                            <button type="button" class="lh-btn lh-btn-sm lh-btn-danger" id="vrcPendingIgnoreBtn">批量忽略</button>
                        </div>
                        <div class="lh-list" id="vrcPendingList"></div>
                    </div>
                </div>
            </section>

            <!-- 7. 邮件通知 -->
            <section class="lh-section" data-pane="smtp" hidden>
                <div class="lh-card">
                    <h2 class="lh-card-title" id="smtpCardTitle">SMTP 发信配置</h2>
                    <p class="lh-card-desc" id="smtpCardDesc">密码不会在接口明文回传；也支持在部署环境的 <code>.env</code> 中通过 <code>SMTP_*</code> 变量注入。</p>
                    <div class="lh-alert" id="cfMailAlert" hidden>当前运行在 Cloudflare 无服务器模式，已自动切换为 <strong>Resend HTTP 邮件 API</strong>（免费 3,000 封/月）。只需填写 Resend API Key 与已验证域名发件邮箱即可发送访客回复与 VRChat 告警邮件。</div>
                    <div class="lh-row" style="margin-bottom:14px;"><label class="lh-switch"><input type="checkbox" id="smtpEnabled"><span>启用邮件回复通知</span></label></div>
                    <div class="lh-grid-3" data-smtp-only>
                        <div class="lh-field"><label>SMTP 主机</label><input class="lh-input" id="smtpHost" placeholder="smtp.example.com"></div>
                        <div class="lh-field"><label>端口</label><input class="lh-input" id="smtpPort" type="number" value="465"></div>
                        <div class="lh-field"><label>加密方式</label><select class="lh-select" id="smtpEnc"><option value="ssl">SSL (465)</option><option value="tls">STARTTLS (587)</option><option value="none">不加密</option></select></div>
                    </div>
                    <div class="lh-grid-2">
                        <div class="lh-field" data-smtp-only><label>SMTP 账号</label><input class="lh-input" id="smtpUser"></div>
                        <div class="lh-field"><label id="smtpPassLabel">授权码 / 密码（留空不修改）</label><input class="lh-input" id="smtpPass" type="password" autocomplete="new-password" placeholder="••••••••"></div>
                        <div class="lh-field"><label>发件人名称</label><input class="lh-input" id="smtpFromName"></div>
                        <div class="lh-field"><label>发件人邮箱</label><input class="lh-input" id="smtpFromEmail"></div>
                    </div>
                    <div class="lh-row">
                        <button type="button" class="lh-btn lh-btn-primary" id="saveSmtpBtn">保存配置</button>
                        <input class="lh-input" id="smtpTestTo" placeholder="测试收件箱（留空只测握手登录）" style="width:240px;">
                        <button type="button" class="lh-btn" id="testSmtpBtn">发送测试</button>
                    </div>
                </div>
            </section>

            <!-- 8. 数据与安全 -->
            <section class="lh-section" data-pane="security" hidden>
                <div class="lh-tabs" data-subtabs="security">
                    <button type="button" class="lh-tab is-active" data-subtab="sec-history">内容版本快照</button>
                    <button type="button" class="lh-tab" data-subtab="sec-backup">内容数据备份与恢复</button>
                    <button type="button" class="lh-tab" data-subtab="sec-logs">操作审计日志</button>
                    <button type="button" class="lh-tab" data-subtab="sec-pass">修改管理员密码</button>
                    <button type="button" class="lh-tab" data-subtab="sec-update">在线更新</button>
                </div>

                <div class="lh-card" data-subpane="sec-history">
                    <div class="lh-row" style="justify-content:space-between;margin-bottom:14px;">
                        <div><h2 class="lh-card-title" style="margin:0;">内容版本快照</h2><p class="lh-card-desc" style="margin:4px 0 0;">每次修改帖子、相册、站点配置前自动存档，支持校验与一键回滚。</p></div>
                        <button type="button" class="lh-btn lh-btn-primary lh-btn-sm" id="checkpointBtn">立即记录版本</button>
                    </div>
                    <div class="lh-list" id="historyList"></div>
                </div>

                <div class="lh-card" data-subpane="sec-backup" hidden>
                    <div class="lh-row" style="justify-content:space-between;margin-bottom:14px;">
                        <div><h2 class="lh-card-title" style="margin:0;">内容 JSON 备份与恢复（不含媒体文件）</h2><p class="lh-card-desc" style="margin:4px 0 0;">含 SHA-256 校验和验证，恢复前会自动为当前数据建立快照。PHP 若恢复大于 HTTP 上传上限的超大备份，请直接将文件放入 <code>storage/backups/</code> 目录后刷新并在下方列表点击「恢复」。</p></div>
                        <div class="lh-row">
                            <input type="file" id="restoreFileInput" accept=".json,application/json" hidden>
                            <button type="button" class="lh-btn" id="uploadRestoreBtn">上传备份 JSON 恢复</button>
                            <button type="button" class="lh-btn lh-btn-primary" id="createBackupBtn">生成新备份</button>
                        </div>
                    </div>
                    <div class="lh-list" id="backupsList"></div>
                </div>

                <div class="lh-card" data-subpane="sec-logs" hidden>
                    <div class="lh-row" style="justify-content:space-between;margin-bottom:14px;">
                        <h2 class="lh-card-title" style="margin:0;">操作审计日志（最近 500 条）</h2>
                        <button type="button" class="lh-btn lh-btn-sm lh-btn-danger" id="clearLogsBtn">清空日志</button>
                    </div>
                    <div class="lh-list" id="logsList"></div>
                </div>

                <div class="lh-card" data-subpane="sec-pass" hidden>
                    <h2 class="lh-card-title">修改管理员密码</h2>
                    <div class="lh-grid-3">
                        <div class="lh-field"><label>当前密码</label><input class="lh-input" id="oldPassInput" type="password"></div>
                        <div class="lh-field"><label>新密码（至少 8 位）</label><input class="lh-input" id="newPassInput" type="password"></div>
                        <div class="lh-field"><label>确认新密码</label><input class="lh-input" id="confirmPassInput" type="password"></div>
                    </div>
                    <button type="button" class="lh-btn lh-btn-primary" id="changePassBtn">确认修改密码</button>
                </div>

                <div class="lh-card" data-subpane="sec-update" hidden>
                    <div class="lh-row" style="justify-content:space-between;margin-bottom:14px;flex-wrap:wrap;gap:10px;">
                        <div>
                            <h2 class="lh-card-title" style="margin:0;">在线更新中心</h2>
                            <div class="lh-muted" id="updaterEnvSummary" style="margin-top:4px;">正在读取当前版本与运行模式...</div>
                        </div>
                        <div class="lh-row" style="gap:8px;">
                            <button type="button" class="lh-btn lh-btn-sm" id="refreshUpdaterBtn">刷新状态</button>
                            <button type="button" class="lh-btn lh-btn-primary lh-btn-sm" id="checkUpdateBtn">检查最新版本</button>
                        </div>
                    </div>

                    <div class="lh-item" id="updaterCheckBox" style="margin-bottom:16px;">
                        <div class="lh-item-body" style="width:100%;">
                            <div id="updaterAdvisoryBanner" hidden style="padding:10px 14px;border-radius:12px;margin-bottom:12px;font-size:13px;line-height:1.6;"></div>
                            <div class="lh-item-title" id="updaterCheckTitle">点击右上角「检查最新版本」可获取上游 GitHub Release 变更报告与安全提示</div>
                            <div class="lh-item-meta" id="updaterCheckMeta"></div>
                            <div id="updaterCheckNotes" style="margin-top:8px;white-space:pre-wrap;font-size:13px;line-height:1.6;"></div>
                            <div id="updaterPendingList" style="margin-top:12px;display:grid;gap:10px;"></div>
                        </div>
                    </div>

                    <div class="lh-item" style="margin-bottom:16px;background:rgba(59,130,246,.08);border:1px solid rgba(59,130,246,.22);">
                        <div class="lh-item-body">
                            <div class="lh-item-title">更新前内容备份建议（不含媒体文件）</div>
                            <div class="lh-muted" style="margin-top:4px;line-height:1.6;">虽然更新仅刷新代码和静态资源（D1 / R2 与上传媒体完整保留），仍建议在跨版本升级前保存一份<strong>内容 JSON 备份</strong>（含文章、相册元数据、配置、留言与好感度；上传的图片/音频等媒体文件独立存放于 R2 / uploads 目录，不含在 JSON 内）。</div>
                            <div id="updaterQuickBackupHint" class="lh-muted" style="margin-top:6px;line-height:1.6;"></div>
                        </div>
                        <div class="lh-item-actions">
                            <button type="button" class="lh-btn lh-btn-sm" id="updaterQuickBackupBtn">一键生成内容 JSON 备份</button>
                        </div>
                    </div>

                    <div class="lh-field" style="max-width:340px;margin-bottom:16px;">
                        <label>身份验证：当前管理员密码（执行更新/回滚操作必填）</label>
                        <input class="lh-input" id="updaterPassInput" type="password" placeholder="输入当前管理员密码确认身份">
                    </div>

                    <!-- Cloudflare 无服务器更新区块 -->
                    <div id="updaterCfBox" hidden>
                        <div class="lh-item" style="margin-bottom:14px;">
                            <div class="lh-item-body">
                                <div class="lh-item-title">Cloudflare 无服务器云端更新</div>
                                <div id="updaterCfConfigHint" class="lh-muted" style="margin-top:6px;line-height:1.6;"></div>
                                <div class="lh-row" style="gap:10px;margin-top:12px;flex-wrap:wrap;">
                                    <button type="button" class="lh-btn lh-btn-primary" id="triggerCfUpdateBtn">一键同步上游并触发重部署</button>
                                    <button type="button" class="lh-btn" id="refreshDeployStatusBtn">刷新部署工作流进度</button>
                                </div>
                            </div>
                        </div>
                        <h3 class="lh-card-title" style="font-size:15px;margin:14px 0 8px;">GitHub Actions 最近部署记录</h3>
                        <div class="lh-list" id="cfDeployRunsList"></div>
                    </div>

                    <!-- 传统 PHP 服务器更新区块 -->
                    <div id="updaterPhpBox" hidden>
                        <div class="lh-item" style="margin-bottom:14px;">
                            <div class="lh-item-body">
                                <div class="lh-item-title">PHP 服务器本地代码更新与回滚</div>
                                <div id="updaterPhpConfigHint" class="lh-muted" style="margin-top:6px;line-height:1.6;"></div>
                                <div class="lh-row" style="gap:10px;margin-top:12px;flex-wrap:wrap;">
                                    <button type="button" class="lh-btn lh-btn-primary" id="applyPhpReleaseBtn">一键拉取并更新至最新 Release</button>
                                    <button type="button" class="lh-btn" id="uploadPhpZipBtn">手动上传发布包 (.zip) 更新</button>
                                    <input type="file" id="phpUpdateZipInput" accept=".zip" hidden>
                                </div>
                            </div>
                        </div>
                        <h3 class="lh-card-title" style="font-size:15px;margin:14px 0 8px;">更新前程序备份与一键回滚</h3>
                        <div class="lh-list" id="phpUpdaterBackupsList"></div>
                    </div>
                </div>
            </section>
        </div>
    </div>

    <!-- 通用模态框 -->
    <div class="lh-modal-backdrop" id="lhModalBackdrop" hidden>
        <div class="lh-modal" role="dialog" aria-modal="true" aria-labelledby="lhModalTitle">
            <div class="lh-modal-head">
                <h3 class="lh-card-title" id="lhModalTitle" style="margin:0;">编辑</h3>
                <button type="button" class="lh-btn lh-btn-sm" id="lhModalClose">关闭</button>
            </div>
            <div id="lhModalBody"></div>
        </div>
    </div>

    <div class="lh-toast-wrap" id="lhToastWrap" aria-live="polite"></div>
</body>
</html>

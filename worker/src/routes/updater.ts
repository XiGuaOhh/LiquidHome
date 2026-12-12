import { AdminConfig, Env, LH_APP_VERSION } from '../types';
import { getClientIpAddress, requireAdmin, requireAdminWrite, verifyPassword } from '../auth';
import { checkRateLimit, logOperation, readKind } from '../db';
import { BodyReadError, jsonResponse, limitStr, readJsonBody } from '../security';

const UPSTREAM_OWNER = 'XiGuaOhh';
const UPSTREAM_REPO = 'LiquidHome';
const UPSTREAM_SLUG = `${UPSTREAM_OWNER}/${UPSTREAM_REPO}`;
const GITHUB_API_BASE = 'https://api.github.com';
const REPO_SLUG_RE = /^[a-zA-Z0-9_.-]{1,60}\/[a-zA-Z0-9_.-]{1,100}$/;
const WORKFLOW_FILE_RE = /^[a-zA-Z0-9_.-]{1,80}\.ya?ml$/;

interface ParsedSemver {
    major: number;
    minor: number;
    patch: number;
    valid: boolean;
}

function parseSemver(raw: string): ParsedSemver {
    const clean = String(raw || '').trim().replace(/^v/i, '').split(/[-+]/, 1)[0];
    const m = /^(\d+)\.(\d+)(?:\.(\d+))?$/.exec(clean);
    if (!m) {
        return { major: 0, minor: 0, patch: 0, valid: false };
    }
    return {
        major: Number.parseInt(m[1], 10) || 0,
        minor: Number.parseInt(m[2], 10) || 0,
        patch: Number.parseInt(m[3] || '0', 10) || 0,
        valid: true,
    };
}

function compareVersions(a: string, b: string): number {
    const pa = parseSemver(a);
    const pb = parseSemver(b);
    if (!pa.valid || !pb.valid) {
        return 0;
    }
    if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
    if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
    if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
    return 0;
}

function normalizeConfiguredRepo(raw: unknown): { slug: string; valid: boolean } {
    const s = String(raw ?? '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, '');
    if (!s) return { slug: '', valid: false };
    if (s.includes('..') || !REPO_SLUG_RE.test(s)) return { slug: s, valid: false };
    return { slug: s, valid: true };
}

function normalizeWorkflowFile(raw: unknown): string {
    const s = String(raw ?? '').trim();
    if (s && WORKFLOW_FILE_RE.test(s) && !s.includes('..')) {
        return s;
    }
    return 'deploy-cloudflare.yml';
}

function buildGithubHeaders(token?: string): Record<string, string> {
    const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
        'User-Agent': `LiquidHome-Updater/${LH_APP_VERSION}`,
        'X-GitHub-Api-Version': '2022-11-28',
    };
    const t = String(token || '').trim();
    if (t) {
        headers.Authorization = `Bearer ${t}`;
    }
    return headers;
}

async function fetchGithubJson(url: string, init: RequestInit = {}): Promise<{ ok: boolean; status: number; data: any; message: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
        const res = await fetch(url, { ...init, signal: controller.signal });
        let data: any = null;
        const ct = res.headers.get('content-type') || '';
        if (ct.includes('application/json') || ct.includes('github')) {
            data = await res.json().catch(() => null);
        } else {
            const text = await res.text().catch(() => '');
            if (text) {
                try {
                    data = JSON.parse(text);
                } catch {
                    data = { raw: text.slice(0, 300) };
                }
            }
        }
        const message = typeof data?.message === 'string' ? data.message : `HTTP ${res.status}`;
        return { ok: res.ok, status: res.status, data, message };
    } finally {
        clearTimeout(timer);
    }
}

function classifyReleaseLevel(text: string): 'security' | 'important' | 'normal' {
    const s = String(text || '');
    if (/(?:安全修复|漏洞|安全加固|路径穿越|security|vulnerability|cve-\d+|xss|ssrf|csrf)/i.test(s)) {
        return 'security';
    }
    if (/(?:重要修复|重要更新|数据安全|死锁|回滚|崩溃|critical|hotfix|breaking)/i.test(s)) {
        return 'important';
    }
    return 'normal';
}

function buildUpdateAdvisory(level: 'security' | 'important' | 'normal', hasUpdate: boolean, skippedCount: number): string {
    if (!hasUpdate) return '';
    const countText = skippedCount > 1 ? `（跨越 ${skippedCount} 个版本）` : '';
    if (level === 'security') {
        return `⚠️ 强烈建议立即更新${countText}：包含安全漏洞或安全加固修复。执行前建议先在下方点击「一键生成内容 JSON 备份」。`;
    }
    if (level === 'important') {
        return `🟠 建议尽快更新${countText}：包含重要 Bug 或数据安全修复。更新前建议先备份内容 JSON 数据（媒体保留在 R2）。`;
    }
    return `💡 发现新版本${countText}：包含功能或体验改进，建议更新前先一键生成内容 JSON 备份。`;
}

async function checkRemoteFallbackWithoutApi(): Promise<Record<string, unknown> | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
        const relPageRes = await fetch(`https://github.com/${UPSTREAM_SLUG}/releases/latest`, {
            redirect: 'manual',
            headers: { 'User-Agent': `LiquidHome-Updater/${LH_APP_VERSION}` },
            signal: controller.signal,
        }).catch(() => null);

        if (relPageRes && relPageRes.status >= 300 && relPageRes.status < 400) {
            const loc = relPageRes.headers.get('location') || '';
            const m = /\/releases\/tag\/([^/?#]+)/i.exec(loc);
            if (m && m[1]) {
                const tagName = decodeURIComponent(m[1]);
                const latestVersion = tagName.replace(/^v/i, '');
                const hasUpdate = compareVersions(latestVersion, LH_APP_VERSION) > 0;
                return {
                    source: 'release',
                    upstream_repo: UPSTREAM_SLUG,
                    current_version: LH_APP_VERSION,
                    latest_version: latestVersion,
                    tag_name: tagName,
                    release_name: `${tagName}（免 API 限额检测）`,
                    release_notes: '已通过 GitHub Releases 页面跳转获取最新正式版。由于 Cloudflare 公共出口 IP 匿名调用 GitHub API 触发限额，详细更新日志与下载附件摘要暂不可见；配置 GITHUB_UPDATE_TOKEN 后可完整读取。',
                    published_at: '',
                    html_url: `https://github.com/${UPSTREAM_SLUG}/releases/tag/${encodeURIComponent(tagName)}`,
                    zip_asset_name: '',
                    zip_asset_size: 0,
                    has_checksum: false,
                    has_update: hasUpdate,
                    update_level: 'important',
                    advisory: hasUpdate ? buildUpdateAdvisory('important', true, 1) : '',
                    backup_recommended: hasUpdate,
                    skipped_count: hasUpdate ? 1 : 0,
                    compare_url: hasUpdate ? `https://github.com/${UPSTREAM_SLUG}/compare/v${encodeURIComponent(LH_APP_VERSION)}...${encodeURIComponent(tagName)}` : '',
                    pending_releases: [],
                };
            }
        }

        const rawPkgRes = await fetch(`https://raw.githubusercontent.com/${UPSTREAM_SLUG}/main/package.json`, {
            headers: { 'User-Agent': `LiquidHome-Updater/${LH_APP_VERSION}` },
            signal: controller.signal,
        }).catch(() => null);
        if (rawPkgRes && rawPkgRes.ok) {
            const pkg = await rawPkgRes.json().catch(() => null) as { version?: unknown } | null;
            const ver = typeof pkg?.version === 'string' ? pkg.version.trim().replace(/^v/i, '') : '';
            if (ver) {
                const hasUpdate = compareVersions(ver, LH_APP_VERSION) > 0;
                return {
                    source: 'release',
                    upstream_repo: UPSTREAM_SLUG,
                    current_version: LH_APP_VERSION,
                    latest_version: ver,
                    tag_name: `v${ver}`,
                    release_name: `main 分支源码版本 v${ver}（免 API 限额检测）`,
                    release_notes: '已通过 raw.githubusercontent.com 检测上游 main 分支版本号。配置 GITHUB_UPDATE_TOKEN 后可读取完整 Release 与最新 Commit 详情。',
                    published_at: '',
                    html_url: `https://github.com/${UPSTREAM_SLUG}`,
                    zip_asset_name: '',
                    zip_asset_size: 0,
                    has_checksum: false,
                    has_update: hasUpdate,
                    update_level: 'normal',
                    advisory: hasUpdate ? buildUpdateAdvisory('normal', true, 1) : '',
                    backup_recommended: hasUpdate,
                    skipped_count: hasUpdate ? 1 : 0,
                    compare_url: '',
                    pending_releases: [],
                };
            }
        }
        return null;
    } finally {
        clearTimeout(timer);
    }
}

export async function checkRemoteUpstream(token?: string): Promise<Record<string, unknown>> {
    const headers = buildGithubHeaders(token);
    const url = `${GITHUB_API_BASE}/repos/${UPSTREAM_SLUG}/releases?per_page=15`;
    const listRes = await fetchGithubJson(url + '&page=1', { headers });

    if (listRes.ok && Array.isArray(listRes.data)) {
        let partial = true;
        const versions = new Map<string, { raw: any; tag: string; version: string; level: ReturnType<typeof classifyReleaseLevel> }>();
        let rows = listRes.data;
        for (let page = 1; page <= 10; page++) {
            let reachedCurrent = false;
            for (const raw of rows) {
                if (!raw || raw.draft || raw.prerelease || typeof raw.tag_name !== 'string') continue;
                const tag = raw.tag_name;
                const version = tag.replace(/^v/i, '');
                if (!parseSemver(version).valid) continue;
                if (compareVersions(version, LH_APP_VERSION) === 0) reachedCurrent = true;
                const level = classifyReleaseLevel(`${raw.name || ''}\n${raw.body || ''}`);
                versions.set(version, { raw: { ...raw, body: limitStr(raw.body || '', 2500) }, tag, version, level });
            }
            if (reachedCurrent || rows.length < 15) {
                partial = false;
                break;
            }
            if (page === 10) break;
            const next = await fetchGithubJson(url + '&page=' + (page + 1), { headers }).catch(() => null);
            if (!next?.ok || !Array.isArray(next.data)) break;
            rows = next.data;
        }
        if (partial && versions.size === 0) throw new Error('无法完整读取上游发布记录，请稍后再试。');
        const stable = [...versions.values()].sort((a, b) => compareVersions(b.version, a.version));

        if (stable.length > 0) {
            const top = stable[0];
            const rel = top.raw;
            const latestVersion = top.version;
            const assets = Array.isArray(rel.assets) ? rel.assets : [];
            const zipAsset = assets.find((a: any) => typeof a?.name === 'string' && a.name.toLowerCase().endsWith('.zip') && !a.name.startsWith('.'));
            const shaAsset = assets.find((a: any) => a?.name === 'SHA256SUMS.txt');

            const pendingReleases = stable
                .filter((x) => compareVersions(x.version, LH_APP_VERSION) > 0)
                .map((x) => {
                    const notes = limitStr(x.raw.body || '', 1200);
                    return {
                        tag_name: x.tag,
                        version: x.version,
                        name: String(x.raw.name || x.tag),
                        published_at: String(x.raw.published_at || ''),
                        html_url: String(x.raw.html_url || `https://github.com/${UPSTREAM_SLUG}/releases/tag/${encodeURIComponent(x.tag)}`),
                        level: x.level,
                        notes,
                    };
                });

            const hasUpdate = compareVersions(latestVersion, LH_APP_VERSION) > 0;
            const latestNotes = limitStr(rel.body || '', 2500);
            let updateLevel = top.level;
            if (pendingReleases.length > 0) {
                if (pendingReleases.some((p) => p.level === 'security')) updateLevel = 'security';
                else if (pendingReleases.some((p) => p.level === 'important')) updateLevel = 'important';
                else updateLevel = 'normal';
            }

            return {
                source: 'release',
                upstream_repo: UPSTREAM_SLUG,
                current_version: LH_APP_VERSION,
                latest_version: latestVersion,
                tag_name: top.tag,
                release_name: String(rel.name || top.tag),
                release_notes: latestNotes,
                published_at: String(rel.published_at || ''),
                html_url: String(rel.html_url || `https://github.com/${UPSTREAM_SLUG}/releases`),
                zip_asset_name: zipAsset ? String(zipAsset.name) : '',
                zip_asset_size: zipAsset ? Number(zipAsset.size || 0) : 0,
                has_checksum: Boolean(shaAsset),
                has_update: hasUpdate,
                update_level: updateLevel,
                partial,
                advisory: (partial ? '仅获取部分发布记录，可能遗漏重要更新，请核对上游发布页。' : '')
                    + buildUpdateAdvisory(updateLevel, hasUpdate, partial ? 0 : pendingReleases.length),
                backup_recommended: hasUpdate,
                skipped_count: pendingReleases.length,
                compare_url: hasUpdate
                    ? `https://github.com/${UPSTREAM_SLUG}/compare/v${encodeURIComponent(LH_APP_VERSION)}...${encodeURIComponent(top.tag)}`
                    : '',
                pending_releases: pendingReleases,
            };
        }
    }

    // 上游尚未发布正式 Release 时，回退查询 main 分支最新提交
    if (listRes.status === 404 || (listRes.ok && Array.isArray(listRes.data))) {
        const commitRes = await fetchGithubJson(`${GITHUB_API_BASE}/repos/${UPSTREAM_SLUG}/commits/main`, { headers });
        if (commitRes.ok && commitRes.data?.sha) {
            const c = commitRes.data;
            const sha = String(c.sha || '');
            return {
                source: 'main-branch',
                upstream_repo: UPSTREAM_SLUG,
                current_version: LH_APP_VERSION,
                latest_version: null,
                tag_name: '',
                release_name: 'main 分支最新开发提交（暂无正式 Release）',
                release_notes: limitStr(c.commit?.message || '', 800),
                published_at: String(c.commit?.committer?.date || c.commit?.author?.date || ''),
                html_url: String(c.html_url || `https://github.com/${UPSTREAM_SLUG}`),
                commit_sha: sha,
                commit_short: sha.slice(0, 7),
                has_checksum: false,
                has_update: false,
                update_level: 'normal',
                advisory: '',
                backup_recommended: false,
                skipped_count: 0,
                compare_url: '',
                pending_releases: [],
            };
        }
    }

    if (listRes.status === 403 || listRes.status === 429) {
        const fallback = await checkRemoteFallbackWithoutApi();
        if (fallback) {
            return { ...fallback, partial: true, advisory: '仅获取版本号，更新内容与影响范围请核对上游发布页。' };
        }
        throw new Error('GitHub API 请求达到限额，请稍后再试或配置 GITHUB_UPDATE_TOKEN。');
    }
    throw new Error(`检查上游更新失败：${listRes.message}`);
}

export async function handleUpdater(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const action = (url.searchParams.get('action') || '').trim();
    const method = req.method.toUpperCase();

    const repoInfo = normalizeConfiguredRepo(env.GITHUB_REPO);
    const token = String(env.GITHUB_UPDATE_TOKEN || '').trim();
    const deployWorkflow = normalizeWorkflowFile(env.GITHUB_DEPLOY_WORKFLOW);

    if (action === 'status') {
        if (method !== 'GET') return jsonResponse({ success: false, message: 'Method not allowed.' }, 405);
        const auth = await requireAdmin(req, env);
        if (!auth.ok) return auth.response;
        return jsonResponse({
            success: true,
            data: {
                runtime: 'cloudflare',
                current_version: LH_APP_VERSION,
                upstream_repo: UPSTREAM_SLUG,
                github_repo: repoInfo.slug,
                github_repo_valid: repoInfo.valid,
                has_github_token: Boolean(token),
                deploy_workflow: deployWorkflow,
                cf_one_click_ready: Boolean(repoInfo.slug && repoInfo.valid && token),
                web_updater_enabled: false,
                writable_ok: false,
                zip_extension_ok: false,
                can_rollback: false,
                backups: [],
            },
        });
    }

    if (action === 'check') {
        if (method !== 'GET') return jsonResponse({ success: false, message: 'Method not allowed.' }, 405);
        const auth = await requireAdmin(req, env);
        if (!auth.ok) return auth.response;
        try {
            const info = await checkRemoteUpstream(token || undefined);
            return jsonResponse({ success: true, data: info });
        } catch (err) {
            return jsonResponse({ success: false, message: (err as Error).message || '检查更新失败。' }, 502);
        }
    }

    if (action === 'deploy_status') {
        if (method !== 'GET') return jsonResponse({ success: false, message: 'Method not allowed.' }, 405);
        const auth = await requireAdmin(req, env);
        if (!auth.ok) return auth.response;
        if (!repoInfo.slug || !repoInfo.valid || !token) {
            return jsonResponse({
                success: true,
                data: { configured: false, runs: [] },
            });
        }
        try {
            const runsUrl = `${GITHUB_API_BASE}/repos/${repoInfo.slug}/actions/workflows/${encodeURIComponent(deployWorkflow)}/runs?per_page=5`;
            const res = await fetchGithubJson(runsUrl, { headers: buildGithubHeaders(token) });
            if (!res.ok) {
                return jsonResponse({
                    success: false,
                    message: `获取部署工作流状态失败：${res.message}`,
                }, 502);
            }
            const runs = Array.isArray(res.data?.workflow_runs)
                ? res.data.workflow_runs.map((r: any) => ({
                    id: r.id,
                    status: String(r.status || ''),
                    conclusion: r.conclusion ? String(r.conclusion) : '',
                    event: String(r.event || ''),
                    head_sha: String(r.head_sha || '').slice(0, 7),
                    created_at: String(r.created_at || ''),
                    updated_at: String(r.updated_at || ''),
                    html_url: String(r.html_url || ''),
                    deploy_step_status: '',
                    deploy_step_conclusion: '',
                }))
                : [];

            const requestedRunIdRaw = (url.searchParams.get('run_id') || '').trim();
            const requestedRunId = /^\d{1,20}$/.test(requestedRunIdRaw) ? requestedRunIdRaw : '';
            let trackedRun = requestedRunId
                ? (runs.find((r: any) => String(r.id) === requestedRunId) || null)
                : (runs[0] || null);

            if (!trackedRun && requestedRunId) {
                const singleRes = await fetchGithubJson(`${GITHUB_API_BASE}/repos/${repoInfo.slug}/actions/runs/${requestedRunId}`, {
                    headers: buildGithubHeaders(token),
                });
                if (singleRes.ok && singleRes.data?.id) {
                    const r = singleRes.data;
                    trackedRun = {
                        id: r.id,
                        status: String(r.status || ''),
                        conclusion: r.conclusion ? String(r.conclusion) : '',
                        event: String(r.event || ''),
                        head_sha: String(r.head_sha || '').slice(0, 7),
                        created_at: String(r.created_at || ''),
                        updated_at: String(r.updated_at || ''),
                        html_url: String(r.html_url || ''),
                        deploy_step_status: '',
                        deploy_step_conclusion: '',
                    };
                }
            }

            if (trackedRun) {
                const jobsRes = await fetchGithubJson(`${GITHUB_API_BASE}/repos/${repoInfo.slug}/actions/runs/${trackedRun.id}/jobs?per_page=10`, {
                    headers: buildGithubHeaders(token),
                });
                if (jobsRes.ok && Array.isArray(jobsRes.data?.jobs)) {
                    for (const job of jobsRes.data.jobs) {
                        const steps = Array.isArray(job?.steps) ? job.steps : [];
                        const deployStep = steps.find((s: any) => typeof s?.name === 'string' && s.name.includes('Deploy Worker with Wrangler'));
                        if (deployStep) {
                            trackedRun.deploy_step_status = String(deployStep.status || '');
                            trackedRun.deploy_step_conclusion = deployStep.conclusion ? String(deployStep.conclusion) : '';
                            break;
                        }
                    }
                }
            }

            return jsonResponse({
                success: true,
                data: {
                    configured: true,
                    github_repo: repoInfo.slug,
                    deploy_workflow: deployWorkflow,
                    actions_url: `https://github.com/${repoInfo.slug}/actions`,
                    runs,
                    tracked_run: trackedRun,
                },
            });
        } catch (err) {
            return jsonResponse({ success: false, message: (err as Error).message || '查询部署状态失败。' }, 502);
        }
    }

    if (action === 'trigger_cf_update') {
        if (method !== 'POST') return jsonResponse({ success: false, message: 'Method not allowed.' }, 405);
        let body: Record<string, unknown> = {};
        try {
            body = await readJsonBody(req, 16 * 1024);
        } catch (err) {
            const status = err instanceof BodyReadError ? err.status : 400;
            return jsonResponse({ success: false, message: (err as Error).message }, status);
        }

        const auth = await requireAdminWrite(req, env, String(body.csrf_token || ''));
        if (!auth.ok) return auth.response;

        const ip = getClientIpAddress(req);
        const allowed = await checkRateLimit(env.DB, 'cf_updater', auth.session.username, 5, 300);
        if (!allowed) {
            return jsonResponse({ success: false, message: '触发更新过于频繁，请 5 分钟后再试。' }, 429);
        }

        const currentPassword = String(body.current_password || '');
        if (!currentPassword) {
            return jsonResponse({ success: false, message: '请输入当前管理员密码进行身份确认。' }, 401);
        }
        const admin = await readKind<AdminConfig | null>(env.DB, 'admin', null);
        if (!admin || !(await verifyPassword(currentPassword, admin.password_hash))) {
            await logOperation(env, ip, auth.session.username, 'cf_update', '触发 Cloudflare 云端更新失败：管理员密码错误', 'failed');
            return jsonResponse({ success: false, message: '当前管理员密码错误。' }, 401);
        }

        if (!repoInfo.slug || !repoInfo.valid || !token) {
            return jsonResponse({
                success: false,
                message: '尚未配置 GITHUB_REPO 或 GITHUB_UPDATE_TOKEN，无法在后台一键同步触发更新。请参考《Cloudflare 部署指南》配置环境变量，或直接在 GitHub 仓库点击 Sync fork。',
            }, 422);
        }

        const headers = {
            ...buildGithubHeaders(token),
            'Content-Type': 'application/json',
        };

        let mergeStatus = 'skipped_same_repo';
        let mergeMessage = '当前配置为上游主仓库，已跳过 Fork 同步步骤。';
        let dispatchPayload: Record<string, unknown> = { ref: 'main', return_run_details: true };

        if (repoInfo.slug.toLowerCase() !== UPSTREAM_SLUG.toLowerCase()) {
            const repoMeta = await fetchGithubJson(`${GITHUB_API_BASE}/repos/${repoInfo.slug}`, {
                headers: buildGithubHeaders(token),
            });
            if (!repoMeta.ok) {
                await logOperation(env, ip, auth.session.username, 'cf_update', `读取仓库信息失败(${repoMeta.status})：${repoMeta.message}`, 'failed');
                return jsonResponse({
                    success: false,
                    message: repoMeta.status === 404
                        ? `未找到 GitHub 仓库 ${repoInfo.slug}，请检查 GITHUB_REPO 拼写或 Token 仓库授权范围。`
                        : `读取仓库 ${repoInfo.slug} 信息失败（HTTP ${repoMeta.status}）：${repoMeta.message}`,
                }, 502);
            }

            if (Boolean(repoMeta.data?.fork)) {
                const mergeRes = await fetchGithubJson(`${GITHUB_API_BASE}/repos/${repoInfo.slug}/merge-upstream`, {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({ branch: 'main' }),
                });
                if (mergeRes.ok) {
                    mergeStatus = String(mergeRes.data?.merge_type || 'merged');
                    mergeMessage = String(mergeRes.data?.message || '已将上游 main 分支同步到你的 Fork 仓库。');
                } else if (mergeRes.status === 409) {
                    await logOperation(env, ip, auth.session.username, 'cf_update', `合并上游发生冲突：${repoInfo.slug}`, 'failed');
                    return jsonResponse({
                        success: false,
                        message: '你的 Fork 仓库存在与上游冲突的修改，无法自动快进合并，请前往 GitHub 仓库页面手动解决后点 Sync fork。',
                    }, 409);
                } else {
                    await logOperation(env, ip, auth.session.username, 'cf_update', `merge-upstream 失败(${mergeRes.status})：${mergeRes.message}`, 'failed');
                    return jsonResponse({
                        success: false,
                        message: `同步上游 Fork 失败（HTTP ${mergeRes.status}）：${mergeRes.message}`,
                    }, 502);
                }
            } else {
                // Deploy to Cloudflare 按钮生成的独立仓库副本（非 GitHub Fork），通过工作流输入参数在 Runner 内同步上游并保留自定义 wrangler.jsonc
                mergeStatus = 'standalone_sync_requested';
                mergeMessage = '已请求同步独立仓库。工作流会保留自定义 wrangler.jsonc，若另有分叉代码则暂停部署，请在 Actions 查看结果。';
                dispatchPayload = { ref: 'main', inputs: { sync_upstream: true }, return_run_details: true };
            }
        }

        const dispatchedAt = new Date().toISOString();
        let prevRunId = 0;
        try {
            const prevRunsRes = await fetchGithubJson(`${GITHUB_API_BASE}/repos/${repoInfo.slug}/actions/workflows/${encodeURIComponent(deployWorkflow)}/runs?per_page=1`, {
                headers: buildGithubHeaders(token),
            });
            if (prevRunsRes.ok && Array.isArray(prevRunsRes.data?.workflow_runs) && prevRunsRes.data.workflow_runs[0]?.id) {
                prevRunId = Number(prevRunsRes.data.workflow_runs[0].id) || 0;
            }
        } catch {}

        const dispatchUrl = `${GITHUB_API_BASE}/repos/${repoInfo.slug}/actions/workflows/${encodeURIComponent(deployWorkflow)}/dispatches`;
        let dispRes = await fetchGithubJson(dispatchUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify(dispatchPayload),
        });

        // 兼容旧版未定义 sync_upstream 输入参数的工作流
        if (!dispRes.ok && dispRes.status === 422 && dispatchPayload.inputs) {
            dispRes = await fetchGithubJson(dispatchUrl, {
                method: 'POST',
                headers,
                body: JSON.stringify({ ref: 'main', return_run_details: true }),
            });
            if (dispRes.ok || dispRes.status === 204) {
                mergeStatus = 'standalone_redeploy_only';
                mergeMessage = '检测到独立仓库的工作流仍为旧版，本次仅触发重新部署；请同步最新 .github/workflows/deploy-cloudflare.yml 以开启全自动拉取上游更新。';
            }
        }
        // 兼容未支持 return_run_details 参数的极少数情况
        if (!dispRes.ok && dispRes.status === 422 && String(dispRes.message || '').includes('return_run_details')) {
            const { return_run_details: _drop, ...compatPayload } = dispatchPayload;
            dispRes = await fetchGithubJson(dispatchUrl, {
                method: 'POST',
                headers,
                body: JSON.stringify(compatPayload),
            });
        }

        if (!dispRes.ok && dispRes.status !== 204) {
            let hint = `触发部署工作流失败（HTTP ${dispRes.status}）：${dispRes.message}`;
            if (dispRes.status === 404) {
                hint = `仓库 ${repoInfo.slug} 中未找到工作流 ${deployWorkflow}，请确认已将最新版 .github/workflows/${deployWorkflow} 同步到你的仓库并开启 Actions。`;
            } else if (dispRes.status === 403 || dispRes.status === 401) {
                hint = 'GITHUB_UPDATE_TOKEN 无效或权限不足，请确认已授予 Actions (Write) 与 Contents (Write) 权限。';
            }
            await logOperation(env, ip, auth.session.username, 'cf_update', hint, 'failed');
            return jsonResponse({ success: false, message: hint }, 502);
        }

        const workflowRunId = Number(dispRes.data?.workflow_run_id || 0) || 0;
        const runHtmlUrl = typeof dispRes.data?.html_url === 'string'
            ? dispRes.data.html_url
            : (workflowRunId ? `https://github.com/${repoInfo.slug}/actions/runs/${workflowRunId}` : `https://github.com/${repoInfo.slug}/actions`);

        const successMsg = mergeStatus.startsWith('standalone_')
            ? mergeMessage
            : '已触发 GitHub 同步与 Cloudflare 自动构建部署，通常 1–2 分钟内完成生效。';

        await logOperation(env, ip, auth.session.username, 'cf_update', `已触发 ${repoInfo.slug} (${mergeStatus}) 工作流 ${deployWorkflow}${workflowRunId ? ` (#${workflowRunId})` : ''}`, 'ok');
        return jsonResponse({
            success: true,
            message: successMsg,
            data: {
                github_repo: repoInfo.slug,
                deploy_workflow: deployWorkflow,
                merge_status: mergeStatus,
                merge_message: mergeMessage,
                actions_url: runHtmlUrl,
                workflow_run_id: workflowRunId,
                prev_run_id: prevRunId,
                dispatched_at: dispatchedAt,
            },
        });
    }

    return jsonResponse({ success: false, message: '不支持的更新器操作。' }, 400);
}

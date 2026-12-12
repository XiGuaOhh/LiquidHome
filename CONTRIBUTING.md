# 贡献指南（Contributing to LiquidHome）

感谢你对 **LiquidHome** 的关注与支持！无论是修复 Bug、完善文档、补充多语言翻译，还是提出新功能，都非常欢迎参与。

## 1. 双运行时架构说明

LiquidHome 同时支持 **Cloudflare Serverless（Workers + D1 + R2）** 与 **传统 PHP 8.3（SQLite / MySQL / JSON 文件）** 两种运行模式，提交功能或修复 Bug 时请留意保持双端一致：

- `public/`：公开前台页面、PWA 资源、管理后台页面与共享前端 JS/CSS（双端共用，修改前后端字段时注意与 [public/js/i18n.js](public/js/i18n.js) 及管理端脚本协同）。
- `app/` & `public/admin/*.php`：PHP 运行时后端实现（数据读写、上传处理、CSRF/鉴权、在线更新器等）。
- `worker/src/`：Cloudflare Workers 运行时 TypeScript 实现（需通过 `scripts/build-cf-assets.mjs` 将静态资产打包至 `.cf-assets` 与生成清单）。
- `scripts/`：静态演示站构建（`build-demo.mjs`）、PHP 集成测试（`ci-e2e.mjs`）与 Workers 端到端测试（`cf-e2e.mjs`）。

## 2. 本地环境与常用校验

### Cloudflare Workers 端校验（Node.js 22+）
```bash
npm ci
npm run cf:typecheck   # 构建静态资产并执行 TypeScript 类型检查
npm run cf:e2e         # 运行 Workers (D1 + R2) 端到端测试
npm run cf:dev         # 启动本地沙盒预览
```

### PHP 端与演示站校验（PHP 8.3+，含 gd / mbstring / openssl / fileinfo / pdo_sqlite / zip）
```bash
find app public scripts -type f -name '*.php' -print0 | xargs -0 -n1 php -l
node scripts/ci-e2e.mjs
node scripts/build-demo.mjs dist-demo
```

### 跨运行时回归测试

安装锁文件中的依赖后，使用 Node.js 22.13+、PHP 8.3、Git Bash 或 Bash 运行下面的命令。桥接测试使用 Python 3，在 Windows 上可以把 python3 换成 python。

~~~bash
npm test
python3 -I -B scripts/bridge-regression.py
~~~

测试在仓库内建立独立临时目录。端到端测试使用全新文件存储、SQLite 和 Wrangler 本地 D1/R2，互换 PHP 与 Workers 导出的备份，并检查外层哨兵文件。详细的覆盖范围和兼容边界见[回归说明](docs/review-regressions.md)。

## 3. 提交与 PR 规范

1. 从 `main` 拉取新分支进行开发，保持单个 PR 聚焦于一个明确目标。
2. 遵循既有代码风格与安全约束（白名单 HTML 净化、CSRF 校验、SSRF 防护、上传图片 MIME 校验等）。
3. **严禁提交任何敏感信息**：包括但不限于 `.env`、个人密码、`storage/` 数据文件、真实 D1/R2 凭据或私人测试数据。
4. 若修改涉及版本发布或用户可见改动，可在 PR 说明中附上改动摘要，维护者会在发版时同步整理至 [CHANGELOG.md](CHANGELOG.md)。

## 4. 安全漏洞反馈

如发现潜在安全问题，请勿直接在公开 Issue 或 PR 中披露利用细节，请先阅读 [SECURITY.md](SECURITY.md) 按安全流程私下报告。

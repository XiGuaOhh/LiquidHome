# 在自己的服务器上安装 LiquidHome

下载并解压源码。下文的「项目目录」是包含 `docker-compose.yml` 和 `public/` 的那一级目录。[下载源码 ZIP](https://github.com/XiGuaOhh/LiquidHome/archive/refs/heads/main.zip)

> [!TIP]
> **没有域名？可免费领一个 `你的名字.kipfel.fans`！**（支持 LiquidHome 原版与二改项目）
> 1. 打开 **[https://kipfel.fans](https://kipfel.fans)**，用 GitHub 账号一键登录即可免费申领 **1 个**专属二级域名；
> 2. 在分发面板添加一条指向你服务器公网 IP 的 `A`（或 `AAAA`）记录，立即生效；
> 3. 在下方完成安装并配好 HTTPS 反代后，回分发面板点一次 **「立即验证」** 即可（深度二改站可填写仓库地址由站长豁免）。

## Docker Compose

适合已经安装 Docker 和 Compose 的电脑或服务器。选 SQLite 就能用单个容器运行。

1. 在项目目录把 `.env.example` 复制一份并命名为 `.env`。编辑 `.env`，把 `# INSTALL_TOKEN=` 这一行开头的 `#` 和空格去掉，在等号后填一个随机安装口令。
2. 在项目目录启动容器。

   ```bash
   docker compose up -d --build
   docker compose ps
   ```

3. 等 `liquidhome` 显示为运行中。Docker 跑在你正在使用的电脑上时，打开 `http://127.0.0.1:8080/admin/install.php`。如果 Docker 跑在远程服务器上，**务必在反向代理中保留原始 `Host` 请求头**（例如下面的 Nginx 配置；若反代与容器不同机或使用了 TLS 终结，请一并在 `.env` 设置 `TRUSTED_PROXIES=127.0.0.1`），否则安装与登录提交会被同源校验拦截：

   ```nginx
   location / {
       proxy_pass http://127.0.0.1:8080;
       proxy_http_version 1.1;
       proxy_set_header Host $http_host;
       proxy_set_header X-Real-IP $remote_addr;
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
       proxy_set_header X-Forwarded-Proto $scheme;
       client_max_body_size 32m;
   }
   ```

   配置并重载反代后，打开 `https://你的域名/admin/install.php`。
4. 填写第 1 步的安装口令，存储方式选 **SQLite 3**，继续完成安装。[安装页面怎么填](#php-install-form)

如果要一起启动 MariaDB，在 `docker-compose.yml` 启用 `mariadb` 服务及底部的 `mariadb_data` 卷，在 `.env` 配置 `DB_ROOT_PASS`、`DB_PASS`，然后在安装页选择 MySQL／MariaDB，数据库主机填 `mariadb`，端口填 `3306`。[Compose 配置](../docker-compose.yml)

<a name="panel-deploy"></a>

## 1Panel 或宝塔

1. 上传并解压整个项目。在站点设置中，选择 PHP 环境，把网站**运行目录**指向项目内的 `public/`，例如 `liquid-home/public`。[PHP 环境要求](#php-requirements)
2. 如果站点用 Nginx 或 OpenResty，把配置模板中的上传目录保护规则合并到面板生成的站点配置中。使用面板已有的域名、证书和 PHP-FPM 地址，测试配置后重载。[/uploads/ 配置参考](../deploy/nginx-openresty.conf)
3. 确认 PHP 运行用户可以写入项目下的 `storage/` 和 `public/uploads/`。可以在面板终端从项目目录运行权限脚本，把示例中的 `www-data` 换成站点的 PHP 运行用户。

   ```bash
   sh deploy/init-permissions.sh www-data
   ```

4. 打开 `https://你的域名/admin/install.php`。第一次安装可以选择 SQLite 3，或者填入面板里已建好的 MySQL／MariaDB 数据库。[安装页面怎么填](#php-install-form)

<a name="php-host"></a>

## 普通 PHP 主机

1. 上传并解压整个项目，将网站的 DocumentRoot（运行目录）指向项目内的 `public/`。确认 PHP 运行用户可写 `storage/` 和 `public/uploads/`。[PHP 环境要求](#php-requirements)
2. 给站点配置 HTTPS，并应用服务器配置模板中的上传目录保护规则。[Apache](../deploy/apache-vhost.conf) · [Nginx 或 OpenResty](../deploy/nginx-openresty.conf) · [Caddy](../deploy/caddy.Caddyfile)
3. 打开 `https://你的域名/admin/install.php`，选 SQLite 3 或填写现有数据库的连接信息。[安装页面怎么填](#php-install-form)

<a name="local-preview"></a>

## 本机体验

电脑上已有 PHP 时，在项目目录运行以下命令。[PHP 环境要求](#php-requirements)

```bash
php -S 127.0.0.1:8080 -t public
```

打开 `http://127.0.0.1:8080/admin/install.php`。从 `storage/.install_token` 读取安装口令，选择 SQLite 3 或本地 JSON 文件，然后创建管理员。[安装页面怎么填](#php-install-form)

<a name="php-install-form"></a>

## PHP 安装页面怎么填

1. **安装口令**填写 `.env` 里的 `INSTALL_TOKEN`。如果你没有预设，第一次打开安装页时，项目会在网站服务器的 `storage/.install_token` 生成口令。用服务器的文件管理器查看该文件，必要时打开「显示隐藏文件」。
2. **存储方式**推荐先选 **SQLite 3**，安装时会自动生成数据库文件。如果已有 **MySQL／MariaDB**，先创建空数据库和专用数据库用户，再填写数据库主机、端口、库名、用户名和密码，保持默认表前缀 `lh_`，点击「测试数据库连接」。也可以选择**本地 JSON 文件**来保存数据。
3. **站点和管理员**填写站点名称及你自己的后台账号、密码，选择是否导入示例数据，点击「一键初始化并进入后台」。以后通过 `/admin/index.php` 登录。

如果安装页提示目录不可写，先核对 `storage/` 和 `public/uploads/` 的写入权限。网站的运行目录应指向 `public/`，这样代码目录 `app/` 和数据目录 `storage/` 都在 Web 根目录之外。[安全策略](../SECURITY.md)

<a name="php-requirements"></a>

## PHP 环境要求

- 项目兼容 PHP 8.1 及以上，Docker 镜像和 CI 使用 PHP 8.3。
- 启用 `json`、`mbstring`、`openssl`、`fileinfo`、`gd`。选 SQLite 时启用 `pdo_sqlite`，选 MySQL／MariaDB 时启用 `pdo_mysql`。`exif` 可用于自动校正手机照片的方向。

<a name="upgrade"></a>

## 升级已有站点

启用网页在线更新需要 PHP 的 `zip` 扩展。更新中心按每页 15 条查询发布记录，最多读取 10 页，依据完整说明判断风险。若后台提示仅获取部分记录，请在上游发布页补查。使用容器部署时可先备份持久化目录，再更新镜像并用原卷重新创建容器。

更新前请分别备份私有存储目录、数据库和 `public/uploads/`。如果后台提示恢复未完成，请先停止编辑，保留错误提示中的快照编号或文件名，检查磁盘空间与目录权限。

- 内容恢复未能撤销时，JSON 模式会保留 `storage/history/` 中本次恢复前的快照。请按失败栏目逐一核对并恢复。
- 程序文件回滚未能撤销时，按提示从 `storage/update_backups/undo_*/` 取回原文件，核对新增文件及目标版本备份。完成检查后再移除保留的临时副本。
- 更换头像或背景后，旧图记录在私有目录的 `media_purge.json`。至少 24 小时后，后续图片或站点设置操作才会核对文件版本、当前配置和所有存活的站点配置快照。引用无法核实时暂停清理，未入队的历史孤立文件也会保留。

- **PHP 旧文章图片。** 更新 Web 服务器配置，让 `uploads/post_images` 和 `uploads/post_covers` 下的旧媒体经应用检查公开权限。也可以把旧文件迁移到 `storage/private_uploads/` 下对应的 `post_images` 和 `post_covers` 目录。清除仍可能缓存旧公开文件的 CDN 缓存。[部署配置](../deploy/)
- **VRChat 联动。** 同时更新站点和 Bridge、VRCX 导入等签名发送端，以使用新版签名协议。[VRChat 联动指南](vrchat-bridge.md)
- **大于 20 MiB 内容备份迁移。** 网页上传受服务器 `upload_max_filesize` / `post_max_size` 及单次 100 MiB 上限约束；迁移超大型备份时，请将导出的 `backup_*.json` 直接放入目标站点的私有目录 `storage/backups/`，随后登录后台「安全与维护 → 内容 JSON 备份与恢复」点击对应备份旁的「恢复」即可直接从服务端本地导入。

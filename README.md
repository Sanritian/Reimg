<p align="center">
  <img src="assets/brand/reimg-mark.svg" alt="Reimg" width="64">
</p>

<p align="center"><strong>Reimg — 自托管图像转换与优化工具</strong></p>

---

Reimg 是一个自托管的 Web 图像处理工具：上传图片，选择操作，对比处理前后，下载结果。支持多图、文件夹或 ZIP 批量处理，同样的步骤自动应用于所有文件。

## 功能特性

- **格式支持：** JPEG、PNG、WebP、AVIF、GIF（含动画）、TIFF、BMP、JPEG XL 双向读写；HEIC/HEIF 仅作输入；PDF、ICO、SVG 作为额外输出。SVG 仅输出不上传（SVG 文件会被拒绝）；动画输入仅从处理后的第一帧矢量化。ICO 输出支持自动、16/32/48/64/128/256 像素的自动最大图标选择。自动模式不会放大图像；在 Web UI 中显式选择数值尺寸会添加 `resize` 步骤并设 `enlarge: true`，允许放大并保留较小的标准尺寸。API 客户端可通过显式 `resize` 步骤和 `enlarge: true` 请求相同行为。
- **操作：** 格式转换、调整尺寸、按比例裁剪、旋转、翻转、按质量或目标大小压缩、去除元数据、文字或图片水印。
- **批量处理：** 支持多文件、文件夹、ZIP 压缩包；每个文件实时进度；重命名规则；可打包为一个 ZIP 下载（含处理报告），或逐文件下载。
- **隐私优先：** 无账号、无持久存储、无遥测、无外部字体或 CDN。上传和结果存放在私有 tmpfs 中，下载后、取消后、重启后或 15 分钟后自动删除。
- **安全加固：** 每个上传都被视为不可信内容，在逐任务的 seccomp/Landlock/rlimits 沙箱中解码。默认单容器部署中，API 与 worker 监督进程共享网络命名空间，通过私有 Unix socket 通信。发布流程已配置签名多架构镜像与 SBOM/来源证明；此配置不代表镜像已发布或已验证。

界面支持英语、德语、中文，深浅色主题，键盘可操作。浏览器测试套件包含基于 axe-core 的 WCAG 2.2 AA 检查。

## 快速开始

从源码构建并运行（Docker Compose）：

```sh
docker compose up -d --build
# 然后访问 http://[IP]:8080
```

默认部署为单个 `pixsheaf` 服务，使用 `ghcr.io/benerages/reimg` 单一镜像。API 与 worker 通过私有 Unix socket 通信，共享容器网络命名空间。提高 `PIXSHEAF_MAX_CONCURRENCY` 可并行处理更多文件，上限为容器的内存和 CPU 限制；默认无独立的 `worker` 服务可供扩展。

若使用**已发布的版本且提供了生成的 `compose.yaml` 资产**，将 `<version>` 替换为版本号后运行：

```sh
mkdir reimg && cd reimg
curl -fsSLO https://github.com/benerages/pixsheaf/releases/download/v<version>/compose.yaml
docker compose up -d
```

发布流程已配置生成不含构建段的 `compose.yaml`，并以版本和摘要固定单一镜像。本文档不保证该发布资产当前已存在。更新已部署版本时，下载新版本的 `compose.yaml` 后再次运行 `docker compose up -d`。

Reimg 默认仅在 `[IP]:8080` 上发布。如需从其他机器访问，请在前端放置 TLS 反向代理（[docs/deployment.md](docs/deployment.md)）。所有配置均为环境变量，具有安全默认值（[docs/configuration.md](docs/configuration.md)）。

对于已发布的镜像，使用该版本发布说明中的验证命令。以下是工作流生成的模板，请替换 `<version>` 且不要视为特定镜像或签名已验证的证据：

```sh
cosign verify ghcr.io/benerages/reimg:<version> \
  --certificate-identity-regexp '^https://github.com/benerages/pixsheaf/\.github/workflows/release\.yml@refs/tags/v' \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com
```

## 反向代理（HTTPS）

Reimg 默认只监听容器内的 `:8080`，`compose.yaml` 只把它映射到宿主机回环地址 `127.0.0.1:8080`。从其他机器访问时，请在前端放置终止 TLS 的反向代理，并通过 HTTPS 访问；作业 Cookie 固定带 `Secure`，在非 `localhost` 的明文 HTTP 下，依赖 Cookie 的事件流和下载功能不可用。

反向代理需要：

- 仅启用 TLS 1.2/1.3，并使用受信任的证书；
- 返回 `Strict-Transport-Security: max-age=63072000; includeSubDomains`；
- 将 HTTP 重定向到 HTTPS；
- 使用独立主机名，不要部署在与其他应用共享站点的子路径下；
- 不缓存 `/api/` 响应，不对事件流 `/api/v1/jobs/{id}/events` 做代理缓冲；
- 请求体上限不小于 `PIXSHEAF_MAX_UPLOAD_MB` 和 `PIXSHEAF_MAX_ARCHIVE_MB`；
- 透传 `X-Forwarded-For`，并将代理地址加入 `PIXSHEAF_TRUSTED_PROXIES`。

Caddy 示例：

```caddyfile
reimg.example.org {
	header Strict-Transport-Security "max-age=63072000; includeSubDomains"
	reverse_proxy 127.0.0.1:8080
}
```

Nginx 示例：

```nginx
server {
    listen 443 ssl;
    server_name reimg.example.org;
    ssl_protocols TLSv1.2 TLSv1.3;
    add_header Strict-Transport-Security "max-age=63072000; includeSubDomains" always;
    client_max_body_size 110m;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
```

`PIXSHEAF_TRUSTED_PROXIES` 接受逗号分隔的 CIDR。在默认 Compose 端口映射下，宿主机上的反向代理会经过 Docker 网桥访问 API，API 看到的对端通常是网桥网关（例如 `172.18.0.1`），因此需要把该网段加入 `PIXSHEAF_TRUSTED_PROXIES`；可用 `docker network inspect pixsheaf_default` 查看子网。若代理直接经 `127.0.0.1` 访问或通过本机 SSH 隧道接入，则设置为 `127.0.0.1/32`。只有来自受信任代理的 `X-Forwarded-For` 才会被读取，并取最右侧的非受信任地址作为客户端 IP（用于限速和公平队列）。

上传默认匿名；如需访问控制，可在反向代理上配置 Basic Auth 或 forward auth，无需修改 Reimg。完整说明与更多示例见 [docs/deployment.md](docs/deployment.md)。

## API

Web UI 的所有功能均可通过版本化 REST API（`/api/v1`）访问，接口规范见 [api/openapi.yaml](api/openapi.yaml)，使用说明见 [docs/api.md](docs/api.md)。

## 架构

```
浏览器 ── 反向代理 (TLS) ── pixsheaf 容器
                                镜像: ghcr.io/benerages/reimg
                                ├─ API: HTTP + 内嵌 UI
                                │        私有 Unix socket
                                └─ worker 监督进程 ── 逐任务沙箱
                                       seccomp + Landlock + rlimits
                API 与 worker 监督进程共享网络命名空间
```

旧的双容器布局仅保留在 `compose.upstream.yaml` 等兼容文件中，并非默认部署方式。设计决策记录在 [docs/decisions/](docs/decisions/)。威胁模型（含共享网络命名空间边界）见 [docs/security.md](docs/security.md)，历史 OWASP ASVS 5.0 Level 2 审查（含当前状态说明）见 [docs/asvs-review.md](docs/asvs-review.md)。

## 开发

```sh
docker compose up -d --build
tests/e2e/single-image.sh && tests/e2e/batch.sh && tests/e2e/ui.sh
```

Go 代码在固定的构建镜像中运行（`scripts/go.sh test ./...`），无需本地安装工具链。详见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 安全

如发现安全漏洞，请私下报告，参见 [SECURITY.md](SECURITY.md)。

## 许可证

MIT，见 [LICENSE](LICENSE)。Reimg 是受 [Reubah](https://github.com/dendianugerah/reubah) 启发的从零重写，参见 [NOTICE](NOTICE)。

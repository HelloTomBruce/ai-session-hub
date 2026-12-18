# GitHub Pages 发布指南

本项目官网落地页是纯静态单文件 `docs/index.html`（无构建步骤、无外部依赖），通过 GitHub Actions（`.github/workflows/pages.yml`）自动发布。

## 首次启用（一次性设置）

1. **推送到 GitHub 后**，进入仓库 **Settings → Pages**
2. **Source** 选择 **`GitHub Actions`**（⚠️ 不是 "Deploy from a branch"，工作流用的是官方 Actions 部署方式）
3. 完成。后续无需再手动配置。

## 自动发布

工作流 `.github/workflows/pages.yml` 在以下情况自动触发：

- `main` 分支收到推送且改动涉及 `docs/**` 或工作流自身
- 手动触发：仓库 **Actions → pages → Run workflow**

流程：Checkout → Configure Pages → 上传 `docs/` 产物 → Deploy。同一时间只保留一次部署（新提交会自动取消进行中的旧部署），部署地址见 Actions 运行详情或仓库环境 `github-pages` 的 URL。

## 注意事项

- **仓库链接占位符**：`docs/index.html` 中的 GitHub 链接目前是 `https://github.com/your-org/session-hub`，发布前请替换为真实仓库地址（页面内共 3 处：导航栏、Hero CTA、footer 上方的按钮）。
- Action 部署的是整个 `docs/` 目录，`ROADMAP.md` 与 `rfc/` 会一并可通过 URL 访问，属于公开文档，无敏感信息；若不希望暴露，可把 `index.html` 移到独立目录（如 `site/`）并同步修改工作流的 `path: docs`。
- 自定义域名：在 **Settings → Pages → Custom domain** 配置后，在 `docs/` 下添加 `CNAME` 文件（内容为域名）。
- 页面深浅色跟随访问者系统设置（`prefers-color-scheme`），动效遵循 `prefers-reduced-motion`。

## 本地预览

```bash
# 直接用浏览器打开
open docs/index.html

# 或起一个静态服务
npx serve docs
```

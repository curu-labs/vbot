# Local Dev Deployment & Reference Manifests (`deploy/`)

本目录保留供 `vbot` 仓库本地源码联调使用的容器构建与编排参考：

- `machine.Dockerfile`：基于本地源码上下文构建持久云工作区测试镜像（内置 `vcoder-runner`、`vm-browserd` 与按需拉起的 TigerVNC + `xfwm4` + Chromium）。
- `docker-compose.yml`：基于本地源码直接编译拉起 `bot-controld` + PostgreSQL + Redis + `provisionerd` 联调环境。

> **独立自托管与生产部署**：不依赖本地源码工作区的独立镜像构建、预构建镜像 Compose 栈与生产集群清单统一维护在 **[curu-labs/vbot-deploy](https://github.com/curu-labs/vbot-deploy)**。

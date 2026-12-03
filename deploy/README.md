# Deployment & Machine Image (`deploy/`)

统一维护云端控制面编排、持久 Machine 镜像构建与生产集群部署清单。

## 规划内容

- `machine.Dockerfile`：基于 Debian 13 构建每用户持久云端电脑镜像，内置静态编译的 `vcoder-runner`（主执行器）、`vm-browserd`（CDP 浏览器与桌面守护）及按需启动的 TigerVNC + `xfwm4` + Chromium。
- `docker-compose.yml`：单机一键拉起 `bot-controld` + PostgreSQL + Redis + `provisionerd` 开发与私有化环境。
- `k8s/`：面向 1000+ 并发用户的多 Pod 控制面、网络出口策略（沙箱禁直连内网控制库）与 Sandbox VM 资源配额清单。

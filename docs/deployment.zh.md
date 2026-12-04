# 安装与部署

[English](deployment.md)

## 桌面应用

桌面应用自带 DSH，无需先安装 DSH。从 [Releases](https://github.com/IceFireIcer/DS-SuperAgent/releases/latest)
下载对应系统的文件：

| 系统 | 文件 |
|---|---|
| Windows x64 | `DS-SuperAgent-<版本>-win-x64.exe` |
| macOS Apple 芯片 | `DS-SuperAgent-<版本>-mac-arm64.zip` |
| macOS Intel | `DS-SuperAgent-<版本>-mac-x64.zip` |
| Linux x64 | `.AppImage` 或 `.deb` |

如果系统提示应用未签名：Windows 上点 **更多信息** → **仍要运行**；macOS 上打开 **系统设置** →
**隐私与安全性**，点 **仍要打开**。

## 首次启动

1. 选择数据目录，默认是 `~/.ds-superagent`。
2. 打开 **设置** → **模型**，添加服务商和 API Key，再为 Main、Router、Worker 选择模型。
3. 现在就可以和 Main 聊天。要交付任务，先创建项目并选择文件夹；没有项目时 Router 和 Worker 保持空闲。

应用的所有数据都放在自己的目录里，不会写入你个人的 `~/.dsh`，旧版安装留下的数据也保持原样。

## Docker

NAS 和 Linux 服务器部署见 [`docker/README.md`](../docker/README.md)。

## 构建桌面包

打包、运行时准备、环境变量和桌面生命周期说明见 [`app/README.md`](../app/README.md)。源码安装和本地检查见
[开发](development.zh.md)。

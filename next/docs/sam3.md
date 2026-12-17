# SAM 3 照片留言部署指南

Web 和微信小程序共用一个 Node 服务。只在运行服务的电脑安装 Python 和模型。照片由本机服务处理，客户端接收选区预览。视频只支持普通评论，不做目标追踪。

## 1. 拉取代码

安装 Git、Node.js 24 和 64 位 Python 3.13。首次克隆可在 macOS 终端或 Windows PowerShell 中运行以下命令。

```sh
git clone --branch lzx https://github.com/Jinooo123/picklight.git
cd picklight/next
```

合并后可将 `lzx` 换成 `main`。已有仓库的同学在工作区干净时，从仓库根目录运行以下命令。

```sh
git fetch origin
git switch lzx
git pull --ff-only origin lzx
cd next
```

以下命令都在 `next` 目录运行。Git 只提供代码和依赖清单，**权重由安装脚本单独下载**，无需 Git LFS。首次准备需能访问 npm、PyPI 和 Hugging Face。模型下载量约 4 GB，另需为依赖和缓存留出空间。

## 2. 选择服务器平台

### Apple 芯片 Mac

使用 macOS 14 或更高版本、原生 arm64 的 Node 和 Python。两条架构检查都应显示 `arm64`。脚本默认选择 MLX。

```sh
node -p "process.arch"
python3.13 -c "import platform; print(platform.machine())"
npm ci
npm run sam3:setup
npm run dev:sam3
```

MLX 自动拉取 [图像模型](https://huggingface.co/mlx-community/sam3-image) 和 [交互分割权重](https://huggingface.co/MedMLX/sam3-interactive)，默认放在 `~/.cache/medmlx/sam3` 和 `~/.cache/medmlx/sam3-interactive`。如需换盘，在安装和启动前设置相同的 `MEDMLX_ASSET_CACHE`，目录请选在仓库外。

### Windows x64

用 PowerShell 运行。脚本优先尝试 `py -3.13`，默认选择 ONNX Runtime 的 CPU 推理，无需独立显卡。

```powershell
node -p "process.arch"
py -3.13 -c "import struct; print(struct.calcsize('P') * 8)"
npm.cmd ci
npm.cmd run sam3:setup
npm.cmd run dev:sam3
```

两条检查应分别显示 `x64` 和 `64`。若没有 `py` 启动器，使用下方的 `SAM3_PYTHON` 指定解释器。安装脚本通过 osam 拉取 [SAM 3 ONNX 模型](https://huggingface.co/wkentaro/sam3-onnx-models-v0.7.0)，默认缓存在 `%USERPROFILE%\.cache\osam\models\blobs`。

## 3. 确认启用

1. `sam3:setup` 创建或复用 `next/.venv-sam3`，安装平台依赖，准备权重，再用仓库中的校园晚霞照片测试点选和名称查找。看到 `SAM 3 ready` 和非零候选数量后再启动。使用模型时请遵守对应模型页面的许可条款。
2. `dev:sam3` 构建 Web 并启动服务。终端应显示 `SAM 3 离线检查通过`。如果显示 `SAM 3 未启用`，网页仍能打开，普通坐标留言和已保存的选区仍可用。仅访问健康检查接口不能验证模型可用。
3. 访问 [本机网页](http://127.0.0.1:8088/)，登录并打开「校园的晚霞」的「照片留言」。若没有示例作品，可以上传自己的 JPEG 或 PNG。点照片里的物体，首次加载可能较慢。核对轮廓，填写物体名称和正文，保存后应出现对应分组。
4. 微信开发者工具导入 `next/miniprogram`，在「我的回忆 → 服务连接」使用相同的服务地址。换一个账号打开同一张照片，点分组定位并接话，回到 Web 重新打开照片核对条数。手机访问电脑时，按 [运行说明](../README.md#原生微信小程序) 设置局域网地址。

## 4. 后续运行和排错

| 情况 | 操作 |
| --- | --- |
| 正常重启 | 同一系统用户下执行 `npm run dev:sam3`，Windows 用 `npm.cmd run dev:sam3`。服务启动只检查本地权重。 |
| Python 未找到或版本不符 | 创建虚拟环境前，Mac 运行 `export SAM3_PYTHON="$(command -v python3.13)"`，Windows 运行 `$env:SAM3_PYTHON = 'C:\Python313\python.exe'`，路径换成本机实际值。若已有不兼容的 `.venv-sam3`，先停止服务、将该目录移到仓库外备份再重跑安装。 |
| 下载中断或权重缺失 | 检查网络和剩余磁盘，用启动服务的同一系统账号重跑 `sam3:setup`。不要把模型放进 `web/public`、上传目录或 Git。 |
| 端口占用 | 停止同端口的旧服务，或在启动前设置 `PORT` 并同步修改客户端地址。 |
| 不启用分割 | 执行 `npm run build` 和 `npm run dev`。普通启动和现有 Docker 镜像不需要 Python。 |

需要手动切换后端时，安装和启动都要设置相同的 `SAM3_BACKEND`（`mlx` 或 `onnx`）。`SAM3_PREWARM=1` 可提前加载模型。模型文件和虚拟环境都留在本机，发布新代码时请勿提交。

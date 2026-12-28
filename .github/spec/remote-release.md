# 远程触发多平台 Release

通过 `workflow_dispatch` 远程触发（GitHub Actions 页面、`gh workflow run` 或 GitHub REST API）构建 macOS / Linux / Windows 桌面安装包与 CLI 发行包，并按所选模式创建或更新 `ZCode-<version>` GitHub Release 或仅保留 Actions Artifact。

## 定位与关系

- 本工作流（`.github/workflows/remote-release.yml`）是与 `.github/workflows/tag-compile.yml` 分离的独立远程发布工作流，仅监听 `workflow_dispatch`，不监听 `push` tag。
- 复用现有 `pnpm bundle:desktop`、`pnpm build:zcode` 与 `scripts/ci/stage-github-release-assets.sh`，不另起并行打包脚本。
- 不写业务状态，所有者是本 workflow。

## 产品规则

### 输入参数

| 参数            | 类型    | 默认值    | 说明                                                                                                                |
| --------------- | ------- | --------- | ------------------------------------------------------------------------------------------------------------------- |
| `build_macos`   | boolean | `true`    | 在 `macos-26-intel` 上分别构建 `arm64` 和 `x64`，产出 `.dmg` / `.zip`                                               |
| `build_linux`   | boolean | `true`    | 构建 Linux `x64`（`ubuntu-24.04`）/ `arm64`（`ubuntu-24.04-arm`）（`.AppImage` / `.deb` / `.rpm` / `.pkg.tar.zst`） |
| `build_windows` | boolean | `true`    | 构建 Windows `x64` / `arm64`（`windows-2022`，VS 2022，`.exe`）                                                     |
| `build_cli`     | boolean | `true`    | 在 `ubuntu-24.04` 构建 CLI 发行包（`ZCode-<version>-cli.tar.gz`、`ZCode-<version>-cli.sha256.txt`）                 |
| `release_mode`  | choice  | `publish` | `publish` / `draft` / `prerelease` / `none`                                                                         |

- `release_mode`：
  - `publish`：创建或更新正式 GitHub Release（`--draft=false --prerelease=false`）。
  - `draft`：创建或更新草稿 GitHub Release（`--draft=true --prerelease=false`）。
  - `prerelease`：创建或更新预发布 GitHub Release（`--draft=false --prerelease=true`）。
  - `none`：仅构建并上传 Actions Artifact，跳过 GitHub Release 发布。

### 版本、标签与 URL

- 版本固定读取根目录 `package.json` 的 `version`。
- Release tag 固定为 `v<version>`，Release 标题固定为 `ZCode-<version>`，附件均以 `ZCode-` 开头。
- CLI 构建的 `--base-url` 必须使用解析出的 `v<version>`（`https://github.com/<repo>/releases/download/v<version>/`），不得使用 `github.ref_name`（避免从 `main` 分支触发时写入 `.../releases/download/main/`）。

### 调度、校验与权限

- `resolve` job 校验至少勾选一个构建目标（`build_macos` / `build_linux` / `build_windows` / `build_cli`），全为 `false` 时立即失败。
- `desktop` job 仅在至少勾选一个桌面平台（`has_desktop == 'true'`）时运行，动态矩阵 `fail-fast: false`；`cli` job 仅在 `build_cli == 'true'`（`has_cli == 'true'`）时运行。
- 与 [Tag 编译](tag-compile.md) 使用相同的 runner、打包 Shell 和依赖安装规则。Windows 使用系统 Windows PowerShell 和系统归档工具。桌面与 CLI 都冻结 lockfile，串行执行依赖补丁和构建脚本，平台任务仍并行执行。
- 固定 `ZCODE_ENV=production`，默认不签名、不公证（`CSC_IDENTITY_AUTO_DISCOVERY=false`、`ZCODE_ENABLE_MAC_SIGN=0`）。
- `release` job 仅在 `release_mode != 'none'`、`resolve` 成功、`desktop` 与 `cli` 均未 `failure` / `cancelled` 且至少一个构建 job 为 `success` 时运行（兼容未勾选 job 为 `skipped`）。
- 更新已有 `v<version>` Release 时，先执行 `gh release upload "${tag}" "${files[@]}" --clobber` 上传本次构建的 `ZCode-*` 附件（保留未重建平台的既有附件），再执行 `gh release edit` 更新标题与 draft/prerelease 状态（避免启用 Immutable Releases 时提前发布导致无法上传附件）。
- 不存在 `v<version>` Release 时，执行 `gh release create "${tag}" "${files[@]}" --title "${title}" --generate-notes --target "${SHA}"`，并按模式附加 `--draft` 或 `--prerelease`。
- 最小权限：workflow 顶层声明 `permissions: contents: read`，仅 `release` job 声明 `permissions: contents: write`。并发组为 `remote-release-${{ github.ref }}`，`cancel-in-progress: false`。

## 验收

1. 默认参数远程触发：构建 macOS / Linux / Windows 共 6 个桌面目标与 CLI，创建或更新 `ZCode-<version>` GitHub Release。
2. 仅勾选部分平台（如仅 macOS，或仅 Windows + Linux）：只运行对应平台 job，跳过未选 job，全绿后正常创建或增量更新 Release 附件。
3. 仅勾选 CLI：跳过 `desktop` job，不触发空矩阵错误；`cli` 使用 `v<version>` 作为 `--base-url` 并正常发布。
4. `release_mode` 为 `draft` / `prerelease` / `none` 时，分别产出草稿、预发布或仅保留 Actions Artifact。
5. 四个构建目标全部为 `false` 时，`resolve` job 报错退出。
6. 用 `node --test scripts/test/release-workflows.test.mjs` 核对默认矩阵、按平台筛选和两个工作流的依赖安装参数。
7. 在 Intel 主机交叉构建的 arm64 包必须通过 [Tag 编译](tag-compile.md) 中的架构校验，失败时禁止上传。

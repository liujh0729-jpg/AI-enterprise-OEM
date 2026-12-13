# 客户端指纹内核

AWBotDSH 的可分发性客户端必须内置可用的指纹 Chromium 内核，用户安装后无需先导入内核。内核二进制不进入 Git；构建者从仓库外的目录提供输入。

## 构建输入

设置绝对路径环境变量 `AWBOTDSH_PACKAGE_KERNEL_DIR`，指向仓库外的自包含指纹 Chromium 目录。相对路径、不存在的目录、位于本仓库或 `awbotdsh-client/` 内的目录都会拒绝。目录必须满足：

- Windows 恰好包含一个 `chrome.exe`、`chromium.exe` 或 `thorium.exe`，且必须是 x64 PE32+ 可执行文件：拒绝 DLL、越界区段和不在可执行区段内的入口点；macOS 恰好包含一个 `chrome`、`chromium` 或 `Chromium`，具有执行权限，thin Mach-O 的 CPU 架构必须匹配目标，universal Mach-O 必须包含目标架构的有效可执行切片。
- PE 校验区段文件范围及入口点所属的文件后端可执行区段；Mach-O 校验 segment/section 范围、load command 数量与边界，以及 `LC_MAIN` 或受支持线程状态指向文件后端代码 section 的有效入口点。Mach-O section 的地址和文件偏移都必须落在所属 segment 内。只有可执行文件头或无法定位入口点的文件会被拒绝。
- 恰好包含一个非空 `LICENSE.ungoogled-chromium.txt`。
- 目录名、可执行文件的父目录名或同目录 `<版本>.manifest` 文件名中，有且只有一个四位 Chromium 版本号，例如 `150.0.7871.186`。
- 符号链接必须使用相对目标，并经文件系统 `realpath` 解析后仍位于内核目录内；中间目录符号链接加 `..` 不能绕过 containment，内核不得依赖仓库外的运行时文件。staging 路径本身及其祖先不得是损坏的符号链接。

打包脚本会校验输入并复制到 `.desktop-build/targets/<target>/kernels/<版本>/`，保留运行时使用的版本目录布局，同时在暂存根目录写入 `AWBOTDSH_KERNEL.json` 身份清单。复制后会再次比较输入与暂存内核的完整文件树；`resources/kernels/` 只保留本说明，真实内核由构建输入提供。

校验完成后，脚本在暂存目录旁写入 `.desktop-build/targets/<target>/fingerprint-kernel-input.json`，作为 `afterPack` 与 `afterSign` 的输入基线。文件分别记录外部 `input` 与完整暂存 `staged` 描述：两者的版本、可执行文件和许可证摘要必须一致，但可执行文件与许可证路径以及完整目录摘要按各自目录布局独立计算。后续校验不会把被修改的当前暂存目录重新采纳为可信基线。

## 随包校验

所有生成客户端产物的模式都要求内核，包括签名、未签名、`--dir` 和跳过公证的调试产物。`--prepare-only` 只准备运行时，不生成客户端，因此不要求内核；`--check` 会校验内核输入，但不执行签名或公证。

Electron Builder 无条件把目标目录映射到安装后的 `resources/kernels/`。`afterPack` 会再次校验可执行文件、上游许可证、身份清单及完整文件树摘要。输入缺失、平台 executable 缺失、许可证缺失或为空、产物漏带或内容变化，都会终止打包。

正式打包完成记录包含内核版本、可执行文件 SHA-256、许可证 SHA-256 和完整目录 SHA-256。未签名构建在 `afterPack` 写入；签名构建在 `afterSign` 重新检查完整文件树后写入。Windows 自定义签名前会再次执行未签名随包校验，阻止 `afterPack` 之后、签名之前发生的内核树变化。签名只允许改变已经验证的代码文件：Windows 放行签名器确认签名的 AMD64 PE32+ 文件，且内核已有签名必须匹配发布证书并带时间戳；macOS 只放行完整解析通过的目标架构 Mach-O/universal 代码，并要求发布签名验证回调确认严格签名、Developer ID Application 身份、Team ID、安全时间戳与 hardened runtime。回调收到实际路径、SHA-256 与被检查字节，返回后再次哈希，文件在验签期间变化也会拒绝。许可证、`AWBOTDSH_KERNEL.json`、非代码资源、符号链接、权限和文件清单必须保持一致。身份清单保留签名前主可执行文件摘要；完成记录使用签名后文件树的实际摘要。

上传、保留产物的灰度 rollout 与官网固定安装包发布前，会把批准的最终 EXE、DMG 或 ZIP 冻结到私有临时副本，再从该副本实际提取 `resources/kernels/`，逐字段比对完成记录，并验证可执行文件、许可证和完整目录。提取前后对同一冻结副本重算大小与 SHA-512；冻结副本在校验期间变化、内核树缺失或重复均拒绝发布，验证失败也会清理临时目录。归档清单最多接受 20 万个条目和 8 GiB 声明展开字节，解压后的树同样受限；ZIP 条目清单会拒绝大小写不敏感的重复路径，Windows 与 macOS 归档校验都会拒绝绝对路径、父目录跳转、链接和不安全名称。DMG 复制完成后必须成功卸载，卸载失败不能当作验证通过。

macOS 直接上传计划分别验证 ZIP 与 DMG 中的内核，并要求两者身份一致。官网上传还会在实际读取上传凭证前，通过原平台工具验证 Windows Authenticode 或 macOS 签名与公证，不再只信任清单中的 `signed` / `notarized` 标签。缺失或格式错误的完成记录不能用于发布。

## 运行与授权

客户端优先使用安装目录内的内核。用户仍可在「设置 → 浏览器设置 → 内核与运行」导入其他内核或指定目录，作为替换方案。

`LICENSE.ungoogled-chromium.txt` 只证明 fingerprint-chromium 上游许可证随包分发。Chromium 各组件的许可证清单尚未完整核验；正式分发前必须单独完成授权与 NOTICE 审核，不能把该文件当作完整合规证明。

# TODO

## 目标

实现一个轻量的 Vite 插件，能力聚焦在本地 SVG 图标生成，不依赖 UnoCSS，但尽量保持与 UnoCSS 类似的扫描与增量更新性能特征。

## 计划

- [ ] 优化内容指纹实现
  - 选择更合适的轻量 hash 方案；
  - 保持热路径低开销并降低误判概率。
- [ ] 补充测试与验证脚本注释
  - 为 `test/core.test.ts` 补充场景说明；
  - 为 `scripts/verify-demo.mjs` 补充验证目的说明。
- [x] 重构并发与缓存层
  - 为文件系统 collection 增加 `refreshPromise` 与原子替换；
  - 为图标加载增加 in-flight 去重，避免并发重复读取。
- [x] 重构源码扫描与 usage 索引
  - 用轻量指纹替代 `fs.stat()`；
  - 增量维护 usage 索引，避免每次全量合并 `sourceRecords`。
- [x] 优化热更新路径
  - 去掉 SVG 变更时的 `full-reload`；
  - 改为失效并重载虚拟 CSS 模块。
- [x] 优化低优先级重复计算
  - 避免重复 `cleanupSvg`；
  - 缓存目录与自动 safelist 排序结果。
- [x] 复核 CSS 输出结构
  - 评估 `--svg-icon-size` 是否应下沉为全局基础规则；
  - 评估 `mask` / `-webkit-mask` / `background-color` 是否应通过变量复用。
- [x] 对齐 UnoCSS 行为与设计取舍
  - 核对当前实现和 `preset-icons` 在尺寸、mask、体积上的差异；
  - 明确哪些地方是优化，哪些地方是能力边界。
- [x] 对齐 UnoCSS 风格 API
  - 支持 `prefix`、`collections`、`FileSystemIconLoader`、`addCurrentFill`、`extraProperties`、`scale`、`mode`。
- [x] 重写图标匹配与 CSS 生成
  - 支持 `<prefix><collection>-<icon>` 与 `<prefix><collection>:<icon>`；
  - 输出更接近 UnoCSS 的 `--un-icon` / `mask-size` / `background-size` 结构。
- [x] 进行最小代码优化
  - 在不破坏已有功能的前提下减少重复 CSS；
  - 补充必要注释。
- [x] 重新验收需求
  - 逐条核对最初要求是否完整满足；
  - 运行自动验证并更新审查结果。
- [x] 创建根目录 `demo` 示例项目
  - 使用当前最新 Vite 官方脚手架生成最小示例，不使用过时模板。
- [x] 接入并验证本地插件
  - 在 `demo` 中直接接入当前本地插件源码与虚拟样式入口。
- [x] 覆盖关键场景
  - 验证本地 SVG 正常生成；
  - 验证超过 `10KB` 的 SVG 不注入 CSS 且出现警告；
  - 验证 `safelist` 生效。
- [x] 自动运行与验收
  - 自动执行开发环境与构建环境验证；
  - 检查结果是否满足最初需求。
- [x] 明确插件 API 设计
  - 暂定输出形式、图标命名规则、`safelist`、扫描范围、大小阈值配置。
- [x] 搭建最小插件工程骨架
  - 初始化 `package.json`、源码目录、TypeScript 配置与基础导出。
- [x] 实现本地 SVG 收集与缓存
  - 递归读取本地图标目录，缓存文件内容、大小、更新时间与生成结果。
- [x] 实现类名提取与扫描策略
  - 开发环境按需扫描已被 Vite 加载或变更的源码文本，避免 AST；
  - 生产构建阶段对 `include` 范围做全量扫描；
  - 保留 `safelist` 能力。
- [x] 实现 CSS 生成逻辑
  - 将符合条件的本地 SVG 生成 CSS 规则；
  - 支持配置图标尺寸；
  - 超过阈值（例如 10KB）时不注入 CSS，并输出控制台警告。
- [x] 实现虚拟模块与 HMR 增量更新
  - 提供类似 `virtual:svg-icon.css` 的虚拟样式入口；
  - 文件或图标变化时仅增量更新受影响结果。
- [x] 补充示例与文档
  - 提供最小使用示例；
  - 说明配置项、命名约定、性能策略与限制。
- [x] 验证与自查
  - 做最小化本地验证；
  - 检查类型错误与明显逻辑问题。

## 待确认设计

- [x] 图标类名前缀默认采用 `svg-icon`，并允许用户自定义。
- [x] 虚拟样式入口使用 `virtual:svg-icon.css`。
- [x] 默认大小阈值按要求设为 `10KB`。
- [x] 默认尺寸仅提供单值 `size` 配置。

## 审查

- 修改摘要：已完成并发、缓存与 HMR 路径重构：文件系统 collection 现使用 `refreshPromise` 与原子替换；图标加载增加 in-flight 去重；源码扫描改为轻量内容指纹；usage 改为增量维护；开发环境下新增/删除 SVG 通过重载虚拟 CSS 模块更新，不再依赖 `full-reload`。本轮进一步将内容指纹实现切换为轻量 `FNV-1a 32-bit`，并为测试与验证脚本补充了更详细的场景说明注释。
- 问题或注意事项：当前仍聚焦本地 SVG collections，不处理第三方 iconify 数据集下载；`auto` 模式采用启发式检测多色 SVG，极少数边缘图标仍建议显式使用 `?mask` 或 `?bg`。
- 是否遵循标准工作流程建议：是，已先调研、写计划、等待确认，再逐项实现，并在完成后补充审查结论。
- 其他相关信息：已通过 `npm run verify`；自动校验已覆盖源码检查、单测、构建、dev 虚拟 CSS、`safelist`、超限警告、UnoCSS 风格 class 解析、`auto -> bg` 行为，以及动态图标目录新增/删除自动更新。

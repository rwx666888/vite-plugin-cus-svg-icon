import fs from 'node:fs/promises'
import path from 'node:path'

import { glob } from 'tinyglobby'
import { createFilter, normalizePath } from 'vite'
import type { IndexHtmlTransformContext, Plugin, ResolvedConfig, ViteDevServer } from 'vite'

import {
  createIconRecord,
  extractCollectionSafelistUsages,
  extractIconUsagesFromCode,
  extractIconUsagesFromSafelist,
  generateCss,
  isFileInDirectories,
  resolveOptions,
  resolveIconRenderMode,
  stripQuery,
  type SvgIconPluginOptions,
} from './core'
import type {
  IconMode,
  IconRecord,
  ParsedIconUsage,
  ResolvedSvgIconPluginOptions,
  SourceScanRecord,
} from './types'

interface PluginState {
  config?: ResolvedConfig
  options?: ResolvedSvgIconPluginOptions
  server?: ViteDevServer
  filter?: ReturnType<typeof createFilter>
  iconRecords: Map<string, IconRecord | null>
  iconRecordPromises: Map<string, Promise<IconRecord | null>>
  sourceRecords: Map<string, SourceScanRecord>
  usageOwners: Map<string, Set<string>>
  sourceUsages: Map<string, ParsedIconUsage>
  staticUsages: Map<string, ParsedIconUsage>
  activeUsages: Map<string, ParsedIconUsage>
  warnedOversizeIcons: Set<string>
  buildScanned: boolean
}

/** 创建插件实例，并维护开发态与构建态共享的运行时状态。 */
export function svgIconPlugin(userOptions: SvgIconPluginOptions): Plugin {
  const state: PluginState = {
    iconRecords: new Map(),
    iconRecordPromises: new Map(),
    sourceRecords: new Map(),
    usageOwners: new Map(),
    sourceUsages: new Map(),
    staticUsages: new Map(),
    activeUsages: new Map(),
    warnedOversizeIcons: new Set(),
    buildScanned: false,
  }

  return {
    name: 'vite-plugin-svg-icon',
    enforce: 'pre',

    // 在 Vite 配置最终确定后，统一解析用户配置。
    async configResolved(config) {
      state.config = config
      state.options = await resolveOptions(userOptions, config.root)
      state.filter = createFilter(state.options.contentInclude, state.options.contentExclude)
      syncStaticUsages(state)
    },

    // 在开发模式下为文件系统 collection 注册新增、修改、删除监听。
    configureServer(server) {
      state.server = server
      registerCollectionWatchers(state, server)
    },

    // 将对外暴露的虚拟 CSS id 映射为内部解析 id。
    resolveId(id) {
      if (id === state.options?.virtualModuleId) {
        return state.options.resolvedVirtualModuleId
      }
      return null
    },

    // 根据已扫描源码与 safelist 图标生成当前虚拟 CSS 内容。
    async load(id) {
      if (!state.options || id !== state.options.resolvedVirtualModuleId) {
        return null
      }

      // 构建模式下会一次性扫描完整源码集合，开发模式下则保持增量更新。
      if (state.config?.command === 'build' && !state.buildScanned) {
        await scanAllContentFiles(state)
        state.buildScanned = true
      }

      return getCss(state)
    },

    // 对通过内容过滤器的源码模块做增量扫描。
    async transform(code, id) {
      if (!state.options || !state.filter) return null
      const filePath = cleanFileId(id)
      if (!state.filter(filePath)) return null
      await updateSourceRecord(state, filePath, code)
      return null
    },

    // 扫描 HTML 入口内容，确保只出现在 index.html 中的图标类也能被发现。
    async transformIndexHtml(html, ctx) {
      if (!state.options) return html
      const filePath = getHtmlFilePath(ctx, state.options.root)
      await updateSourceRecord(state, filePath, html)
      return html
    },

    // 开发模式下，当源码文件或本地 SVG 变化时使图标 CSS 缓存失效。
    async handleHotUpdate(ctx) {
      if (!state.options || !state.filter) return

      const filePath = cleanFileId(ctx.file)

      if (filePath.endsWith('.svg') && isCollectionSvgFile(state, filePath)) {
        await invalidateIconCacheByFile(state, filePath)
        return invalidateVirtualCss(state)
      }

      if (!state.filter(filePath)) {
        return
      }

      let code: string
      try {
        code = await ctx.read()
      } catch {
        removeSourceRecord(state, filePath)
        return invalidateVirtualCss(state)
      }
      await updateSourceRecord(state, filePath, code)
      return invalidateVirtualCss(state)
    },
  }
}

/** 在构建模式下扫描所有配置命中的源码文件。 */
async function scanAllContentFiles(state: PluginState): Promise<void> {
  if (!state.options) return

  const files = await glob(state.options.contentInclude, {
    cwd: state.options.root,
    absolute: true,
    ignore: state.options.contentExclude,
  })

  await Promise.all(files.map((file) => scanSourceFile(state, file)))
}

/** 从磁盘读取单个源码文件，并更新其中提取出的图标使用记录。 */
async function scanSourceFile(state: PluginState, filePath: string): Promise<void> {
  try {
    const contents = await fs.readFile(filePath, 'utf8')
    await updateSourceRecord(state, filePath, contents)
  } catch {
    removeSourceRecord(state, filePath)
  }
}

/** 基于源码内容指纹缓存，保存某个源码文件最新提取出的图标使用记录。 */
async function updateSourceRecord(
  state: PluginState,
  filePath: string,
  code: string,
): Promise<void> {
  if (!state.options) return

  const normalizedPath = normalizePath(filePath)
  const fingerprint = createCodeFingerprint(code)
  const cached = state.sourceRecords.get(normalizedPath)
  if (cached && cached.fingerprint === fingerprint) {
    return
  }

  const nextUsages = extractIconUsagesFromCode(code, state.options)
  applySourceUsagesDelta(state, normalizedPath, cached?.usages ?? new Map(), nextUsages)

  // 只保留当前文件最新内容提取出的结果，便于低成本处理 HMR 更新。
  state.sourceRecords.set(normalizedPath, {
    filePath: normalizedPath,
    fingerprint,
    usages: nextUsages,
  })
}

/** 将当前已使用的所有图标类解析为虚拟模块需要输出的 CSS 规则。 */
async function getCss(state: PluginState): Promise<string> {
  if (!state.options) return ''

  const entries: Array<{
    usage: ParsedIconUsage
    icon: IconRecord
    mode: Exclude<IconMode, 'auto'>
  }> = []

  for (const usage of state.activeUsages.values()) {
    const icon = await loadIconRecord(state, usage.collection, usage.icon)
    if (!icon) continue

    if (icon.oversize || !icon.dataUri) {
      warnOversizeIcon(state, usage, icon)
      continue
    }

    entries.push({
      usage,
      icon,
      mode: resolveIconRenderMode(icon.svg, usage.mode),
    })
  }

  return generateCss(entries, state.options)
}

/** 让 Vite 模块图中的虚拟 CSS 模块失效，以触发重新生成。 */
function invalidateVirtualCss(state: PluginState) {
  if (!state.server || !state.options) {
    return
  }

  const module = state.server.moduleGraph.getModuleById(state.options.resolvedVirtualModuleId)
  if (!module) {
    return
  }

  state.server.moduleGraph.invalidateModule(module)
  return [module]
}

/** 将 Vite 模块 id 规范化为不带 query/hash 的普通文件路径。 */
function cleanFileId(id: string): string {
  return normalizePath(stripQuery(id))
}

/** 返回 transformIndexHtml 阶段应使用的实际 HTML 文件路径。 */
function getHtmlFilePath(ctx: IndexHtmlTransformContext | undefined, root: string): string {
  if (ctx && 'filename' in ctx && typeof ctx.filename === 'string') {
    return normalizePath(ctx.filename)
  }

  return normalizePath(path.join(root, 'index.html'))
}

/** 从已解析的 collection 中加载单个图标，并按 collection/icon 维度做缓存。 */
async function loadIconRecord(
  state: PluginState,
  collection: string,
  icon: string,
): Promise<IconRecord | null> {
  if (!state.options) return null

  const cacheKey = `${collection}:${icon}`
  if (state.iconRecords.has(cacheKey)) {
    return state.iconRecords.get(cacheKey) ?? null
  }
  if (state.iconRecordPromises.has(cacheKey)) {
    return state.iconRecordPromises.get(cacheKey) ?? null
  }

  const loader = state.options.collections.get(collection)
  if (!loader) {
    state.iconRecords.set(cacheKey, null)
    return null
  }

  // 缓存进行中的加载任务，避免并发场景下重复读取同一个 SVG。
  const promise = (async () => {
    const source = await loader.load(icon)
    if (!source) {
      state.iconRecords.set(cacheKey, null)
      return null
    }

    const record = createIconRecord(collection, icon, source, state.options!.maxSvgSize)
    state.iconRecords.set(cacheKey, record)
    return record
  })()

  state.iconRecordPromises.set(cacheKey, promise)

  try {
    return await promise
  } finally {
    state.iconRecordPromises.delete(cacheKey)
  }
}

/** 当 SVG 超过 maxSvgSize 被跳过时，仅输出一次告警。 */
function warnOversizeIcon(state: PluginState, usage: ParsedIconUsage, icon: IconRecord) {
  const warnKey = icon.filePath ?? `${icon.collection}:${icon.icon}`
  if (state.warnedOversizeIcons.has(warnKey)) return

  state.warnedOversizeIcons.add(warnKey)
  state.config?.logger.warn(
    `[vite-plugin-svg-icon] Skipped "${usage.className}" because "${icon.filePath ?? `${icon.collection}:${icon.icon}`}" is larger than ${state.options!.maxSvgSize} bytes.`,
  )
}

/** 刷新文件系统 collection 索引，并清理变化 SVG 对应的旧缓存。 */
async function invalidateIconCacheByFile(state: PluginState, filePath: string) {
  if (!state.options) return

  const normalizedPath = normalizePath(filePath)
  for (const [collectionName, collection] of state.options.collections) {
    if (!collection.fsDir || !collection.fileToIconName) continue
    if (!isFileInDirectories(normalizedPath, [collection.fsDir])) continue

    const previousIconName = collection.fileToIconName.get(normalizedPath)
    await collection.refresh?.()

    if (previousIconName) {
      state.iconRecords.delete(`${collectionName}:${previousIconName}`)
      state.iconRecordPromises.delete(`${collectionName}:${previousIconName}`)
    }

    const nextIconName = collection.fileToIconName.get(normalizedPath)
    if (nextIconName && nextIconName !== previousIconName) {
      state.iconRecords.delete(`${collectionName}:${nextIconName}`)
      state.iconRecordPromises.delete(`${collectionName}:${nextIconName}`)
    }
  }

  syncStaticUsages(state)
}

/** 判断某个文件路径是否属于任一已配置的文件系统图标 collection。 */
function isCollectionSvgFile(state: PluginState, filePath: string): boolean {
  if (!state.options) return false

  const normalizedPath = normalizePath(filePath)
  return [...state.options.collections.values()].some((collection) =>
    Boolean(collection.normalizedFsDir && normalizedPath.startsWith(collection.normalizedFsDir + '/')),
  )
}

/** 注册开发态监听器，使 SVG 的新增、修改、删除都能刷新 collection 输出。 */
function registerCollectionWatchers(state: PluginState, server: ViteDevServer) {
  if (!state.options) return

  const directories = [...state.options.collections.values()]
    .map((collection) => collection.fsDir)
    .filter((dir): dir is string => Boolean(dir))

  if (!directories.length) return

  server.watcher.add(directories)

  const handleCollectionEvent = async (filePath: string) => {
    if (!filePath.endsWith('.svg')) return
    if (!isCollectionSvgFile(state, normalizePath(filePath))) return

    await invalidateIconCacheByFile(state, filePath)
    await reloadVirtualCss(state, server)
  }

  server.watcher.on('add', handleCollectionEvent)
  server.watcher.on('unlink', handleCollectionEvent)
}

/** 根据静态 safelist 与 collection 自动 safelist 重新同步当前活跃图标使用集合。 */
function syncStaticUsages(state: PluginState) {
  if (!state.options) return

  state.staticUsages = new Map([
    ...extractIconUsagesFromSafelist(state.options.safelist, state.options),
    ...extractCollectionSafelistUsages(state.options),
  ])
  rebuildActiveUsages(state)
}

/** 依据静态使用集合与源码使用集合，重建当前活跃的图标使用索引。 */
function rebuildActiveUsages(state: PluginState) {
  state.activeUsages = new Map(state.staticUsages)
  for (const [className, usage] of state.sourceUsages) {
    state.activeUsages.set(className, usage)
  }
}

/** 将单个源码文件的新旧提取结果做差量合并，维护 usage 拥有者与活跃索引。 */
function applySourceUsagesDelta(
  state: PluginState,
  filePath: string,
  previousUsages: Map<string, ParsedIconUsage>,
  nextUsages: Map<string, ParsedIconUsage>,
) {
  for (const [className] of previousUsages) {
    if (nextUsages.has(className)) continue

    const owners = state.usageOwners.get(className)
    owners?.delete(filePath)
    if (owners && owners.size > 0) {
      continue
    }

    state.usageOwners.delete(className)
    state.sourceUsages.delete(className)
    if (!state.staticUsages.has(className)) {
      state.activeUsages.delete(className)
    }
  }

  for (const [className, usage] of nextUsages) {
    let owners = state.usageOwners.get(className)
    if (!owners) {
      owners = new Set()
      state.usageOwners.set(className, owners)
    }

    owners.add(filePath)
    state.sourceUsages.set(className, usage)
    state.activeUsages.set(className, usage)
  }
}

/** 删除源码文件对应的使用记录，并同步释放它贡献的活跃图标引用。 */
function removeSourceRecord(state: PluginState, filePath: string) {
  const normalizedPath = normalizePath(filePath)
  const record = state.sourceRecords.get(normalizedPath)
  if (!record) return

  applySourceUsagesDelta(state, normalizedPath, record.usages, new Map())
  state.sourceRecords.delete(normalizedPath)
}

/** 使用轻量内容指纹判断源码内容是否真的变化，避免热路径上的 stat 调用。 */
function createCodeFingerprint(code: string): string {
  // FNV-1a 32-bit 在实现复杂度、速度和分布稳定性之间比较均衡，
  // 适合作为开发态热路径上的轻量内容指纹。
  let hash = 0x811c9dc5
  for (let index = 0; index < code.length; index += 1) {
    hash ^= code.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }

  return `${code.length}:${hash.toString(36)}`
}

/** 失效并触发虚拟 CSS 模块热更新，避免对整页执行 full reload。 */
async function reloadVirtualCss(state: PluginState, server: ViteDevServer) {
  const modules = invalidateVirtualCss(state)
  const module = modules?.[0]
  if (!module) return
  await server.reloadModule(module)
}

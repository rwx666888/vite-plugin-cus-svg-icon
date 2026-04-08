import path from 'node:path'

import { glob } from 'tinyglobby'
import { FileSystemIconLoader as IconifyFileSystemIconLoader } from '@iconify/utils/lib/loader/node-loaders'
import { svgToData as iconifySvgToData } from '@iconify/utils/lib/svg/url'

import type {
  CustomIconLoader,
  IconCollection,
  FileSystemCollectionConfig,
  IconTransform,
  IconMode,
  IconRecord,
  LoadedIconSource,
  ParsedIconUsage,
  ResolvedCollection,
  ResolvedSvgIconPluginOptions,
  SvgIconPluginOptions,
} from './types'

const DEFAULT_CONTENT_INCLUDE = ['**/*.{html,js,ts,jsx,tsx,vue,md,mdx,astro,svelte}']
const DEFAULT_CONTENT_EXCLUDE = [
  '**/node_modules/**',
  '**/.git/**',
  '**/dist/**',
  '**/*.svg',
  '**/*.{png,jpg,jpeg,gif,webp,avif,ico,woff,woff2,ttf,eot,mp4,mp3,pdf,zip}',
]

const SVG_MODE_SUFFIX = /(?:\?(mask|bg|auto))$/
const TOKEN_MATCHER = /[A-Za-z0-9_:?-]+/g

/** 解析并规范化插件配置，包括 collections 与各项默认值。 */
export async function resolveOptions(
  options: SvgIconPluginOptions,
  root: string,
): Promise<ResolvedSvgIconPluginOptions> {
  const prefixes = toArray(options.prefix ?? 'i-')
    .map((prefix) => prefix.trim())
    .filter(Boolean)

  const collections = new Map<string, ResolvedCollection>()
  for (const [name, collection] of Object.entries(options.collections)) {
    collections.set(name, await resolveCollection(name, collection, root))
  }

  return {
    collections,
    prefixes,
    virtualModuleId: options.virtualModuleId?.trim() || 'virtual:svg-icon.css',
    resolvedVirtualModuleId: `\0${options.virtualModuleId?.trim() || 'virtual:svg-icon.css'}`,
    scale: options.scale ?? 1,
    unit: options.unit?.trim() || 'em',
    mode: options.mode ?? 'auto',
    maxSvgSize: options.maxSvgSize ?? 10 * 1024,
    contentInclude: options.contentInclude?.length
      ? options.contentInclude
      : DEFAULT_CONTENT_INCLUDE,
    contentExclude: options.contentExclude?.length
      ? options.contentExclude
      : DEFAULT_CONTENT_EXCLUDE,
    safelist: options.safelist ?? [],
    extraProperties: options.extraProperties ?? {},
    root,
  }
}

/** 二次暴露 Iconify 的文件系统 loader，并附加本插件内部需要的元信息。 */
export function FileSystemIconLoader(
  dir: string,
  transform?: (svg: string) => string | Promise<string>,
): CustomIconLoader {
  const loader = IconifyFileSystemIconLoader(dir, transform) as CustomIconLoader
  loader.__svgIconLoaderMeta = {
    kind: 'fs',
    dir,
    transform,
  }
  return loader
}

/** 当根 svg 尚未声明 fill 时，为其补上 fill="currentColor"。 */
export function addCurrentFill(svg: string): string {
  if (/fill\s*=\s*['"]currentColor['"]/i.test(svg)) {
    return svg
  }

  // 对齐 UnoCSS 本地 collection 的用法，让单色图标默认继承文本颜色。
  return svg.replace(/<svg\b([^>]*)>/i, (match, attrs) => {
    if (/\sfill\s*=/.test(attrs)) {
      return match
    }

    return `<svg${attrs} fill="currentColor">`
  })
}

/** 将相对 svg 文件路径转换为类名匹配阶段使用的规范化图标名。 */
export function normalizeIconName(relativeFilePath: string): string {
  return stripExtension(relativeFilePath)
    .split(/[\\/]+/)
    .map((segment) => segment.trim().replace(/[^a-zA-Z0-9_-]+/g, '-'))
    .filter(Boolean)
    .join('-')
}

/** 将 collection 级别的自动 safelist 扩展为标准图标类使用记录。 */
export function extractCollectionSafelistUsages(
  options: Pick<ResolvedSvgIconPluginOptions, 'collections' | 'prefixes'>,
): Map<string, ParsedIconUsage> {
  const usages = new Map<string, ParsedIconUsage>()
  const prefix = options.prefixes[0]

  for (const [collectionName, collection] of options.collections) {
    if (!collection.autoSafelist || !collection.sortedIconNames) continue

    for (const iconName of collection.sortedIconNames) {
      const className = `${prefix}${collectionName}:${iconName}`
      usages.set(className, {
        className,
        collection: collectionName,
        icon: iconName,
        mode: 'auto',
      })
    }
  }

  return usages
}

/** 直接从任意源码文本中提取图标使用记录，不依赖 AST 解析。 */
export function extractIconUsagesFromCode(
  code: string,
  options: Pick<ResolvedSvgIconPluginOptions, 'prefixes' | 'collections' | 'mode'>,
): Map<string, ParsedIconUsage> {
  const usages = new Map<string, ParsedIconUsage>()
  if (!options.prefixes.some((prefix) => code.includes(prefix))) {
    return usages
  }

  for (const token of code.match(TOKEN_MATCHER) ?? []) {
    const usage = parseIconUsage(token, options)
    if (usage) {
      usages.set(usage.className, usage)
    }
  }

  return usages
}

/** 从配置中的 safelist 条目里提取图标使用记录。 */
export function extractIconUsagesFromSafelist(
  entries: string[],
  options: Pick<ResolvedSvgIconPluginOptions, 'prefixes' | 'collections' | 'mode'>,
): Map<string, ParsedIconUsage> {
  const usages = new Map<string, ParsedIconUsage>()

  for (const entry of entries) {
    const value = entry.trim()
    if (!value) continue

    const usage =
      parseIconUsage(value, options) ||
      parseIconUsage(`${options.prefixes[0]}${value}`, options)

    if (usage) {
      usages.set(usage.className, usage)
    }
  }

  return usages
}

/** 构建规范化的图标记录，供大小判断、mode 决策与 CSS 生成复用。 */
export function createIconRecord(
  collection: string,
  icon: string,
  source: LoadedIconSource,
  maxSvgSize: number,
): IconRecord {
  const cleanedSvg = cleanupSvg(source.svg)
  const size = Buffer.byteLength(cleanedSvg)

  return {
    collection,
    icon,
    filePath: source.filePath,
    svg: cleanedSvg,
    size,
    oversize: size > maxSvgSize,
    dataUri: size > maxSvgSize ? undefined : toSvgDataUri(cleanedSvg),
  }
}

/** 按 mask/bg 渲染模式分组，为已解析的图标使用记录生成 CSS 规则。 */
export function generateCss(
  entries: Array<{ usage: ParsedIconUsage; icon: IconRecord; mode: Exclude<IconMode, 'auto'> }>,
  options: Pick<ResolvedSvgIconPluginOptions, 'scale' | 'unit' | 'extraProperties'>,
): string {
  const maskSelectors: string[] = []
  const bgSelectors: string[] = []
  const variableRules: string[] = []

  for (const entry of entries) {
    const selector = `.${escapeClassName(entry.usage.className)}`
    // 每个类只保存一次 SVG 数据，再由共享规则通过 --svg-c-icon 引用。
    variableRules.push(`${selector}{--svg-c-icon:url("${entry.icon.dataUri}");}`)

    if (entry.mode === 'mask') {
      maskSelectors.push(selector)
    } else {
      bgSelectors.push(selector)
    }
  }

  const rules: string[] = []
  if (maskSelectors.length) {
    rules.push(createSharedRule(maskSelectors, 'mask', options))
  }
  if (bgSelectors.length) {
    rules.push(createSharedRule(bgSelectors, 'bg', options))
  }
  rules.push(...variableRules)

  return rules.join('\n')
}

/** 解析最终渲染模式；当 mode 为 auto 时会自动判断是否应退化为 bg。 */
export function resolveIconRenderMode(svg: string, mode: IconMode): Exclude<IconMode, 'auto'> {
  if (mode !== 'auto') {
    return mode
  }

  // 多色或带渐变的 SVG 使用背景图模式更安全，避免 mask 丢失颜色信息。
  if (hasComplexPaint(svg)) {
    return 'bg'
  }

  return 'mask'
}

/** 判断文件路径是否位于给定目录集合中的任意目录下。 */
export function isFileInDirectories(filePath: string, directories: string[]): boolean {
  const normalizedFile = normalizeSlashes(path.resolve(filePath))
  return directories.some((dir) => normalizedFile.startsWith(normalizeSlashes(path.resolve(dir)) + '/'))
}

/** 使用 Iconify 的序列化器将 SVG 转为优化过的 data URL。 */
export function toSvgDataUri(svg: string): string {
  // 直接复用 Iconify 的优化实现，使输出更接近其生态行为。
  return iconifySvgToData(svg)
}

/** 将 Windows 路径统一转换为斜杠形式，便于内部稳定比较。 */
export function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, '/')
}

/** 去掉 Vite 模块 id 上附带的 query 与 hash 后缀。 */
export function stripQuery(id: string): string {
  return id.replace(/[?#].*$/, '')
}

/** 将单个 token 解析为具体的图标使用记录，兼容连接符与冒号两种写法。 */
function parseIconUsage(
  token: string,
  options: Pick<ResolvedSvgIconPluginOptions, 'prefixes' | 'collections' | 'mode'>,
): ParsedIconUsage | null {
  const className = token.trim()
  if (!className) return null

  const collectionNames = [...options.collections.keys()].sort((left, right) => right.length - left.length)
  const candidates = [className, ...getVariantCandidates(className)]

  for (const candidate of candidates) {
    let requestedMode: IconMode = options.mode
    let baseName = candidate
    const modeMatch = baseName.match(SVG_MODE_SUFFIX)
    if (modeMatch?.[1]) {
      requestedMode = modeMatch[1] as IconMode
      baseName = baseName.slice(0, -modeMatch[0].length)
    }

    for (const prefix of options.prefixes) {
      if (!baseName.startsWith(prefix)) continue
      const rest = baseName.slice(prefix.length)

      for (const collection of collectionNames) {
        if (rest.startsWith(`${collection}:`)) {
          const icon = rest.slice(collection.length + 1)
          if (icon) {
            return { className: candidate, collection, icon, mode: requestedMode }
          }
        }

        if (rest.startsWith(`${collection}-`)) {
          const icon = rest.slice(collection.length + 1)
          if (icon) {
            return { className: candidate, collection, icon, mode: requestedMode }
          }
        }
      }
    }
  }

  return null
}

/** 将任意支持的 collection 输入形式统一解析为内部 loader 抽象。 */
async function resolveCollection(
  name: string,
  collection: IconCollection,
  root: string,
): Promise<ResolvedCollection> {
  if (isFileSystemCollectionConfig(collection)) {
    const transform = composeTransforms(
      collection.autoFillCurrentColor === false ? undefined : addCurrentFill,
      collection.transform ?? collection.fn,
    )

    return resolveFileSystemCollection(
      name,
      collection.path,
      root,
      transform,
      collection.safelist ?? false,
    )
  }

  if (typeof collection === 'function' && collection.__svgIconLoaderMeta?.kind === 'fs') {
    return resolveFileSystemCollection(
      name,
      collection.__svgIconLoaderMeta.dir,
      root,
      collection.__svgIconLoaderMeta.transform,
      false,
      collection,
    )
  }

  if (typeof collection === 'function') {
    return {
      name,
      load: async (iconName) => {
        const svg = await collection(iconName)
        return svg ? { svg } : null
      },
    }
  }

  return {
    name,
    load: async (iconName) => {
      const source = collection[iconName]
      if (!source) return null
      return {
        svg: typeof source === 'function' ? await source() : source,
      }
    },
  }
}

/** 构建可刷新的文件系统 collection 索引，并委托 Iconify loader 读取 SVG。 */
async function resolveFileSystemCollection(
  name: string,
  dir: string,
  root: string,
  transform?: (svg: string) => string | Promise<string>,
  autoSafelist = false,
  loader = FileSystemIconLoader(path.resolve(root, dir), transform),
): Promise<ResolvedCollection> {
  const fsDir = path.resolve(root, dir)
  let iconToFile = new Map<string, string>()
  let refreshPromise: Promise<void> | null = null

  const collection: ResolvedCollection = {
    name,
    autoSafelist,
    fsDir,
    normalizedFsDir: normalizeSlashes(fsDir),
    fileToIconName: new Map(),
    sortedIconNames: [],
    refresh: async () => {
      if (refreshPromise) {
        return refreshPromise
      }

      refreshPromise = (async () => {
        const files = await glob('**/*.svg', {
          cwd: fsDir,
          absolute: true,
        })

        const nextIconToFile = new Map<string, string>()
        const nextFileToIconName = new Map<string, string>()

        for (const file of files) {
          const relativeFilePath = normalizeSlashes(path.relative(fsDir, file))
          const iconName = normalizeIconName(relativeFilePath)
          nextIconToFile.set(iconName, file)
          nextFileToIconName.set(normalizeSlashes(path.resolve(file)), iconName)
        }

        iconToFile = nextIconToFile
        collection.fileToIconName = nextFileToIconName
        collection.sortedIconNames = [...nextIconToFile.keys()].sort()
      })().finally(() => {
        refreshPromise = null
      })

      return refreshPromise
    },
    load: async (iconName) => {
      let filePath = iconToFile.get(iconName)
      if (!filePath) {
        await collection.refresh?.()
        filePath = iconToFile.get(iconName)
      }
      if (!filePath) return null
      const svg = await loader(iconName)
      if (!svg) return null
      return {
        svg,
        filePath: normalizeSlashes(path.resolve(filePath)),
      }
    },
  }

  await collection.refresh?.()
  return collection
}

/** 在 mode 判断与 data-url 序列化前，对 SVG 做轻量清理。 */
function cleanupSvg(svg: string): string {
  return svg
    .replace(/<\?xml[\s\S]*?\?>/g, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\r?\n|\r/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/** 为 mask 模式或 bg 模式的选择器生成共享 CSS 规则。 */
function createSharedRule(
  selectors: string[],
  mode: Exclude<IconMode, 'auto'>,
  options: Pick<ResolvedSvgIconPluginOptions, 'scale' | 'unit' | 'extraProperties'>,
): string {
  const size = `${formatScale(options.scale)}${options.unit}`
  const declarations =
    mode === 'mask'
      ? [
        '-webkit-mask:var(--svg-c-icon) no-repeat;',
        'mask:var(--svg-c-icon) no-repeat;',
        '-webkit-mask-size:100% 100%;',
        'mask-size:100% 100%;',
        'background-color:currentColor;',
        'color:inherit;',
        `width:${size};`,
        `height:${size};`,
      ]
      : [
        'background:var(--svg-c-icon) no-repeat;',
        'background-size:100% 100%;',
        'background-color:transparent;',
        'color:inherit;',
        `width:${size};`,
        `height:${size};`,
      ]

  for (const [property, value] of Object.entries(options.extraProperties)) {
    declarations.push(`${property}:${value};`)
  }

  return `${selectors.join(',')}{${declarations.join('')}}`
}

/** 判断 SVG 是否包含多色或复杂着色，从而应使用 bg 模式。 */
function hasComplexPaint(svg: string): boolean {
  if (/<(linearGradient|radialGradient|pattern|image)\b/i.test(svg)) {
    return true
  }

  const values = new Set<string>()
  const attrMatcher = /\b(?:fill|stroke|stop-color|color)\s*=\s*['"]([^'"]+)['"]/gi
  for (const match of svg.matchAll(attrMatcher)) {
    const normalized = normalizePaintValue(match[1])
    if (!normalized) continue
    if (normalized.startsWith('url(')) return true
    values.add(normalized)
  }

  const styleMatcher = /\b(?:fill|stroke|stop-color|color)\s*:\s*([^;"]+)/gi
  for (const match of svg.matchAll(styleMatcher)) {
    const normalized = normalizePaintValue(match[1])
    if (!normalized) continue
    if (normalized.startsWith('url(')) return true
    values.add(normalized)
  }

  return values.size > 1
}

/** 规范化颜色值，便于 auto 模式稳定比较着色特征。 */
function normalizePaintValue(value: string): string | null {
  const normalized = value.trim().replace(/\s+/g, '').toLowerCase()
  if (!normalized) return null
  if (['none', 'currentcolor', 'inherit', 'transparent', 'context-fill', 'context-stroke'].includes(normalized)) {
    return null
  }
  return normalized
}

/** 对生成的 CSS 选择器做转义，避免特殊字符影响解析。 */
function escapeClassName(value: string): string {
  return value.replace(/([^a-zA-Z0-9_-])/g, '\\$1')
}

/** 移除文件路径中的最后一个扩展名。 */
function stripExtension(filePath: string): string {
  return filePath.replace(/\.[^.]+$/, '')
}

/** 将单值或数组统一规范为数组。 */
function toArray<T>(value: T | T[]): T[] {
  return Array.isArray(value) ? value : [value]
}

/** 将 scale 数值格式化为更紧凑、适合 CSS 输出的字符串。 */
function formatScale(scale: number): string {
  const text = String(scale)
  return text.endsWith('.0') ? text.slice(0, -2) : text
}

/** 返回去掉变体前缀后的候选值，便于解析 hover:i-svg:home 这类类名。 */
function getVariantCandidates(token: string): string[] {
  const indices: number[] = []
  for (let index = token.indexOf(':'); index !== -1; index = token.indexOf(':', index + 1)) {
    indices.push(index)
  }

  return indices.map((index) => token.slice(index + 1))
}

/** 将两个可选的 SVG transform 组合为一条串行处理管线。 */
function composeTransforms(
  first?: IconTransform,
  second?: IconTransform,
): IconTransform | undefined {
  if (!first) return second
  if (!second) return first

  return async (svg) => second(await first(svg))
}

/** 判断当前输入是否为本地文件系统 collection 的对象简写形式。 */
function isFileSystemCollectionConfig(value: IconCollection): value is FileSystemCollectionConfig {
  return typeof value === 'object' && value !== null && 'path' in value
}

export type { IconMode, SvgIconPluginOptions } from './types'

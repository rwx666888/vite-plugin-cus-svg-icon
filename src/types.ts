export type Awaitable<T> = T | Promise<T>

export type IconMode = 'mask' | 'bg' | 'auto'

export type IconTransform = (svg: string) => Awaitable<string>

export type IconSource = string | (() => Awaitable<string>)

export type InlineIconCollection = Record<string, IconSource>

export interface FileSystemCollectionConfig {
  path: string
  fn?: IconTransform
  transform?: IconTransform
  autoFillCurrentColor?: boolean
  safelist?: boolean
}

export interface FileSystemIconLoaderMeta {
  kind: 'fs'
  dir: string
  transform?: IconTransform
}

export interface CustomIconLoader {
  (iconName: string): Awaitable<string | undefined>
  __svgIconLoaderMeta?: FileSystemIconLoaderMeta
}

export type IconCollection = InlineIconCollection | CustomIconLoader | FileSystemCollectionConfig

export interface SvgIconPluginOptions {
  collections: Record<string, IconCollection>
  prefix?: string | string[]
  virtualModuleId?: string
  scale?: number
  unit?: string
  mode?: IconMode
  maxSvgSize?: number
  contentInclude?: string[]
  contentExclude?: string[]
  safelist?: string[]
  extraProperties?: Record<string, string>
}

export interface ResolvedCollection {
  name: string
  load: (iconName: string) => Promise<LoadedIconSource | null>
  refresh?: () => Promise<void>
  autoSafelist?: boolean
  fsDir?: string
  normalizedFsDir?: string
  fileToIconName?: Map<string, string>
  sortedIconNames?: string[]
}

export interface ResolvedSvgIconPluginOptions {
  collections: Map<string, ResolvedCollection>
  prefixes: string[]
  virtualModuleId: string
  resolvedVirtualModuleId: string
  scale: number
  unit: string
  mode: IconMode
  maxSvgSize: number
  contentInclude: string[]
  contentExclude: string[]
  safelist: string[]
  extraProperties: Record<string, string>
  root: string
}

export interface ParsedIconUsage {
  className: string
  collection: string
  icon: string
  mode: IconMode
}

export interface LoadedIconSource {
  svg: string
  filePath?: string
}

export interface IconRecord {
  collection: string
  icon: string
  filePath?: string
  svg: string
  size: number
  oversize: boolean
  dataUri?: string
}

export interface SourceScanRecord {
  filePath: string
  fingerprint: string
  usages: Map<string, ParsedIconUsage>
}

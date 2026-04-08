import { describe, expect, it } from 'vitest'

import {
  extractIconUsagesFromCode,
  extractIconUsagesFromSafelist,
  generateCss,
  resolveIconRenderMode,
  resolveOptions,
} from '../src/core'
import type { IconRecord, ParsedIconUsage } from '../src/types'

/**
 * 这组测试聚焦于纯函数层的核心能力，目的有两个：
 * 1. 确认类名提取、配置解析、CSS 生成等基础逻辑在重构后仍保持稳定；
 * 2. 在不依赖真实 Vite 运行时的前提下，尽早发现语法解析、模式判断和输出格式的回归。
 */
describe('extractIconUsagesFromCode', () => {
  it('extracts icon usages with prefixes, collections and variants', async () => {
    // 场景：源码里同时存在普通图标类和带变体/查询参数的图标类。
    // 目的：确认纯文本扫描既能识别基础类名，也能识别 `hover:`、`?bg` 这类 UnoCSS 风格用法。
    const options = await resolveOptions(
      {
        collections: {
          svg: {
            home: '<svg />',
          },
          svgDy: {
            bell: '<svg />',
          },
        },
      },
      process.cwd(),
    )

    const code = `
      const cls = 'btn i-svg-home hover:i-svgDy-bell?bg'
      // i-svg-home is also collected
    `

    expect([...extractIconUsagesFromCode(code, options).keys()]).toEqual([
      'i-svg-home',
      'i-svgDy-bell?bg',
    ])
  })
})

describe('extractIconUsagesFromSafelist', () => {
  it('supports full class names and prefixed shortcuts', async () => {
    // 场景：用户在 safelist 中既可能写完整类名，也可能写省略前缀后的简写。
    // 目的：确认 safelist 入口对两种写法都能兼容，避免构建时误丢图标。
    const options = await resolveOptions(
      {
        collections: {
          svg: {
            home: '<svg />',
          },
        },
      },
      process.cwd(),
    )

    expect([...extractIconUsagesFromSafelist(['i-svg-home', 'svg-home'], options).keys()]).toEqual([
      'i-svg-home',
    ])
  })
})

describe('resolveOptions', () => {
  it('supports file-system collection shorthand with default currentColor fill and safelist flag', async () => {
    // 场景：用户使用 collection 对象简写，而不是显式调用 FileSystemIconLoader。
    // 目的：确认插件会正确解析该写法，并为文件系统 collection 记录自动 safelist 能力。
    const options = await resolveOptions(
      {
        collections: {
          svgDy: {
            path: 'icons-dynamic',
            safelist: true,
          },
        },
      },
      process.cwd(),
    )

    expect(options.collections.get('svgDy')?.autoSafelist).toBe(true)
    expect(options.prefixes).toEqual(['i-'])
  })
})

describe('generateCss', () => {
  it('generates shared mask and bg rules with direct width and height', async () => {
    // 场景：同一个图标分别以 `mask` 和 `bg` 两种模式被消费。
    // 目的：确认生成结果符合当前 CSS 结构设计：
    // - 用 `--svg-c-icon` 承载 data URL
    // - 直接输出 width/height
    // - 同时支持 mask/bg 两类共享规则
    const options = await resolveOptions(
      {
        collections: {
          svg: {
            home: '<svg />',
          },
        },
        scale: 1.25,
        extraProperties: {
          display: 'inline-block',
        },
      },
      process.cwd(),
    )

    const usages: ParsedIconUsage[] = [
      {
        className: 'i-svg-home',
        collection: 'svg',
        icon: 'home',
        mode: 'mask',
      },
      {
        className: 'i-svg-home?bg',
        collection: 'svg',
        icon: 'home',
        mode: 'bg',
      },
    ]

    const icons: IconRecord[] = [
      {
        collection: 'svg',
        icon: 'home',
        svg: '<svg />',
        filePath: '/icons/home.svg',
        size: 10,
        oversize: false,
        dataUri: 'data:image/svg+xml;utf8,test',
      },
    ]

    const css = generateCss(
      [
        { usage: usages[0], icon: icons[0], mode: 'mask' },
        { usage: usages[1], icon: icons[0], mode: 'bg' },
      ],
      options,
    )

    expect(css).toContain('.i-svg-home{-webkit-mask:var(--svg-c-icon) no-repeat;')
    expect(css).toContain('.i-svg-home\\?bg{background:var(--svg-c-icon) no-repeat;')
    expect(css).toContain('--svg-c-icon:url("data:image/svg+xml;utf8,test")')
    expect(css).toContain('width:1.25em;')
    expect(css).toContain('display:inline-block;')
    expect(css).toContain('background:var(--svg-c-icon) no-repeat;')
  })

  it('resolves multi-color icons to bg mode in auto mode', () => {
    // 场景：auto 模式下分别输入多色 SVG 与单色 currentColor SVG。
    // 目的：确认自动模式的启发式判断没有回归，
    // 多色图标应走 `bg`，单色图标应继续走 `mask`。
    expect(
      resolveIconRenderMode(
        `<svg><circle fill="#38bdf8"/><circle fill="#f97316"/></svg>`,
        'auto',
      ),
    ).toBe('bg')
    expect(
      resolveIconRenderMode(
        `<svg fill="currentColor"><path d="M0 0h1v1z"/></svg>`,
        'auto',
      ),
    ).toBe('mask')
  })
})

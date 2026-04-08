import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'

const rootDir = process.cwd()
const demoDir = path.join(rootDir, 'demo')
const staticIconsDir = path.join(demoDir, 'src', 'icons')
const dynamicIconsDir = path.join(demoDir, 'src', 'icons-dynamic')
const port = 4173
const baseUrl = `http://127.0.0.1:${port}`
const viteBin = path.join(demoDir, 'node_modules', 'vite', 'bin', 'vite.js')

/**
 * 这个脚本验证的是“真实集成链路”，而不是单纯的纯函数行为。
 * 它会同时覆盖：
 * 1. demo 构建产物中是否生成了预期图标 CSS；
 * 2. dev 模式下虚拟 CSS 是否能正确返回；
 * 3. 超限图标是否被跳过且产生告警；
 * 4. 自动 safelist、动态图标新增/删除、已有 SVG 修改后是否都能触发更新。
 */
async function main() {
  await runCommand(process.execPath, [viteBin, 'build'], demoDir, 'demo build')

  const buildCss = await readBuiltCss()
  assert.match(buildCss, /\.i-svg\\:home\b/, 'build CSS 缺少 i-svg:home')
  assert.match(buildCss, /\.i-svgDy\\:safelist-only\b/, 'build CSS 缺少 i-svgDy:safelist-only')
  assert.match(buildCss, /\.i-svgDy\\:rainbow\b/, 'build CSS 缺少 i-svgDy:rainbow')
  assert.match(buildCss, /--svg-c-icon:/, 'build CSS 缺少 --svg-c-icon 变量定义')
  assert.match(buildCss, /width:1\.25em/, 'build CSS 未按 scale 输出 width')
  assert.match(buildCss, /background:var\(--svg-c-icon\) no-repeat/, 'build CSS 未生成 bg 模式规则')
  assert.doesNotMatch(buildCss, /\.i-svg\\:too-large\b/, 'build CSS 不应包含 i-svg:too-large')

  const devServer = startDevServer()

  try {
    await waitForServer(baseUrl, 15_000)

    const mainSource = await fetchText(`${baseUrl}/src/main.ts`)
    assert.match(
      mainSource,
      /\/@id\/__x00__virtual:svg-icon\.css/,
      'dev 模式未注入虚拟 CSS 模块',
    )

    const virtualCss = normalizeVirtualCss(
      await fetchText(`${baseUrl}/@id/__x00__virtual:svg-icon.css`),
    )
    assert.match(virtualCss, /\.i-svg\\:home\b/, 'dev CSS 缺少 i-svg:home')
    assert.match(virtualCss, /\.i-svgDy\\:safelist-only\b/, 'dev CSS 缺少 i-svgDy:safelist-only')
    assert.match(virtualCss, /\.i-svgDy\\:rainbow\b/, 'dev CSS 缺少 i-svgDy:rainbow')
    assert.match(virtualCss, /--svg-c-icon:/, 'dev CSS 缺少 --svg-c-icon 变量定义')
    assert.match(virtualCss, /background:var\(--svg-c-icon\) no-repeat/, 'dev CSS 未生成 bg 模式规则')
    assert.doesNotMatch(virtualCss, /\.i-svg\\:too-large\b/, 'dev CSS 不应包含 i-svg:too-large')

    await verifyExistingIconHotUpdate(virtualCss)
    await verifyDynamicCollectionHotUpdate()

    await delay(300)

    const serverLogs = `${devServer.stdout}\n${devServer.stderr}`
    assert.match(
      serverLogs,
      /Skipped "i-svg:too-large".*larger than 10240 bytes/s,
      'dev 模式未输出超限 SVG 警告',
    )
  } finally {
    await stopDevServer(devServer.child)
  }

  console.log('verify-demo: ok')
}

async function fetchText(url) {
  const response = await fetch(url)
  assert.equal(response.ok, true, `请求失败: ${url}`)
  return response.text()
}

/** 等待 demo 的 dev server 真正可访问，避免在服务尚未启动完成时就进入断言。 */
async function waitForServer(baseUrl, timeoutMs) {
  const startedAt = Date.now()

  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(baseUrl)
      if (response.ok) {
        return
      }
    } catch {
      // server not ready yet
    }

    await delay(250)
  }

  throw new Error(`等待 dev server 超时: ${baseUrl}`)
}

/** 读取 demo 构建产物中的 CSS，用于校验生产构建阶段的图标生成结果。 */
async function readBuiltCss() {
  const assetsDir = path.join(demoDir, 'dist', 'assets')
  const files = await fs.readdir(assetsDir)
  const cssFile = files.find((file) => file.endsWith('.css'))
  assert.ok(cssFile, '未找到 demo 构建产物 CSS 文件')
  return fs.readFile(path.join(assetsDir, cssFile), 'utf8')
}

/**
 * 验证“新增一个动态图标文件后 CSS 出现，删除后 CSS 消失”。
 * 这个场景对应文件系统 collection 的 add/unlink 监听与自动 safelist 能力。
 */
async function verifyDynamicCollectionHotUpdate() {
  const tempIconFile = path.join(dynamicIconsDir, 'live-added.svg')
  const tempClassName = '.i-svgDy\\:live-added'
  const tempSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M12 4v16M4 12h16" stroke="currentColor" stroke-width="2" fill="none"/></svg>`

  try {
    await fs.writeFile(tempIconFile, tempSvg, 'utf8')
    await waitForCssState(tempClassName, true)

    await fs.unlink(tempIconFile)
    await waitForCssState(tempClassName, false)
  } finally {
    await fs.rm(tempIconFile, { force: true })
  }
}

/**
 * 验证“修改一个已存在的 SVG 文件后，虚拟 CSS 会发生变化”。
 * 这个场景对应已有图标资源的更新路径，确保不是只有新增/删除才会触发刷新。
 */
async function verifyExistingIconHotUpdate(previousCss) {
  const targetIconFile = path.join(staticIconsDir, 'home.svg')
  const originalSvg = await fs.readFile(targetIconFile, 'utf8')
  const updatedSvg = originalSvg.replace(
    '</svg>',
    '<path d="M2 2h1v1H2z" fill="currentColor"/></svg>',
  )

  try {
    await fs.writeFile(targetIconFile, updatedSvg, 'utf8')
    await waitForCssChange(previousCss, '.i-svg\\:home')
  } finally {
    await fs.writeFile(targetIconFile, originalSvg, 'utf8')
    await waitForCssState('.i-svg\\:home', true)
  }
}

/** 轮询虚拟 CSS，直到某个选择器出现或消失，用于等待异步 HMR/重载完成。 */
async function waitForCssState(selector, shouldExist, timeoutMs = 10_000) {
  const startedAt = Date.now()

  while (Date.now() - startedAt < timeoutMs) {
    const css = normalizeVirtualCss(
      await fetchText(`${baseUrl}/@id/__x00__virtual:svg-icon.css`),
    )
    const exists = css.includes(selector)
    if (exists === shouldExist) {
      return
    }

    await delay(300)
  }

  throw new Error(`等待动态图标状态超时: ${selector}, shouldExist=${shouldExist}`)
}

/** 轮询虚拟 CSS，直到整体内容发生变化，并且目标选择器仍然存在。 */
async function waitForCssChange(previousCss, selector, timeoutMs = 10_000) {
  const startedAt = Date.now()

  while (Date.now() - startedAt < timeoutMs) {
    const css = normalizeVirtualCss(
      await fetchText(`${baseUrl}/@id/__x00__virtual:svg-icon.css`),
    )
    if (css.includes(selector) && css !== previousCss) {
      return
    }

    await delay(300)
  }

  throw new Error(`等待现有图标 CSS 更新超时: ${selector}`)
}

/** Vite 返回的虚拟 CSS 可能带有转义差异，这里做一次归一化便于稳定断言。 */
function normalizeVirtualCss(source) {
  return source.replace(/\\\\/g, '\\')
}

/** 启动 demo 的 dev server，并缓存 stdout/stderr 供后续断言日志使用。 */
function startDevServer() {
  const child = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', `${port}`], {
    cwd: demoDir,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  let stdout = ''
  let stderr = ''

  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString()
  })

  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString()
  })

  return { child, get stdout() { return stdout }, get stderr() { return stderr } }
}

/** 以短命令形式运行子进程，用于构建 demo 或执行其他一次性命令。 */
function runCommand(command, args, cwd, label) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString()
    })

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString()
    })

    child.on('exit', (code) => {
      if (code === 0) {
        resolve({ stdout, stderr })
        return
      }

      reject(
        new Error(`${label} 失败，退出码 ${code}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`),
      )
    })
  })
}

/** 尝试优雅停止 dev server，必要时再强制结束，避免遗留后台进程。 */
function stopDevServer(child) {
  return new Promise((resolve) => {
    if (child.exitCode !== null) {
      resolve()
      return
    }

    child.once('exit', () => resolve())
    child.kill('SIGTERM')

    setTimeout(() => {
      if (child.exitCode === null) {
        child.kill('SIGKILL')
      }
    }, 2_000)
  })
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})

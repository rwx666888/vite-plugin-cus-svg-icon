import 'virtual:svg-icon.css'
import './style.css'

document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <main class="page">
    <section class="panel">
      <h1>vite-plugin-svg-icon demo</h1>
      <p class="desc">
        这个页面用于验证 UnoCSS 风格的 prefix、collections、scale、mode、safelist 和超限 SVG 过滤。
      </p>
    </section>

    <section class="panel">
      <h2>静态目录图标</h2>
      <div class="row">
        <span class="sample-icon i-svg:home" aria-hidden="true"></span>
        <span>应该生成 CSS：<code>i-svg:home</code></span>
      </div>
    </section>

    <section class="panel">
      <h2>动态目录图标</h2>
      <div class="row">
        <span class="sample-icon i-svgDy:bell" aria-hidden="true"></span>
        <span>来自第二个文件系统 collection：<code>i-svgDy:bell</code></span>
      </div>
    </section>

    <section class="panel">
      <h2>Safelist 图标</h2>
      <div class="row">
        <span id="safelist-preview" class="sample-icon" aria-hidden="true"></span>
        <span>这个类名通过运行时拼接，不会被纯文本扫描直接命中，依赖 <code>safelist</code> 保留。</span>
      </div>
    </section>

    <section class="panel">
      <h2>Auto 背景图模式</h2>
      <div class="row">
        <span class="sample-icon i-svgDy:rainbow" aria-hidden="true"></span>
        <span>多色 SVG 应自动退化为背景图模式，而不是 mask。</span>
      </div>
    </section>

    <section class="panel">
      <h2>超限图标</h2>
      <div class="row">
        <span id="oversize-preview" class="sample-icon i-svg:too-large" aria-hidden="true"></span>
        <span>这个 SVG 超过 10KB，不应生成 CSS，并且终端应输出警告。</span>
      </div>
    </section>
  </main>
`

document.querySelector<HTMLElement>('#safelist-preview')?.classList.add(
  'i' + '-svgDy:safelist-only',
)

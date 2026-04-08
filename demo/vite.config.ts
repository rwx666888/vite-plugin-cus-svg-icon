import { defineConfig } from 'vite'

import { FileSystemIconLoader, addCurrentFill, svgIconPlugin } from '../src'

export default defineConfig({
  plugins: [
    svgIconPlugin({
      collections: {
        svg: FileSystemIconLoader('src/icons', addCurrentFill),
        svgDy: {
          path: 'src/icons-dynamic',
          safelist: true,
        },
      },
      prefix: 'i-',
      scale: 1.25,
      maxSvgSize: 10 * 1024,
      extraProperties: {
        display: 'inline-block',
        'vertical-align': 'middle',
      },
    }),
  ],
})

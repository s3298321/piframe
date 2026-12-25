// piframe.dev: a static site. Everything is decided at build time — docs come
// from ../docs/*.md, extensions from ../extensions/*/package.json, and release
// metadata from GitHub's API (scripts/build-resources.mjs) — so a visitor's
// browser talks to nobody but piframe.dev.
import { resolve } from 'node:path'
import { defineConfig, sharpImageService } from 'astro/config'
import sitemap from '@astrojs/sitemap'

const here = (path) => resolve(import.meta.dirname, path)

export default defineConfig({
  site: process.env.PUBLIC_SITE_URL ?? 'https://piframe.dev',
  output: 'static',
  trailingSlash: 'never',
  build: {
    // /docs/getting-started/index.html, served by the CloudFront function as /docs/getting-started.
    format: 'directory',
    // CloudFront CSP allows no inline style: every stylesheet is an external file.
    inlineStylesheets: 'never'
  },
  // Docs are rendered by src/lib/docs.ts (markdown-it + Prism classes, no inline styles).
  markdown: { syntaxHighlight: false },
  image: {
    service: sharpImageService({
      avif: { quality: 70 },
      webp: { quality: 88, smartSubsample: true }
    })
  },
  integrations: [sitemap({ filter: (page) => !/\/(?:404|docs)\/?$/.test(page) })],
  devToolbar: { enabled: false },
  vite: {
    resolve: {
      alias: {
        '@piframe-ui': here('../packages/piframe-ui/src/styles')
      }
    },
    server: {
      fs: {
        allow: [
          here('.'),
          here('../packages/piframe-ui/src/styles'),
          here('../docs'),
          here('../resources')
        ]
      }
    },
    build: { assetsInlineLimit: 0 }
  }
})

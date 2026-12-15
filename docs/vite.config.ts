import { docsKitRehypePlugins } from '@humanspeak/docs-kit/mdsvex'
import { docsKitVitePlugins } from '@humanspeak/docs-kit/vite'
import adapter from '@sveltejs/adapter-cloudflare'
import { sveltekit } from '@sveltejs/kit/vite'
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte'
import tailwindcss from '@tailwindcss/vite'
import { mdsvex } from 'mdsvex'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHighlighter } from 'shiki'
import { defineConfig } from 'vitest/config'

import rootPkg from '../package.json' with { type: 'json' }
import { writeLlmsPrepend } from '../scripts/llmsPrepend.js'
import { competitors, ours } from './src/lib/compare-data.js'
import { docsConfig } from './src/lib/docs-config.js'

// `llms-prepend.md` is a template (the Svelte peer range comes from
// package.json); render it before the llms plugins read it. Rendering here,
// not in a `buildStart` hook, because Rollup runs `buildStart` in parallel.
const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const llmsPrependTemplate = fileURLToPath(new URL('llms-prepend.md', import.meta.url))
const llmsPrependInputs = [llmsPrependTemplate, join(repoRoot, 'package.json')]
const llmsPrependOutput = '.generated/llms-prepend.md'
const renderLlmsPrepend = () =>
    writeLlmsPrepend(
        llmsPrependTemplate,
        fileURLToPath(new URL(llmsPrependOutput, import.meta.url)),
        repoRoot
    )
renderLlmsPrepend()

// Create highlighter instance
const highlighter = await createHighlighter({
    themes: ['github-light', 'one-dark-pro'],
    langs: ['javascript', 'typescript', 'svelte', 'html', 'css', 'json', 'bash', 'shell']
})

export default defineConfig({
    // docs-kit Vite plugins, all running on `buildStart` and watching via
    // Vite's own file watcher (no chokidar process, no consumer scripts):
    //   * `sitemapManifestPlugin` scans `src/routes/**/+page.{svelte,svx,md}`
    //     and writes `src/lib/sitemap-manifest.json` (input to sitemap.xml).
    //   * `demoManifestPlugin`    scans `src/lib/examples/<...>/demos/*.svelte`
    //     and writes pre-highlighted source into `src/lib/demo-manifest.json`.
    //   * `docMirrorsPlugin`      scans `src/routes/docs/**/+page.svx` and
    //     writes LLM-readable Markdown to `static/docs/<slug>.md` (Tailwind /
    //     shadcn / Astro use the same pattern for ChatGPT/Perplexity citations).
    //   * `llmsPlugin` + `llmsFullPlugin` — emit /llms.txt (compact index) and
    //     /llms-full.txt (concatenated dump) from the doc mirrors above.
    //     Order matters: both must register AFTER `docMirrorsPlugin` so
    //     their buildStart reads freshly-written `.md` files.
    //   * `socialCardsPlugin` renders the OG/Twitter PNGs on `buildStart`
    //     (replaces the old standalone `scripts/generate-social-cards.ts`),
    //     including a per-competitor card for every `/compare/<slug>` page.
    plugins: [
        {
            name: 'docs-watcher-listener-budget',
            configureServer(server) {
                // Each docs-kit plugin watches its own inputs through Vite's shared watcher.
                server.watcher.setMaxListeners(20)
            }
        },
        {
            name: 'llms-prepend-template',
            configureServer(server) {
                // Re-render on template or package.json edits; llmsPlugin watches the output.
                server.watcher.add(llmsPrependInputs)
                server.watcher.on('change', (file) => {
                    if (llmsPrependInputs.includes(file)) renderLlmsPrepend()
                })
            }
        },
        ...docsKitVitePlugins({
            config: docsConfig,
            comparisons: {
                ours,
                competitors,
                priority: ['vs-tanstack-table', 'vs-svelte-table', 'vs-vincjo-datatables']
            },
            sitemap: {
                extraPages: competitors.map((competitor) => ({
                    route: `/compare/${competitor.slug}`,
                    source: 'src/lib/compare-data.ts'
                }))
            },
            exampleMirrors: {
                sourceBaseUrl: `https://github.com/${docsConfig.repo}/blob/main/docs`
            },
            blogMirrors: false,
            llms: {
                pkgName: rootPkg.name,
                prepend: llmsPrependOutput
            },
            socialCards: {
                extraPages: competitors.map((competitor) => ({
                    ogSlug: `compare-${competitor.slug}`,
                    ogTitle: `vs ${competitor.name}`,
                    ogTagline: competitor.tagline,
                    ogFeatures: [
                        'Feature Comparison',
                        'Pros & Cons',
                        'Migration Guide',
                        'Honest Verdict'
                    ]
                }))
            },
            indexNow: {
                key: '8db10ffc-731e-46a3-b48d-1aec3cc48dbe',
                productionMode: 'indexnow',
                failOnError: false
            }
        }),
        tailwindcss(),
        sveltekit({
            preprocess: [
                vitePreprocess(),
                mdsvex({
                    extensions: ['.md', '.svx'],
                    // Keep authored casing on identifier headings (createColumns, signatures)
                    // and emit build-time github-slugger IDs matching docs-kit's TOC extractor.
                    rehypePlugins: [...docsKitRehypePlugins],
                    highlight: {
                        highlighter: async (code, lang) => {
                            lang ??= 'text'
                            const lightHtml = highlighter.codeToHtml(code, {
                                lang,
                                theme: 'github-light'
                            })
                            const darkHtml = highlighter.codeToHtml(code, {
                                lang,
                                theme: 'one-dark-pro'
                            })
                            const encoded = Buffer.from(code).toString('base64')

                            const combinedHtml = `
                        <div class="shiki-container" data-code="${encoded}" data-lang="${lang}">
                            <div class="shiki-light">${lightHtml}</div>
                            <div class="shiki-dark">${darkHtml}</div>
                        </div>
                    `

                            return `{@html ${JSON.stringify(combinedHtml)}}`
                        }
                    }
                })
            ],
            extensions: ['.svelte', '.svx'],
            adapter: adapter(),
            csp: {
                mode: 'hash',
                directives: {
                    'default-src': ['self'],
                    'script-src': [
                        'self',
                        'https://*.ahrefs.com',
                        'https://j.svelte.page',
                        'unsafe-inline',
                        'wasm-unsafe-eval'
                    ],
                    'style-src': ['self', 'unsafe-inline', 'https://cdn.jsdelivr.net'],
                    'img-src': ['self', 'data:', 'https:'],
                    'font-src': ['self', 'data:', 'https://cdn.jsdelivr.net'],
                    'worker-src': ['self', 'blob:'],
                    'connect-src': ['self', 'https:'],
                    'frame-ancestors': ['none'],
                    'form-action': ['self'],
                    'base-uri': ['self'],
                    'upgrade-insecure-requests': true
                }
            }
        })
    ],
    server: {
        port: 8473,
        fs: {
            allow: ['..']
        }
    },
    // docs-kit ships .svelte source (not pre-compiled JS) so vite-plugin-svelte
    // can run on its components and emit scoped styles. If vite pre-bundles
    // the package via optimizeDeps the scoped <style> blocks get stripped and
    // every dk-* class falls back to unstyled `display: block` — the header
    // collapses, the footer collapses, etc.
    //
    // The transitive deps with .node bindings (satori → @resvg/resvg-js)
    // must also stay out of optimizeDeps because rolldown (vite 8's
    // bundler) can't process native modules.
    optimizeDeps: {
        exclude: [
            '@humanspeak/docs-kit',
            '@humanspeak/svelte-satori-fix',
            '@resvg/resvg-js',
            'satori',
            'satori-html'
        ]
    },
    test: {
        globals: true,
        include: ['src/**/*.{test,spec}.{js,ts}']
    }
})

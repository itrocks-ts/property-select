import assert           from 'node:assert/strict'
import { readFile }     from 'node:fs/promises'
import { createServer } from 'node:http'

const runtime = process.env.PS_PLAYWRIGHT_MODULE
	|| '/home/baptiste/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs'
const { chromium } = await import(runtime)
const server = createServer(async (request, response) => {
	const path = new URL(request.url, 'http://localhost').pathname
	if (path === '/') {
		response.setHeader('Content-Type', 'text/html')
		response.end(`<!doctype html>
			<link rel="stylesheet" href="/ux-core/css/app.css">
			<link rel="stylesheet" href="/list/list.css">
			<link rel="stylesheet" href="/property-select/front/property-select.css">
			<style>
				body { display: flex; align-items: start; }
				main, #selector { width: 320px; height: 2000px; }
				table.objects { border-collapse: separate; border-spacing: 0; }
			</style>
			<main><article data-action="list"><form><table class="objects">
			<thead><tr class="properties"><th colspan="2">
			<span style="display: block">Films</span><input data-property-filter type="search" placeholder="Search...">
			</th></tr></thead><tbody></tbody>
			</table></form></article></main><div id="selector"></div>`)
		return
	}
	try {
		response.setHeader('Content-Type', path.endsWith('.css') ? 'text/css'
			: path.endsWith('.html') ? 'text/html' : path.endsWith('.woff2') ? 'font/woff2' : 'text/javascript')
		response.end(await readFile(new URL(`../..${path}`, import.meta.url)))
	}
	catch { response.writeHead(404).end() }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
let browser
try {
	browser = await chromium.launch({ chromiumSandbox: true, headless: true })
	for (const width of [1280, 375]) {
		const page = await browser.newPage({ viewport: { width, height: 900 } })
		await page.goto(`http://127.0.0.1:${server.address().port}/`)
		await page.evaluate(async () => {
			const { PropertySelectView } = await import('/property-select/front/property-select.js')
			const properties = Array.from({ length: 30 }, (_, index) => ({
				kind: index % 2 ? 'terminal' : 'relation', label: `Property ${index}`, name: `p${index}`,
				order: index, path: `p${index}`, target: 'Related'
			}))
			const context = {
				groups: [{ label: 'Group', name: 'group', properties: properties.map(property => property.path) }],
				label: 'Films', path: '', properties, type: 'Film'
			}
			const view = new PropertySelectView(document.querySelector('#selector'), {
				metadata: { context: async () => context, resolve: async () => properties[0] }, root: 'film',
				usedPaths: ['p0', 'p1']
			})
			await view.mount()
			for (const row of document.querySelectorAll('.ps-property')) {
				const tr = document.querySelector('tbody').insertRow()
				tr.innerHTML = '<th class="select"><input name="id" type="checkbox"></th><td>Film</td>'
			}
		})
		for (const size of [12, 14, 16]) {
			for (const zoom of [1, 1.25, 1.5, 2]) {
				await page.evaluate(({ size, zoom }) => {
					document.body.style.fontSize = `${size}px`
					document.body.style.zoom = zoom
				}, { size, zoom })
				await page.evaluate(() => document.fonts.ready)
				const measurements = await page.evaluate(() => {
					const bounds = selector => [...document.querySelectorAll(selector)].map(row => {
						const rect = row.getBoundingClientRect()
						return { height: rect.height, top: rect.top }
					})
					return {
						heading: bounds('thead span')[0], breadcrumb: bounds('.ps-breadcrumb')[0],
						filter: bounds('[data-property-filter]')[0], query: bounds('.ps-query')[0],
						table: bounds('tbody tr'), selector: bounds('.ps-property')
					}
				})
				assert.deepEqual(measurements.breadcrumb, measurements.heading, JSON.stringify({ size, width, zoom }))
				assert.deepEqual(measurements.query, measurements.filter, JSON.stringify({ size, width, zoom }))
				assert.equal(measurements.selector.length, 31)
				for (const [index, row] of measurements.selector.entries()) {
					const table = measurements.table[index]
					const message = JSON.stringify({ index, row, size, table, width, zoom })
					assert.equal(row.height, table.height, message)
					assert.equal(row.top, table.top, message)
				}
			}
		}
		console.log(`PASS: 31 aligned rows at width ${width}, 3 font sizes and 4 zoom levels`)
		await page.close()
	}
}
finally {
	await browser?.close()
	await new Promise(resolve => server.close(resolve))
}

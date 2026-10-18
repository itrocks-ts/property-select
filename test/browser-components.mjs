import assert            from 'node:assert/strict'
import { readFile }      from 'node:fs/promises'
import { createServer }  from 'node:http'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PS_PLAYWRIGHT_MODULE
	|| '/home/baptiste/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright')
const server = createServer(async (request, response) => {
	const path = new URL(request.url, 'http://localhost').pathname
	if (path === '/') {
		response.setHeader('Content-Type', 'text/html')
		response.end('<!doctype html><link rel="stylesheet" href="/front/property-select.css"><div id="host"></div>')
		return
	}
	if (!/^\/(?:front\/)?[\w-]+\.(?:css|html|js|svg)$/.test(path)) {
		response.writeHead(404).end()
		return
	}
	try {
		response.setHeader('Content-Type', path.endsWith('.css') ? 'text/css'
			: path.endsWith('.html') ? 'text/html' : path.endsWith('.svg') ? 'image/svg+xml' : 'text/javascript')
		response.end(await readFile(new URL(`..${path}`, import.meta.url)))
	}
	catch { response.writeHead(404).end() }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
let browser
try {
	browser = await chromium.launch({ chromiumSandbox: true, headless: true })
	const page = await browser.newPage()
	await page.goto(`http://127.0.0.1:${server.address().port}/`)
	const result = await page.evaluate(async () => {
		const { PropertySelectView } = await import('/front/property-select.js')
		const property = (name, kind = 'terminal', component = false) => ({ name, label: name,
			kind, component, order: 0, path: name })
		const metadata = {
			async context(_root, path) {
				return { label: path || 'Root', path, type: path || 'Root', properties: path
					? [property('zulu'), property('alpha'), property('relation', 'relation')]
						.map(property => ({ ...property, path: `${path}.${property.name}` }))
					: [property('zulu'), property('component', 'relation', true), property('other', 'relation')] }
			},
			async resolve() { throw new Error('Use context metadata') }
		}
		const used = new Set(['component.alpha', 'other.zulu'])
		const calls = []
		const host = document.querySelector('#host')
		let view
		view = new PropertySelectView(host, { metadata, root: 'root', usedPaths: [...used], consumer: {
			async select(intent) {
				calls.push([intent.path, intent.action])
				const removed = used.has(intent.path) && intent.action !== 'add'
				if (removed) used.delete(intent.path)
				else used.add(intent.path)
				view.selector.setConfiguration({ usedPaths: [...used] })
				return { id: intent.id, path: intent.path, status: removed ? 'removed' : 'added' }
			}
		} })
		const wait = async predicate => {
			for (let attempt = 0; attempt < 100; attempt ++) {
				if (predicate()) return
				await new Promise(resolve => setTimeout(resolve, 10))
			}
			throw new Error('Timed out')
		}
		try {
			await view.mount()
			const order = [...host.querySelectorAll('.ps-property')].map(row =>
				[row.dataset.path, row.classList.contains('ps-group'), row.classList.contains('ps-component')])
			const group = () => host.querySelector('.ps-group[data-path="component"]')
			const mixed = group().querySelector('input').indeterminate
			const noTarget = !group().querySelector('.ps-locate')
			const others = () => host.querySelector('.ps-group[data-path=":others"]')
			const othersNoNavigation = !others().querySelector('.ps-open, .ps-locate')
			others().querySelector('input').click()
			await wait(() => !used.size && !view.selector.usedPaths.length)
			const othersRetained = !!others() && !others().querySelector('input').checked
				&& !others().querySelector('input').indeterminate
			others().querySelector('input').click()
			await wait(() => used.has('component.alpha') && used.has('other.zulu'))
			const othersAdded = [...used].sort()
			host.querySelector('.ps-property[data-path="other.zulu"] .ps-main').click()
			await wait(() => !used.has('other.zulu'))
			const othersMixed = others().querySelector('input').indeterminate
			others().querySelector('.ps-main').click()
			await wait(() => used.has('other.zulu') && others().querySelector('input').checked)
			const othersRestored = [...used].sort()
			calls.length = 0
			group().querySelector('input').click()
			await wait(() => used.has('component.alpha') && used.has('component.zulu') && used.has('component.relation'))
			await wait(() => group().querySelector('input').checked)
			const added = [...calls]
			group().querySelector('.ps-main').click()
			await wait(() => !used.has('component.alpha') && !used.has('component.zulu') && !used.has('component.relation'))
			const removed = calls.slice(added.length)
			host.querySelector('.ps-component[data-path="component.alpha"] .ps-main').click()
			await wait(() => used.has('component.alpha'))
			const highlighted = [...host.querySelectorAll('.ps-property[data-path="component.alpha"]')]
				.every(row => row.classList.contains('ps-used') && row.querySelector('input').checked)
			host.querySelector('.ps-component[data-path="component.relation"] .ps-open').click()
			await wait(() => view.selector.path === 'component.relation')
			await view.selector.navigate('')
			group().querySelector('.ps-open').click()
			await wait(() => view.selector.path === 'component')
			return { order, mixed, noTarget, added, removed, highlighted, path: view.selector.path,
				othersAdded, othersMixed, othersNoNavigation, othersRestored, othersRetained,
				groupSelected: calls.some(([path]) => path === 'component') }
		}
		finally { view.dispose() }
	})
	assert.deepEqual(result.order, [
		['component', false, false], ['other', false, false], ['zulu', false, false],
		[':others', true, false], ['component.alpha', false, false], ['other.zulu', false, false],
		['component', true, false], ['component.alpha', false, true],
		['component.relation', false, true], ['component.zulu', false, true]
	])
	assert.deepEqual(result.added, [['component.relation', 'add'], ['component.zulu', 'add']])
	assert.deepEqual(result.removed, [
		['component.alpha', undefined], ['component.relation', undefined], ['component.zulu', undefined]
	])
	assert.deepEqual(result.othersAdded,
		['component.alpha', 'other.zulu'])
	assert.deepEqual(result.othersRestored, result.othersAdded)
	assert.equal(result.othersMixed, true)
	assert.equal(result.othersNoNavigation, true)
	assert.equal(result.othersRetained, true)
	assert.equal(result.mixed, true)
	assert.equal(result.noTarget, true)
	assert.equal(result.highlighted, true)
	assert.equal(result.groupSelected, false)
	assert.equal(result.path, 'component')
	console.log('Component groups: ordering, partial selection, add/remove, duplicate state and navigation passed')
}
finally {
	await browser?.close()
	await new Promise(resolve => server.close(resolve))
}

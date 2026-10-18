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
				return { label: path || 'Root', path, type: path || 'Root',
					groups: path ? [] : [{ label: 'Fields', name: 'fields', properties: ['component', 'other', 'zulu'] }],
					properties: path
					? [property('zulu'), property('alpha'), property('relation', 'relation')]
						.map(property => ({ ...property, path: `${path}.${property.name}` }))
					: [property('zulu'), property('component', 'relation', true), property('other', 'relation')] }
			},
			async resolve() { throw new Error('Use context metadata') }
		}
		const used = new Set(['component', 'component.alpha', 'component.relation.alpha', 'other.zulu'])
		const calls = []
		const batches = []
		const host = document.querySelector('#host')
		let view
		view = new PropertySelectView(host, { metadata, root: 'root', usedPaths: [...used], consumer: {
			async selectMany(intents) {
				batches.push(intents.map(intent => [intent.path, intent.action]))
				return Promise.all(intents.map(intent => this.select(intent)))
			},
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
				if (predicate()) {
					await new Promise(resolve => setTimeout(resolve, 0))
					return
				}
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
			const othersChecked = others().querySelector('input').checked
			const headingsNotHighlighted = () => !host.querySelector('.ps-group.ps-used')
			const initiallyNotHighlighted = headingsNotHighlighted()
			others().querySelector('input').click()
			await wait(() => !used.has('other.zulu') && !used.has('component.relation.alpha'))
			const othersRemoved = batches.at(-1)
			others().querySelector('.ps-main').click()
			await wait(() => others().querySelector('input').checked)
			calls.length = 0
			host.querySelector('.ps-property[data-path="other.zulu"] .ps-main').click()
			await wait(() => !used.has('other.zulu'))
			const othersMixed = others().querySelector('input').indeterminate
			others().querySelector('.ps-main').click()
			await wait(() => used.has('other.zulu') && others().querySelector('input').checked)
			const othersAdded = [...calls]
			host.querySelector('.ps-property[data-path="other.zulu"] .ps-main').click()
			await wait(() => !used.has('other.zulu'))
			host.querySelector('.ps-property[data-path="component.relation.alpha"] .ps-main').click()
			await wait(() => !used.has('component.relation.alpha'))
			const othersRetained = !!others() && !others().querySelector('input').checked
				&& !others().querySelector('input').indeterminate
			others().querySelector('input').click()
			await wait(() => used.has('component.relation.alpha') && used.has('other.zulu'))
			calls.length = 0
			group().querySelector('input').click()
			await wait(() => used.has('component.alpha') && used.has('component.zulu') && used.has('component.relation'))
			await wait(() => group().querySelector('input').checked)
			const added = [...calls]
			group().querySelector('.ps-main').click()
			await wait(() => group().querySelector('input').checked)
			const groupUnchanged = calls.length === added.length
			group().querySelector('input').click()
			await wait(() => !used.has('component.alpha') && !used.has('component.relation')
				&& !used.has('component.zulu'))
			const removed = batches.at(-1)
			group().querySelector('.ps-main').click()
			await wait(() => group().querySelector('input').checked)
			const fullyNotHighlighted = headingsNotHighlighted()
			host.querySelector('.ps-component[data-path="component.alpha"] .ps-main').click()
			await wait(() => !used.has('component.alpha'))
			const removedNotDuplicated = host.querySelectorAll('.ps-property[data-path="component.alpha"]').length === 1
				&& !host.querySelector('.ps-property[data-path="component.alpha"]').classList.contains('ps-used')
			host.querySelector('.ps-component[data-path="component.alpha"] .ps-main').click()
			await wait(() => used.has('component.alpha'))
			const highlighted = host.querySelectorAll('.ps-property[data-path="component.alpha"]').length === 1
				&& host.querySelector('.ps-property[data-path="component.alpha"]').classList.contains('ps-used')
			const uniqueHighlights = [...host.querySelectorAll('.ps-used')].map(row => row.dataset.path)
			host.querySelector('.ps-component[data-path="component.relation"] .ps-open').click()
			await wait(() => view.selector.path === 'component.relation')
			await view.selector.navigate('')
			used.clear()
			used.add('component.alpha')
			view.selector.setConfiguration({ usedPaths: [...used] })
			await view.selector.refresh()
			const noEmptyOthers = !others()
			group().querySelector('.ps-open').click()
			await wait(() => view.selector.path === 'component')
			return { order, mixed, noTarget, added, highlighted, path: view.selector.path,
				fullyNotHighlighted, groupUnchanged, initiallyNotHighlighted, noEmptyOthers,
				removedNotDuplicated, uniqueHighlights,
				othersAdded, othersChecked, othersMixed, othersNoNavigation, othersRetained, othersRemoved, removed,
				groupSelected: calls.some(([path]) => path === 'component') }
		}
		finally { view.dispose() }
	})
	assert.deepEqual(result.order, [
		[':group:fields', true, false],
		['component', false, false], ['other', false, false], ['zulu', false, false],
		[':others', true, false], ['component.relation.alpha', false, false], ['other.zulu', false, false],
		['component', true, false], ['component.alpha', false, true],
		['component.relation', false, true], ['component.zulu', false, true]
	])
	assert.deepEqual(result.added, [['component.relation', 'add'], ['component.zulu', 'add']])
	assert.deepEqual(result.othersAdded, [['other.zulu', undefined], ['other.zulu', 'add']])
	assert.equal(result.othersChecked, true)
	assert.deepEqual(result.othersRemoved, [
		['component.relation.alpha', undefined], ['other.zulu', undefined]
	])
	assert.deepEqual(result.removed, [
		['component.alpha', undefined], ['component.relation', undefined], ['component.zulu', undefined]
	])
	assert.equal(result.initiallyNotHighlighted, true)
	assert.equal(result.fullyNotHighlighted, true)
	assert.equal(result.groupUnchanged, true)
	assert.equal(result.removedNotDuplicated, true)
	assert.deepEqual(result.uniqueHighlights, [
		'component', 'component.relation.alpha', 'other.zulu', 'component.alpha', 'component.relation', 'component.zulu'
	])
	assert.equal(result.othersMixed, true)
	assert.equal(result.othersNoNavigation, true)
	assert.equal(result.othersRetained, true)
	assert.equal(result.mixed, true)
	assert.equal(result.noTarget, true)
	assert.equal(result.noEmptyOthers, true)
	assert.equal(result.highlighted, true)
	assert.equal(result.groupSelected, false)
	assert.equal(result.path, 'component')
	const functional = await page.evaluate(async () => {
		const { PropertySelectView } = await import('/front/property-select.js')
		const property = (path, kind = 'terminal') => ({
			kind, label: path.split('.').at(-1), name: path.split('.').at(-1), order: 0, path
		})
		const contexts = {
			'': { label: 'Root', path: '', type: 'Root', groups: [
				{ label: 'Overview', name: 'overview', properties: ['title', 'year', 'hidden'] },
				{ label: 'Empty', name: 'empty', properties: ['hidden'] }
			], properties: [property('year'), property('title'), property('ungrouped'), property('relation', 'relation')] },
			relation: { label: 'Relation', path: 'relation', type: 'Related', groups: [
				{ label: 'Details', name: 'details', properties: ['relation.name'] }
			], properties: [property('relation.name'), property('relation.extra')] }
		}
		const used = new Set(['year', 'relation.name'])
		const calls = []
		let view
		view = new PropertySelectView(document.querySelector('#host'), {
			metadata: { async context(_root, path) { return contexts[path] },
				async resolve() { throw new Error('Use cached metadata') } },
			root: 'root', usedPaths: [...used], consumer: {
				async select(intent) {
					calls.push([intent.path, intent.action])
					const removed = used.has(intent.path) && intent.action !== 'add'
					if (removed) used.delete(intent.path)
					else used.add(intent.path)
					view.selector.setConfiguration({ usedPaths: [...used] })
					return { ...intent, status: removed ? 'removed' : 'added' }
				}
			}
		})
		try {
			await view.mount()
			const rows = () => [...document.querySelectorAll('.ps-property')].map(row => row.dataset.path)
			const order = rows()
			const group = document.querySelector('.ps-group[data-path=":group:overview"]')
			const mixed = group.querySelector('input').indeterminate
			const noNavigation = !group.querySelector('.ps-open, .ps-locate')
			group.querySelector('.ps-main').click()
			for (let attempt = 0; attempt < 100 && !used.has('title'); attempt ++)
				await new Promise(resolve => setTimeout(resolve, 10))
			const selected = [...calls]
			group.querySelector('input').click()
			for (let attempt = 0; attempt < 100 && used.has('year'); attempt ++)
				await new Promise(resolve => setTimeout(resolve, 10))
			const removed = calls.slice(selected.length)
			document.querySelector('.ps-group[data-path=":others"] .ps-main').click()
			for (let attempt = 0; attempt < 100 && !used.has('ungrouped'); attempt ++)
				await new Promise(resolve => setTimeout(resolve, 10))
			const othersSelected = calls.slice(selected.length + removed.length)
			await view.selector.navigate('relation')
			const nested = rows()
			await view.selector.setQuery('name')
			for (let attempt = 0; attempt < 100 && view.selector.search.status === 'loading'; attempt ++)
				await new Promise(resolve => setTimeout(resolve, 10))
			return { mixed, noNavigation, order, selected, removed, othersSelected, nested, search: rows() }
		}
		finally { view.dispose() }
	})
	assert.deepEqual(functional.order,
		[':group:overview', 'title', 'year', ':others', 'relation', 'ungrouped', 'relation.name'])
	assert.equal(functional.mixed, true)
	assert.equal(functional.noNavigation, true)
	assert.deepEqual(functional.selected, [['title', 'add']])
	assert.deepEqual(functional.removed, [['title', undefined], ['year', undefined]])
	assert.deepEqual(functional.othersSelected, [['relation', 'add'], ['ungrouped', 'add']])
	assert.deepEqual(functional.nested, [':group:details', 'relation.name', ':others', 'relation.extra'])
	assert.deepEqual(functional.search, ['relation.name'])
	console.log('Functional groups: authorised rows, partial checks, others order, nested contexts and search passed')
	console.log('Component groups: unique paths, partial selection, addition-only headings and navigation passed')
}
finally {
	await browser?.close()
	await new Promise(resolve => server.close(resolve))
}

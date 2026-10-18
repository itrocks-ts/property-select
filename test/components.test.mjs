import assert from 'node:assert/strict'
import test from 'node:test'
import { PropertySelect } from '../property-select.js'

function provider()
{
	const calls = []
	return {
		calls,
		async context(_root, path) {
			calls.push(path)
			const type = !path ? 'Root'
				: path.endsWith('related') ? 'Related' : path === 'ordinary' ? 'Ordinary' : 'Component'
			return { label: path || 'Root', path, type, properties: path
				? ['name', 'related'].map((name, order) => ({
					kind: name === 'related' ? 'relation' : 'terminal', label: name, name, order,
					path: `${path}.${name}`, component: name === 'related', target: name === 'related' ? 'Related' : undefined
				}))
				: ['component', 'ordinary'].map((name, order) => ({
					kind: 'relation', label: name, name, order, path: name, component: name === 'component'
				})) }
		},
		async resolve() { throw new Error('Use cached authorised contexts') }
	}
}

test('component groups keep the ordinary relation and select only missing or used children', async () => {
	const metadata = provider()
	const calls = []
	const used = new Set(['component.name'])
	let selector
	selector = new PropertySelect({ metadata, root: 'root', usedPaths: [...used], consumer: {
		async select(intent) {
			calls.push([intent.path, intent.action])
			const remove = used.has(intent.path) && intent.action !== 'add'
			if (remove) used.delete(intent.path)
			else used.add(intent.path)
			selector.setConfiguration({ usedPaths: [...used] })
			return { id: intent.id, path: intent.path, status: remove ? 'removed' : 'added' }
		}
	} })
	try {
		await selector.mount()
		assert.deepEqual([...new Set(metadata.calls)], ['', 'component', 'component.related'])
		assert.deepEqual(selector.context.properties.map(property => property.path), ['component', 'ordinary'])
		assert.deepEqual(selector.componentGroups.map(group => group.property.path), ['component', 'component.related'])
		await selector.selectComponent('component', true)
		assert.deepEqual(calls, [['component.related', 'add']])
		await selector.selectComponent('component', false)
		assert.deepEqual(calls.slice(1), [['component.name', undefined], ['component.related', undefined]])
		assert.deepEqual([...used], [])
		const original = metadata.context
		metadata.context = async (...args) => {
			if (args[1] === 'ordinary') throw new Error('Unavailable')
			return original(...args)
		}
		assert.equal(await selector.navigate('ordinary'), false)
		assert.deepEqual(selector.componentGroups.map(group => group.property.path), ['component', 'component.related'])
		await selector.navigate('component')
		assert.deepEqual(selector.componentGroups.map(group => group.property.path), ['component.related'])
		assert.ok(!metadata.calls.includes('component.related.related'))
	}
	finally { selector.dispose() }
})

test('late component metadata cannot replace a newer context or revive disposal', async () => {
	const metadata = provider()
	const original = metadata.context
	let release
	let entered
	const waiting = new Promise(resolve => { entered = resolve })
	metadata.context = async (...args) => {
		if (args[1] === 'component') {
			entered()
			await new Promise(resolve => { release = resolve })
		}
		return original(...args)
	}
	const selector = new PropertySelect({ metadata, root: 'root' })
	const mounting = selector.mount()
	await waiting
	await selector.navigate('ordinary')
	selector.dispose()
	release()
	await mounting
	assert.deepEqual(selector.componentGroups, [])
})

test('component selection sends one batch of missing children and acknowledges every outcome', async () => {
	const batches = []
	const selector = new PropertySelect({ metadata: provider(), root: 'root', usedPaths: ['component.name'], consumer: {
		select: async () => assert.fail('A group must use the batch port'),
		async selectMany(intents) {
			batches.push(intents.map(intent => [intent.path, intent.action]))
			return intents.map(intent => ({ ...intent, status: intent.action === 'add' ? 'added' : 'removed' }))
		}
	} })
	try {
		await selector.mount()
		await selector.selectComponent('component', true)
		assert.deepEqual(batches, [[['component.related', 'add']]])
		selector.setConfiguration({ usedPaths: ['component.name', 'component.related'] })
		await selector.selectComponent('component', false)
		assert.deepEqual(batches[1], [['component.name', undefined], ['component.related', undefined]])
	}
	finally { selector.dispose() }
})

test('disposal aborts the entire component batch and discards late acknowledgements', async () => {
	let finish, entered, signal
	const waiting = new Promise(resolve => { entered = resolve })
	const selector = new PropertySelect({ metadata: provider(), root: 'root', consumer: {
		select: async () => assert.fail('Expected batch'),
		async selectMany(intents, cancellation) {
			signal = cancellation
			entered()
			await new Promise(resolve => { finish = resolve })
			return intents.map(intent => ({ ...intent, status: 'added' }))
		}
	} })
	await selector.mount()
	const selection = selector.selectComponent('component', true)
	await waiting
	selector.dispose()
	assert.equal(signal.aborted, true)
	finish()
	await selection
	assert.deepEqual(selector.snapshot().recent, [])
})

test('single and group checks change before metadata or the consumer completes', async () => {
	let finish, entered
	let started = new Promise(resolve => { entered = resolve })
	let selector
	const apply = async intents => {
		entered()
		await new Promise(resolve => { finish = resolve })
		const used = new Set(selector.usedPaths)
		selector.setConfiguration({ usedPaths: [...used] })
		return intents.map(intent => ({ ...intent, status: intent.action === 'add' ? 'added' : 'removed' }))
	}
	selector = new PropertySelect({ metadata: provider(), root: 'root', consumer: {
		async select(intent) { return (await apply([intent]))[0] }, selectMany: apply
	} })
	try {
		await selector.mount()
		const single = selector.select('component.name')
		assert.deepEqual(selector.usedPaths, ['component.name'])
		await started
		finish()
		await single
		started = new Promise(resolve => { entered = resolve })
		const adding = selector.selectComponent('component', true)
		assert.deepEqual(new Set(selector.usedPaths), new Set(['component.name', 'component.related']))
		await started
		finish()
		await adding
		started = new Promise(resolve => { entered = resolve })
		const removing = selector.selectComponent('component', false)
		assert.deepEqual(selector.usedPaths, [])
		await started
		finish()
		await removing
	}
	finally { selector.dispose() }
})

function recursiveProvider()
{
	const calls = []
	const types = {
		History: { movie: 'Movie' },
		Movie: { cast: 'Credit', director: 'Credit', history: 'History', title: null },
		Credit: { movie: 'Movie', name: null }
	}
	return {
		calls,
		async context(_root, path) {
			calls.push(path)
			let type = 'History'
			for (const name of path ? path.split('.') : []) type = types[type][name]
			const properties = Object.entries(types[type]).map(([name, target], order) => ({
				component: !!target, kind: target ? 'relation' : 'terminal', label: name, name, order,
				path: path ? `${path}.${name}` : name, ...(target ? { target } : {})
			}))
			const title = properties.find(property => property.name === 'title')
			return { groups: title ? [{ label: 'Overview', name: 'overview', properties: [title.path] }] : [],
				label: type, path, properties, type }
		},
		async resolve() { throw new Error('Use cached authorised contexts') }
	}
}

test('recursive expansion preserves functional groups and sibling paths and stops at every ancestor', async () => {
	const metadata = recursiveProvider()
	const batches = []
	const selector = new PropertySelect({ metadata, root: 'history', consumer: {
		select: async intent => ({ ...intent, status: 'added' }),
		async selectMany(intents) {
			batches.push(intents.map(intent => intent.path))
			return intents.map(intent => ({ ...intent, status: 'added' }))
		}
	} })
	try {
		assert.equal(await selector.mount(), true)
		assert.deepEqual(metadata.calls, ['', 'movie', 'movie.cast', 'movie.director'])
		assert.deepEqual(selector.componentGroups.map(group => [group.property.path, group.property.label]), [
			['movie', 'movie'], ['movie.cast', 'movie › cast'], ['movie.director', 'movie › director']
		])
		assert.deepEqual(selector.componentGroups[0].groups, [
			{ label: 'Overview', name: 'overview', properties: ['movie.title'] }
		])
		assert.ok(selector.componentGroups[0].properties.some(property => property.path === 'movie.history'))
		assert.equal(metadata.calls.includes('movie.history'), false)
		assert.equal(metadata.calls.includes('movie.cast.movie'), false)
		await selector.selectComponent('movie.cast', true)
		assert.deepEqual(batches, [['movie.cast.movie', 'movie.cast.name']])
		await selector.activate('movie.cast.name')
		assert.equal(await selector.navigate('movie'), true)
		assert.deepEqual(selector.componentGroups.map(group => group.property.path), ['movie.cast', 'movie.director'])
	}
	finally { selector.dispose() }
})

test('missing target ids still stop expansion when the loaded context returns to an ancestor', async () => {
	const original = recursiveProvider()
	const selector = new PropertySelect({ root: 'history', metadata: {
		...original,
		async context(...args) {
			const context = await original.context(...args)
			return { ...context, properties: context.properties.map(({ target, ...property }) => property) }
		}
	} })
	try {
		await selector.mount()
		assert.deepEqual(selector.componentGroups.map(group => group.property.path),
			['movie', 'movie.cast', 'movie.director'])
		assert.ok(original.calls.includes('movie.history'))
		assert.ok(original.calls.includes('movie.cast.movie'))
		assert.equal(original.calls.includes('movie.history.movie'), false)
	}
	finally { selector.dispose() }
})

test('late recursive expansion cannot replace groups after navigation', async () => {
	const metadata = recursiveProvider()
	const original = metadata.context
	let release, entered
	const waiting = new Promise(resolve => { entered = resolve })
	metadata.context = async (...args) => {
		if (args[1] === 'movie.cast') {
			entered()
			await new Promise(resolve => { release = resolve })
		}
		return original(...args)
	}
	const selector = new PropertySelect({ metadata, root: 'history' })
	const mounting = selector.mount()
	await waiting
	try {
		assert.equal(await selector.navigate('movie.director'), true)
		release()
		await mounting
		assert.equal(selector.path, 'movie.director')
		assert.deepEqual(selector.componentGroups, [])
	}
	finally { selector.dispose() }
})

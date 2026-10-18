import type { IntentionEvent }      from './intentions.js'
import { Intentions }               from './intentions.js'
import { Navigation }               from './navigation.js'
import type { NavigationStatus }    from './navigation.js'
import { normalisePath }            from './path.js'
import type { ConsumerPort }        from './ports.js'
import type { MetadataProvider }    from './ports.js'
import type { ObjectContext }       from './ports.js'
import type { Outcome }             from './ports.js'
import type { PointerSample }       from './ports.js'
import type { PropertyDescription } from './ports.js'
import type { PropertyPath }        from './ports.js'
import type { RootId }              from './ports.js'
import type { SelectionIntent }     from './ports.js'
import type { SelectorState }       from './ports.js'
import type { StateStore }          from './ports.js'
import { Search }                   from './search.js'
import type { SearchOptions }       from './search.js'
import type { SearchSnapshot }      from './search.js'
import { StatePersistence }         from './state.js'
import type { Suggestion }          from './suggestions.js'
import { suggestions }              from './suggestions.js'

export type SelectorEvent = IntentionEvent | { type: 'change' } | { type: 'error'; error: unknown }

export interface PropertySelectOptions
{
	advice?: readonly PropertyPath[]
	consumer?: ConsumerPort
	metadata: MetadataProvider
	root: RootId
	search?: SearchOptions
	stateKey?: string
	stateMode?: 'instance' | 'session'
	stateStore?: StateStore
	suggestionLimit?: number
	translate?: (text: string) => string
	usedPaths?: readonly PropertyPath[]
}

export interface ComponentGroup
{
	groups?: ObjectContext['groups']
	property: PropertyDescription
	properties: readonly PropertyDescription[]
}

export interface UsedProperty extends PropertyDescription
{
	segments: readonly { label: string; path: string }[]
}

export class PropertySelect
{

	private adviceValue: string[]
	private componentsAbort?: AbortController
	private componentsPath = ''
	private componentsValue: ComponentGroup[] = []
	private disposed = false
	private mounted = false
	private readonly pendingSelections = new Map<string, { selected: boolean }>()
	private readonly metadata: MetadataProvider
	private readonly persistence?: StatePersistence
	private persistenceErrorValue?: unknown
	private readonly suggestionLimit: number
	private suggestionsAbort?: AbortController
	private suggestionsValue: Suggestion[] = []
	private readonly intentions: Intentions
	private readonly listeners = new Set<(event: SelectorEvent) => void>()
	private readonly navigation: Navigation
	private navigationGeneration = 0
	private queryValue = ''
	private recentValue: string[] = []
	private scrollValue: Record<string, { left: number; top: number }> = {}
	private readonly searchEngine: Search
	private usedPropertiesValue: UsedProperty[] = []
	private usedValue: string[]

	readonly root: RootId
	readonly stateMode: 'instance' | 'session'
	readonly translate: (text: string) => string

	constructor(options: PropertySelectOptions)
	{
		if (!options?.metadata || (typeof options.metadata.context !== 'function')
			|| (typeof options.metadata.resolve !== 'function'))
			throw new TypeError('PropertySelect requires a metadata provider')
		if ((typeof options.root !== 'string') || !options.root)
			throw new TypeError('PropertySelect requires an opaque root identifier')
		this.stateMode = options.stateMode || 'instance'
		if (!['instance', 'session'].includes(this.stateMode)) throw new TypeError('Invalid state mode')
		if (this.stateMode === 'session') {
			if (!options.stateStore || !options.stateKey)
				throw new TypeError('Session persistence requires a store and opaque key')
			this.persistence = new StatePersistence(options.stateStore, options.stateKey)
		}
		this.suggestionLimit = options.suggestionLimit ?? 6
		if (!Number.isSafeInteger(this.suggestionLimit) || this.suggestionLimit < 1 || this.suggestionLimit > 100)
			throw new TypeError('Suggestion limit must be an integer from 1 to 100')
		this.root        = options.root
		this.translate   = options.translate || (text => text)
		this.adviceValue = (options.advice || []).map(normalisePath)
		this.usedValue   = (options.usedPaths || []).map(normalisePath)
		this.navigation  = new Navigation(options.metadata, options.root, () => this.emit({ type: 'change' }),
			error => this.emit({ type: 'error', error }))
		this.metadata = {
			context: (_root, path, signal) => this.navigation.loadContext(path, signal ?? new AbortController().signal),
			resolve: (_root, path, signal) => this.navigation.resolve(path, signal ?? new AbortController().signal)
		}
		this.searchEngine = new Search((path, signal) => this.navigation.loadContext(path, signal),
			() => this.emit({ type: 'change' }), error => this.emit({ type: 'error', error }), options.search)
		this.intentions = new Intentions(this.metadata, options.root, options.consumer,
			event => this.emit(event), property => this.addRecent(property),
			error => this.emit({ type: 'error', error }))
	}

	get advice(): readonly string[]
	{
		return [...this.adviceValue]
	}

	get branchContexts(): readonly ObjectContext[]
	{
		return this.navigation.branchContexts
	}

	get componentGroups(): readonly ComponentGroup[]
	{
		return this.status !== 'loading' && this.componentsPath === this.path ? structuredClone(this.componentsValue) : []
	}

	get context(): ObjectContext | undefined
	{
		return this.navigation.context
	}

	get path(): string
	{
		return this.navigation.path
	}

	get persistenceError(): unknown
	{
		return this.persistenceErrorValue
	}

	get suggestions(): readonly Suggestion[]
	{
		return structuredClone(this.suggestionsValue)
	}

	get search(): SearchSnapshot
	{
		return this.searchEngine.snapshot
	}

	get status(): NavigationStatus
	{
		return this.navigation.status
	}

	get usedPaths(): readonly string[]
	{
		const paths = new Set(this.usedValue)
		for (const [path, state] of this.pendingSelections) state.selected ? paths.add(path) : paths.delete(path)
		return [...paths]
	}

	/** Configured nested columns, with translated full labels, for the root property list. */
	get usedProperties(): readonly UsedProperty[]
	{
		return structuredClone(this.usedPropertiesValue)
	}

	acknowledge(outcome: Outcome): boolean
	{
		return this.intentions.acknowledge(outcome)
	}

	async activate(input: PropertyPath): Promise<boolean | Outcome | undefined>
	{
		this.assertLive()
		const path = normalisePath(input)
		if (!path)
			return this.navigate(path)
		const property = this.search.results.find(result => result.property.path === path)?.property
			|| this.context?.properties.find(candidate => candidate.path === path)
			|| (this.search.status === 'idle' ? this.componentGroups.flatMap(group => group.properties)
				.find(candidate => candidate.path === path) : undefined)
			|| (!this.path && this.search.status === 'idle'
				? this.usedPropertiesValue.find(candidate => candidate.path === path) : undefined)
		if (property)
			return property.kind === 'relation' ? this.navigate(path) : this.select(path)
		throw new TypeError('Activate a property in the displayed context; use navigate/select for complete paths')
	}

	begin(path: PropertyPath, sample: PointerSample, signal?: AbortSignal): Promise<SelectionIntent | undefined>
	{
		return this.intentions.begin(path, sample, signal)
	}

	cancel(id: string, reason?: string): void
	{
		this.intentions.cancel(id, reason)
	}

	dispose(): void
	{
		if (this.disposed)
			return
		this.disposed = true
		this.pendingSelections.clear()
		this.suggestionsAbort?.abort()
		this.componentsAbort?.abort()
		this.componentsValue = []
		this.searchEngine.cancel()
		this.navigation.dispose()
		this.intentions.dispose()
		this.listeners.clear()
	}

	end(id: string, sample: PointerSample): Promise<Outcome | undefined>
	{
		return this.intentions.end(id, sample)
	}

	async mount(): Promise<boolean>
	{
		if (this.mounted) return true
		let state: SelectorState | undefined
		try { state = await this.persistence?.read() }
		catch (error) { this.persistenceFailed(error) }
		if (this.disposed) return false
		if (state) {
			this.queryValue = state.query
			this.recentValue = [...state.recent]
			this.scrollValue = { ...state.scroll }
		}
		const mounted = state ? await this.navigation.restore(state.branch, state.current) : await this.navigate('')
		if (this.disposed) return false
		this.mounted = true
		this.searchEngine.start(this.queryValue, this.navigation.trail)
		await this.refreshComponents()
		await this.refreshSuggestions()
		return mounted
	}

	async flushState(): Promise<void>
	{
		try {
			await this.persistence?.flush()
			this.persistenceErrorValue = undefined
			if (!this.disposed) this.emit({ type: 'change' })
		}
		catch (error) { this.persistenceFailed(error); throw error }
	}

	async refresh(): Promise<boolean>
	{
		this.assertLive()
		const state = this.snapshot()
		this.searchEngine.cancel()
		const restored = await this.navigation.restore(state.branch, state.current)
		if (this.disposed) return false
		await this.refreshComponents()
		await this.refreshSuggestions()
		this.searchEngine.start(this.queryValue, this.navigation.trail)
		this.saveState()
		return restored
	}

	async shortcut(input: PropertyPath): Promise<boolean>
	{
		this.assertLive()
		const path = normalisePath(input)
		if (!this.suggestionsValue.some(item => item.path === path)) return false
		this.queryValue = ''
		this.searchEngine.cancel()
		const result = await this.navigation.restore(path.split('.'), path.split('.').length)
		if (result) await this.refreshComponents()
		this.saveState()
		return result
	}

	move(id: string, sample: PointerSample): void
	{
		this.intentions.move(id, sample)
	}

	async navigate(path: PropertyPath): Promise<boolean>
	{
		this.assertLive()
		const generation = ++ this.navigationGeneration
		this.componentsAbort?.abort()
		this.searchEngine.cancel()
		const committed = await this.navigation.navigate(path)
		if (!this.disposed && (generation === this.navigationGeneration))
			this.searchEngine.start(this.queryValue, this.navigation.trail)
		if (committed && (generation === this.navigationGeneration)) {
			await this.refreshComponents()
			this.saveState()
		}
		return committed
	}

	async select(path: PropertyPath, action?: SelectionIntent['action']): Promise<Outcome | undefined>
	{
		const normalised = normalisePath(path)
		const finish = this.optimisticSelection([normalised], action === 'add' || !this.usedPaths.includes(normalised))
		try { return await this.intentions.select(normalised, action) }
		finally { finish() }
	}

	async selectComponent(path: PropertyPath, selected: boolean): Promise<void>
	{
		this.assertLive()
		const group = this.componentGroups.find(group => group.property.path === normalisePath(path))
		if (!group) return
		await this.selectMany(group.properties.map(property => property.path), selected)
	}

	async selectMany(properties: readonly PropertyPath[], selected: boolean): Promise<void>
	{
		this.assertLive()
		const paths = [...new Set(properties.map(normalisePath))]
			.filter(path => this.usedPaths.includes(path) !== selected)
		const finish = this.optimisticSelection(paths, selected)
		try { await this.intentions.selectMany(paths, selected ? 'add' : undefined) }
		finally { finish() }
	}

	setConfiguration(configuration: { advice?: readonly PropertyPath[]; usedPaths?: readonly PropertyPath[] }): void
	{
		this.assertLive()
		const advice = configuration.advice?.map(normalisePath) ?? this.adviceValue
		const used = configuration.usedPaths?.map(normalisePath) ?? this.usedValue
		if (JSON.stringify([advice, used]) === JSON.stringify([this.adviceValue, this.usedValue])) return
		this.adviceValue = advice
		this.usedValue = used
		this.usedPropertiesValue = []
		this.emit({ type: 'change' })
		if (this.mounted) void this.refreshSuggestions()
	}

	setQuery(query: string): void
	{
		this.assertLive()
		if (typeof query !== 'string')
			throw new TypeError('The query must be a string')
		this.queryValue = query
		this.searchEngine.start(query, this.navigation.status === 'loading' ? [] : this.navigation.trail)
		this.saveState()
	}

	setScroll(key: string, position: { left: number; top: number }): void
	{
		this.assertLive()
		if (!Number.isFinite(position.left) || !Number.isFinite(position.top))
			throw new TypeError('Scroll coordinates must be finite')
		const previous = this.scrollValue[key] ?? { left: 0, top: 0 }
		if (previous.left === position.left && previous.top === position.top) return
		Object.defineProperty(this.scrollValue, key, {
			configurable: true, enumerable: true, value: { left: position.left, top: position.top }
		})
		this.saveState()
		this.emit({ type: 'change' })
	}

	snapshot(): SelectorState
	{
		return structuredClone({
			branch: this.navigation.branch,
			current: this.navigation.current,
			query: this.queryValue,
			recent: this.recentValue,
			scroll: this.scrollValue,
			version: 1
		})
	}

	subscribe(listener: (event: SelectorEvent) => void): () => void
	{
		this.assertLive()
		this.listeners.add(listener)
		return () => this.listeners.delete(listener)
	}

	private addRecent(property: PropertyDescription): void
	{
		const destination = property.kind === 'relation' ? property.path : property.path.split('.').slice(0, -1).join('.')
		if (destination) {
			this.recentValue = [destination, ...this.recentValue.filter(path => path !== destination)].slice(0, 100)
			this.saveState()
			void this.refreshSuggestions()
			this.emit({ type: 'change' })
		}
	}

	private optimisticSelection(paths: readonly string[], selected: boolean): () => void
	{
		const state = { selected }
		for (const path of paths) this.pendingSelections.set(path, state)
		this.emit({ type: 'change' })
		return () => {
			for (const path of paths) if (this.pendingSelections.get(path) === state) this.pendingSelections.delete(path)
			if (!this.disposed) this.emit({ type: 'change' })
		}
	}

	private persistenceFailed(error: unknown): void
	{
		if (this.disposed) return
		this.persistenceErrorValue = error
		this.emit({ type: 'error', error })
	}

	private async refreshComponents(): Promise<void>
	{
		this.componentsAbort?.abort()
		const abort = this.componentsAbort = new AbortController()
		const context = this.context
		this.componentsValue = []
		this.componentsPath = context?.path ?? ''
		if (!context || this.disposed) return
		const groups: ComponentGroup[] = []
		const expand = async (context: ObjectContext, ancestors: ReadonlySet<string>, labels: readonly string[]) => {
			for (const property of context.properties) {
				if (abort.signal.aborted || this.disposed) return
				if (property.kind !== 'relation' || !property.component || (property.target && ancestors.has(property.target)))
					continue
				try {
					const linked = await this.metadata.context(this.root, property.path, abort.signal)
					if (abort.signal.aborted || this.disposed) return
					if (ancestors.has(linked.type)) continue
					const pathLabels = [...labels, property.label]
					groups.push({
						groups: linked.groups,
						property: { ...property, label: pathLabels.join(' › ') }, properties: linked.properties
					})
					await expand(linked, new Set([...ancestors, linked.type]), pathLabels)
				}
				catch (error) {
					if (!abort.signal.aborted && !this.disposed) this.emit({ type: 'error', error })
				}
			}
		}
		await expand(context, new Set(this.navigation.trail.map(context => context.type)), [])
		if (abort.signal.aborted || this.disposed || this.path !== context.path) return
		this.componentsValue = groups
		this.emit({ type: 'change' })
	}


	private async refreshSuggestions(): Promise<void>
	{
		this.suggestionsAbort?.abort()
		const abort = this.suggestionsAbort = new AbortController()
		try {
			const validRecent: string[] = []
			for (const path of this.recentValue) {
				try { await this.metadata.context(this.root, path, abort.signal); validRecent.push(path) }
				catch { /* Removed metadata is not a suggestion. */ }
			}
			const properties = await this.resolveUsedProperties(abort.signal)
			const items = await suggestions(this.metadata, this.root, validRecent, this.usedValue,
				this.adviceValue, this.suggestionLimit, abort.signal, this.translate)
			if (this.disposed || abort.signal.aborted) return
			this.recentValue = validRecent
			this.suggestionsValue = items
			this.usedPropertiesValue = properties
			this.emit({ type: 'change' })
		}
		catch (error) { if (!abort.signal.aborted && !this.disposed) this.emit({ type: 'error', error }) }
	}

	private async resolveUsedProperties(signal: AbortSignal): Promise<UsedProperty[]>
	{
		const properties: UsedProperty[] = []
		for (const path of new Set(this.usedValue.filter(path => path.includes('.')))) {
			signal.throwIfAborted()
			try {
				const labels: { label: string; path: string }[] = []
				const segments = path.split('.')
				let property: PropertyDescription | undefined
				for (let depth = 1; depth <= segments.length; depth ++) {
					const resolved = await this.metadata.resolve(this.root, segments.slice(0, depth).join('.'), signal)
					if ('properties' in resolved || (depth < segments.length && resolved.kind !== 'relation'))
						throw new TypeError(`Not a property path: ${path}`)
					property = resolved
					labels.push({ label: this.translate(resolved.label || resolved.name), path: resolved.path })
				}
				properties.push({ ...property!, label: labels.map(segment => segment.label).join('.'), segments: labels })
			}
			catch (error) { if (signal.aborted) throw error }
		}
		return properties
	}

	private saveState(): void
	{
		if (!this.mounted || this.disposed || !this.persistence) return
		this.persistence.queue(this.snapshot())
		queueMicrotask(() => { void this.flushState().catch(() => {}) })
	}

	private assertLive(): void
	{
		if (this.disposed)
			throw new Error('The selector is disposed')
	}

	private emit(event: SelectorEvent): void
	{
		for (const listener of this.listeners)
			listener(event)
	}

}

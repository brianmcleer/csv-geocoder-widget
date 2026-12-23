import {
    React, jsx, css, type AllWidgetProps, hooks, DataSourceManager, DataSourceStatus
} from 'jimu-core'
import { JimuMapViewComponent, type JimuMapView, loadArcGISJSAPIModules } from 'jimu-arcgis'
import { Button } from 'jimu-ui'
import { CalciteIcon } from 'calcite-components'

import { type IMConfig, type Config, type AddressRole, DEFAULT_CONFIG } from '../config'
import { parseAddressFile, guessAddressMapping, type ParsedTable } from './utils/parse-file'
import { geocodeBatch, type GeocodeResult, type GeocodeInput } from './utils/geocoder'
import {
    createResultsLayer, removeOwnLayers, titleFromFileName, uniqueTitle, zoomToLayer
} from './utils/feature-layer'
import { resultsAsDataEnabled, outputDataSourceId, buildResultRows } from './utils/result-records'
import { submittedAddress } from './utils/address-text'

import FileUpload from './components/file-upload'
import FieldMapper, { type FieldMapping, validateMapping } from './components/field-mapper'
import Tooltip from './components/tooltip'
import ExportBar from './components/export-bar'
import FailureReviewPanel from './components/failure-review-panel'
import {
    countByStatus, filterByScope, exportCSV, exportFileName, downloadBlob, statusText
} from './utils/exporters'
import HelpPopup from './components/HelpPopup'
import FirstRunHint from './components/FirstRunHint'
import { buildHelpSections, type HelpFeatures } from './helpSections'
import defaultMessages from './translations/default'
import { beacon } from '../shared/beacon'
import type { BeaconHandle } from '../shared/beacon'
import __i18nDefaults from './translations/default'
import { __locale, __setIntl } from './i18n-t'
let __i18nIntl: any = null
/** Module translator: app language via the widget intl, English from default.ts, {name} values filled. */
const __t = (id: string, values?: { [key: string]: any }): string => {
  const msg: string = (__i18nDefaults as any)[id] ?? id
  if (__i18nIntl && typeof __i18nIntl.formatMessage === 'function') {
    try { return __i18nIntl.formatMessage({ id, defaultMessage: msg }, values) } catch (e) { }
  }
  return msg.replace(/\{(\w+)\}/g, (m: string, k: string) => (values && values[k] != null ? String(values[k]) : m))
}


type Phase = 'idle' | 'parsing' | 'mapping' | 'geocoding' | 'done' | 'error'

/** What the current run put on the map, so the UI can name it and remove it. */
interface LayerInfo {
    title: string
    count: number
}

interface State {
    phase: Phase
    table: ParsedTable | null
    mapping: FieldMapping
    progress: { completed: number, total: number }
    results: GeocodeResult[] | null
    resultMapping: FieldMapping | null
    error: string | null
    jmv: JimuMapView | null
    layerInfo: LayerInfo | null
}

const initialMapping = (): FieldMapping => ({ mode: 'multi', multi: {} })

/** Esri's world locator. Used only to decide whether the guide mentions credits. */
const WORLD_LOCATOR = 'geocode-api.arcgis.com'

/**
 * True only when the URL's host IS the world locator (or a subdomain of it).
 * A substring check would also match "geocode-api.arcgis.com.evil.example",
 * so the hostname is parsed and compared exactly. Unparseable input is false.
 */
const isWorldLocator = (url: string): boolean => {
    try {
        const host = new URL(url, window.location.href).hostname.toLowerCase()
        return host === WORLD_LOCATOR || host.endsWith('.' + WORLD_LOCATOR)
    } catch {
        return false
    }
}

// =============================================================================
// Step indicator (3 dots + labels)
// =============================================================================
// Communicates current phase visually AND via aria-current so screen readers
// announce the active step. Icon + label so colour is not the sole signal.
// =============================================================================
const StepIndicator: React.FC<{ phase: Phase }> = ({ phase }) => {
    const stepFor = (p: Phase): 1 | 2 | 3 | 4 => {
        if (p === 'idle' || p === 'parsing') return 1
        if (p === 'mapping') return 2
        if (p === 'geocoding') return 3
        return 4 // 'done' | 'error' after geocoding
    }
    const current = stepFor(phase)
    const steps: Array<{ n: 1 | 2 | 3 | 4, label: string }> = [
        { n: 1, label: __t("upload") },
        { n: 2, label: __t("map") },
        { n: 3, label: __t("geocode") },
        { n: 4, label: __t("export") }
    ]

    const styles = css`
    display: flex; align-items: center; gap: 0;
    padding: 4px 0 8px;

    .step {
      display: flex; align-items: center; gap: 8px;
      flex-shrink: 0;
    }
    .dot {
      width: 22px; height: 22px;
      border-radius: 50%;
      display: flex; align-items: center; justify-content: center;
      font: 600 11px/1 system-ui, sans-serif;
      background: var(--ref-palette-neutral-400, #e8e8e8);
      color: var(--ref-palette-neutral-1000, #595959);
      border: 1.5px solid transparent;
      flex-shrink: 0;
    }
    .step.active .dot {
      background: var(--sys-color-primary-main, #0079c1);
      color: #fff;
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--sys-color-primary-main, #0079c1) 22%, transparent);
    }
    .step.done .dot {
      background: var(--sys-color-success-main, #2e7d32);
      color: #fff;
    }
    .label {
      font-size: 12px; font-weight: 500;
      color: var(--ref-palette-neutral-1000, #595959);
    }
    .step.active .label, .step.done .label {
      color: var(--ref-palette-neutral-1100, #1a1a1a);
      font-weight: 600;
    }
    .bar {
      flex: 1;
      height: 2px;
      background: var(--ref-palette-neutral-400, #e8e8e8);
      margin: 0 10px;
      border-radius: 1px;
    }
    .bar.filled {
      background: var(--sys-color-success-main, #2e7d32);
    }
  `

    return (
        <ol css={styles} aria-label={__t("uiWorkflowProgress")}>
            {steps.map((s, i) => {
                const isActive = s.n === current
                const isDone = s.n < current || (phase === 'done' && s.n <= 3)
                return (
                    <React.Fragment key={s.n}>
                        <li
                            className={`step ${isActive && !isDone ? 'active' : ''} ${isDone ? 'done' : ''}`}
                            aria-current={isActive ? 'step' : undefined}
                        >
                            <span className='dot' aria-hidden='true'>
                                {isDone
                                    ? (<svg width='12' height='12' viewBox='0 0 24 24' fill='none'>
                                        <path d='M5 12l5 5L20 7' stroke='currentColor' strokeWidth='3' strokeLinecap='round' strokeLinejoin='round' />
                                    </svg>)
                                    : s.n}
                            </span>
                            <span className='label'>{s.label}</span>
                        </li>
                        {i < steps.length - 1 && <span className={`bar ${isDone ? 'filled' : ''}`} aria-hidden='true' />}
                    </React.Fragment>
                )
            })}
        </ol>
    )
}

// =============================================================================
// Inline stat card: icon plus number plus label so meaning is not colour-only.
// =============================================================================
const StatCard: React.FC<{
    value: React.ReactNode
    label: string
    tone: 'success' | 'error' | 'neutral'
    icon: React.ReactNode
}> = ({ value, label, tone, icon }) => {
    const styles = css`
    flex: 1 1 120px;
    min-width: 0;
    display: flex; align-items: center; gap: 10px;
    padding: 10px 12px;
    background: var(--ref-palette-neutral-100, #fff);
    border: 1px solid var(--ref-palette-neutral-600, #b5b5b5);
    border-radius: 8px;

    .icon {
      width: 28px; height: 28px;
      border-radius: 50%;
      display: flex; align-items: center; justify-content: center;
      color: #fff;
      flex-shrink: 0;
    }
    &.success .icon { background: var(--sys-color-success-main, #2e7d32); }
    &.error   .icon { background: var(--sys-color-error-main, #d32f2f); }
    &.neutral .icon { background: var(--sys-color-primary-main, #0079c1); }

    .text { display: flex; flex-direction: column; line-height: 1.2; }
    .v    { font-size: 18px; font-weight: 700; color: var(--ref-palette-neutral-1100, #1a1a1a); }
    .l    { font-size: 11px; color: var(--ref-palette-neutral-1000, #595959); }
  `
    return (
        <div css={styles} className={tone}>
            <span className='icon' aria-hidden='true'>{icon}</span>
            <span className='text'>
                <span className='v'>{value}</span>
                <span className='l'>{label}</span>
            </span>
        </div>
    )
}

// =============================================================================
// Widget
// =============================================================================
// `id` and `useMapWidgetIds` are spelled out because the pnpm-resolved typings
// leave them off AllWidgetProps. See the playbook, Section 12 item 3.
type WidgetProps = AllWidgetProps<IMConfig> & {
    id: string
    useMapWidgetIds?: string[]
    intl?: any
}

const Widget = (props: WidgetProps): React.ReactElement => {
  __setIntl((props as any).intl)
  __i18nIntl = (props as any).intl
    const { useMapWidgetIds, config, id: widgetId } = props

    // Resolved config that ALWAYS has every field, even when `config` arrives
    // undefined or as a partial ImmutableObject (which happens on the first
    // render of a fresh widget instance in ExB 1.21). Reading any field on this
    // is guaranteed to succeed, so downstream code can use `cfg.symbol.color`
    // etc. without null checks.
    const cfg: Config = React.useMemo(() => {
        const src = (config as unknown as Partial<Config> | undefined) ?? {}
        const srcSymbol = (src.symbol as Partial<Config['symbol']> | undefined) ?? {}
        return {
            ...DEFAULT_CONFIG,
            ...src,
            symbol: { ...DEFAULT_CONFIG.symbol, ...srcSymbol }
        }
    }, [config])

    const [state, setState] = React.useState<State>({
        phase: 'idle',
        table: null,
        mapping: { ...initialMapping(), mode: cfg.defaultAddressMode },
        progress: { completed: 0, total: 0 },
        results: null,
        resultMapping: null,
        error: null,
        jmv: null,
        layerInfo: null
    })

    const [isFailureReviewOpen, setFailureReviewOpen] = React.useState(false)
    const [isHelpOpen, setHelpOpen] = React.useState(false)
    /** File name of the last "Download unmatched" from the Results card. */
    const [quickExport, setQuickExport] = React.useState<string | null>(null)

    const beaconRef = React.useRef<BeaconHandle | null>(null)
    React.useEffect(() => { beaconRef.current = beacon.init(props) }, [])

    const abortRef = React.useRef<AbortController | null>(null)
    /** The zoom after a run. Aborted by the next run, Remove from map, and unmount. */
    const zoomAbortRef = React.useRef<AbortController | null>(null)
    const reviewTriggerRef = React.useRef<HTMLButtonElement>(null)
    const jmvRef = React.useRef<JimuMapView | null>(null)
    const failurePanelId = React.useId()

    // Layer ids carry the widget id, so two copies of this widget in one app
    // never remove each other's layers.
    const layerIdPrefix = `csv-geocoder-${widgetId}-`

    // -- Translation -----------------------------------------------------------
    const intl = props.intl
    const t = React.useCallback((key: string, values?: Record<string, string>): string => {
        const fallback = (defaultMessages as any)[key] ?? key
        try {
            return intl ? intl.formatMessage({ id: key, defaultMessage: fallback }, values) : fallback
        } catch {
            return fallback
        }
    }, [intl])

    // -- First-run hint --------------------------------------------------------
    // Namespaced by widget id so two copies do not share one dismissal. Reads
    // and writes are guarded because private browsing throws on both, and the
    // guide is not worth breaking a widget over.
    const hintKey = `csvGeocoder.helpHintDismissed.${widgetId}`
    const [showFirstRunHint, setShowFirstRunHint] = React.useState<boolean>(() => {
        try {
            return window.localStorage.getItem(hintKey) !== '1'
        } catch {
            return true
        }
    })

    const dismissHint = React.useCallback((): void => {
        setShowFirstRunHint(false)
        try {
            window.localStorage.setItem(hintKey, '1')
        } catch {
            /* private browsing */
        }
    }, [hintKey])

    // Opening the guide counts as answering the hint.
    const openHelp = React.useCallback((): void => {
        setHelpOpen(true)
        dismissHint()
    }, [dismissHint])

    // -- Geocoded points as data (off unless turned on in settings) -------------
    // Hands the matched points of a run to the widget's output data source, so a
    // Table, List or Chart set up in the builder fills in. An empty list empties
    // it. The map layer is separate and is not touched.
    const resultsAsData = resultsAsDataEnabled(config)
    const publishRunRef = React.useRef(0)
    const publishResults = React.useCallback(async (
        results: GeocodeResult[] | null,
        table: ParsedTable | null,
        mapping: FieldMapping | null
    ): Promise<void> => {
        if (!resultsAsData) return
        const run = ++publishRunRef.current
        try {
            const rows = buildResultRows(results, (objectId: number) => (
                table && mapping ? submittedAddress(table.rows[objectId], mapping) : ''
            ))
            const dsm = DataSourceManager.getInstance()
            const dsId = outputDataSourceId(widgetId)
            let ds: any = dsm.getDataSource(dsId)
            if (!ds) ds = await dsm.createDataSource(dsId)
            if (run !== publishRunRef.current) return
            if (!ds || typeof ds.setSourceFeatures !== 'function') return
            let features: any[] = []
            if (rows.length) {
                const [Graphic, Point] = await loadArcGISJSAPIModules(['esri/Graphic', 'esri/geometry/Point'])
                if (run !== publishRunRef.current) return
                features = rows.map(row => new Graphic({
                    geometry: new Point({ longitude: row.longitude, latitude: row.latitude, spatialReference: { wkid: 4326 } }),
                    attributes: row.attributes
                }))
            }
            await ds.setSourceFeatures(features, { geometryType: 'point' })
            ds.setStatus(DataSourceStatus.Unloaded)
            ds.setCountStatus(DataSourceStatus.Unloaded)
        } catch (e) {
            // An app saved before the setting was turned on has no output data source
            // yet; opening the widget settings and saving the app creates it.
            beaconRef.current?.error(e, 'results-data')
        }
    }, [resultsAsData, widgetId])
    // Start empty so a table wired to it shows no rows, not a loading state.
    React.useEffect(() => { void publishResults(null, null, null) }, [resultsAsData])

    // -- Help content ----------------------------------------------------------
    // Each flag is computed from the same check the UI itself uses, so the guide
    // never describes a control that is not on screen.
    const helpFeatures: HelpFeatures = React.useMemo(() => ({
        mapConnected: !!useMapWidgetIds?.length,
        zoomToResults: cfg.zoomToResults,
        replaceLayer: cfg.replacePreviousLayer,
        worldLocator: isWorldLocator(cfg.geocoderUrl || ''),
        resultsAsData: resultsAsData
    }), [useMapWidgetIds, cfg.zoomToResults, cfg.replacePreviousLayer, cfg.geocoderUrl, resultsAsData])

    const helpSections = React.useMemo(
        () => buildHelpSections(t, helpFeatures),
        [t, helpFeatures]
    )

    // The layer is deliberately NOT removed on unmount. It is the deliverable:
    // people close this widget's panel and keep working with the layer in the
    // Layer List, the attribute table and the other widgets. Remove from map is
    // the explicit way to take it off.
    hooks.useUnmount(() => {
        abortRef.current?.abort()
        zoomAbortRef.current?.abort()
    })

    // -- File handling ---------------------------------------------------------
    const onFile = async (file: File): Promise<void> => {
        beaconRef.current?.action('load')
        setFailureReviewOpen(false)
        setQuickExport(null)
        setState(s => ({ ...s, phase: 'parsing', error: null, results: null, resultMapping: null }))
        try {
            const table = await parseAddressFile(file)
            if (table.rows.length === 0) {
                setState(s => ({ ...s, phase: 'error', error: __t("fileEmptyNoRows") }))
                return
            }
            const guess = guessAddressMapping(table.fields)
            const mapping: FieldMapping = {
                mode: cfg.defaultAddressMode,
                singleField: guess.single,
                multi: guess.multi
            }
            setState(s => ({ ...s, phase: 'mapping', table, mapping }))
        } catch (e) {
            beaconRef.current?.error(e, 'load')
            setState(s => ({
                ...s,
                phase: 'error',
                error: `Could not read file: ${e instanceof Error ? e.message : String(e)}`
            }))
        }
    }

    const buildInputs = (table: ParsedTable, m: FieldMapping): GeocodeInput[] => {
        return table.rows.map((row, idx) => {
            if (m.mode === 'single') {
                const col = m.singleField ?? ''
                return { objectId: idx, address: row[col] ?? '' }
            }
            const out: { [K in AddressRole]?: string } = {}
            for (const role of Object.keys(m.multi) as AddressRole[]) {
                const col = m.multi[role]
                if (col) out[role] = row[col] ?? ''
            }
            return { objectId: idx, address: out }
        })
    }

    /**
     * Put the matched points on the map as a real client-side FeatureLayer, so
     * the results behave like any other layer in the app: Layer List entry,
     * attribute table, popups, and usable by the Filter, Select, Chart and
     * Table widgets. This is what replaced the download-and-Add-Data round trip.
     */
    const addResultsLayer = async (
        results: GeocodeResult[],
        table: ParsedTable
    ): Promise<LayerInfo | null> => {
        const jmv = jmvRef.current ?? state.jmv
        const map = jmv?.view?.map
        if (!map) return null

        if (cfg.replacePreviousLayer) removeOwnLayers(map, layerIdPrefix)

        const wanted = (cfg.layerTitle || '').trim() || titleFromFileName(table.fileName)
        const title = cfg.replacePreviousLayer ? wanted : uniqueTitle(map, wanted)

        const created = await createResultsLayer({
            table,
            results,
            symbol: cfg.symbol,
            title,
            id: `${layerIdPrefix}${Date.now()}`
        })
        if (!created) return null

        map.add(created.layer)

        if (cfg.zoomToResults) {
            zoomAbortRef.current?.abort()
            const zoomAc = new AbortController()
            zoomAbortRef.current = zoomAc
            void zoomToLayer(jmv.view, created.layer, created.count, zoomAc.signal)
        }

        return { title: created.title, count: created.count }
    }

    const onRunGeocode = async (): Promise<void> => {
        beaconRef.current?.action('geocode')
        if (!state.table) return
        setFailureReviewOpen(false)
        const validationError = validateMapping(state.mapping)
        if (validationError) {
            setState(s => ({ ...s, error: validationError }))
            return
        }
        // No map is fine: the run still produces the Results breakdown and the
        // address-check table, which is all an address check needs. The layer
        // step simply has nowhere to go.

        const runTable = state.table
        const runMapping: FieldMapping = {
            ...state.mapping,
            multi: { ...state.mapping.multi }
        }
        const inputs = buildInputs(runTable, runMapping)
        const ac = new AbortController()
        abortRef.current = ac
        zoomAbortRef.current?.abort()
        setQuickExport(null)

        setState(s => ({
            ...s,
            phase: 'geocoding',
            progress: { completed: 0, total: inputs.length },
            results: null,
            resultMapping: null,
            error: null
        }))

        try {
            const results = await geocodeBatch(inputs, {
                url: cfg.geocoderUrl,
                apiKey: cfg.apiKey || undefined,
                useProxy: cfg.useProxy === true,
                batchSize: cfg.batchSize,
                minScore: cfg.minScore,
                signal: ac.signal,
                onProgress: (completed, total) => {
                    setState(s => ({ ...s, progress: { completed, total } }))
                }
            })
            const layerInfo = await addResultsLayer(results, runTable)
            void publishResults(results, runTable, runMapping)
            setState(s => ({ ...s, phase: 'done', results, resultMapping: runMapping, layerInfo }))
        } catch (e) {
            // A cancel is the user's choice, not a failure: no error telemetry for it.
            if ((e as Error)?.name === 'AbortError') {
                setState(s => ({ ...s, phase: 'mapping', error: __t("geocodingCancelled") }))
                return
            }
            beaconRef.current?.error(e, 'geocode')
            setState(s => ({
                ...s,
                phase: 'error',
                error: __t("geocodingFailedMessage", { message: e instanceof Error ? e.message : String(e) })
            }))
        }
    }

    const onRemoveLayer = React.useCallback((): void => {
        beaconRef.current?.action('remove-layer')
        zoomAbortRef.current?.abort()
        const map = jmvRef.current?.view?.map
        removeOwnLayers(map, layerIdPrefix)
        void publishResults(null, null, null)
        setState(s => ({ ...s, layerInfo: null }))
    }, [layerIdPrefix, publishResults])

    // Clear empties the form only. Layers already on the map are left alone, so
    // somebody can geocode a second file without losing the first one.
    const onClear = (): void => {
        setFailureReviewOpen(false)
        setQuickExport(null)
        setState(s => ({
            ...s,
            phase: 'idle',
            table: null,
            results: null,
            resultMapping: null,
            error: null,
            progress: { completed: 0, total: 0 },
            mapping: { ...initialMapping(), mode: cfg.defaultAddressMode }
        }))
    }
    const onCancel = (): void => { abortRef.current?.abort() }

    const onExported = React.useCallback((format: string, scope: string): void => {
        beaconRef.current?.action('export', `${format}:${scope}`)
    }, [])
    const onExportError = React.useCallback((e: unknown, format: string): void => {
        beaconRef.current?.error(e, `export-${format}`)
    }, [])

    // One-click shortcut on the Results card: the to-do list of rows to
    // investigate, without going through the Export card.
    const onDownloadUnmatched = (): void => {
        if (!state.table || !state.results) return
        try {
            const mapping = state.resultMapping ?? state.mapping
            const blob = exportCSV(
                { table: state.table, mapping, minScore: cfg.minScore },
                filterByScope(state.results, 'unmatched')
            )
            const name = exportFileName(state.table.fileName, 'unmatched', '.csv')
            downloadBlob(blob, name)
            setQuickExport(name)
            onExported('csv', 'unmatched-quick')
        } catch (e) {
            onExportError(e, 'csv')
            setState(s => ({ ...s, error: `Could not export CSV: ${e instanceof Error ? e.message : String(e)}` }))
        }
    }

    const openFailureReview = React.useCallback((): void => {
        setFailureReviewOpen(true)
    }, [])

    const closeFailureReview = React.useCallback((): void => {
        setFailureReviewOpen(false)
        window.setTimeout(() => { reviewTriggerRef.current?.focus() }, 0)
    }, [])

    // -- Derived ---------------------------------------------------------------
    const statusCounts = React.useMemo(() => countByStatus(state.results ?? []), [state.results])
    const successCount = statusCounts.matched
    const failureCount = statusCounts.unmatched
    const matchRate = state.results && state.results.length > 0
        ? Math.round(100 * successCount / state.results.length)
        : 0
    const progressPct = state.progress.total > 0
        ? Math.round((state.progress.completed / state.progress.total) * 100)
        : 0
    const isBusy = state.phase === 'parsing' || state.phase === 'geocoding'

    // -- Styles ---------------------------------------------------------------
    const wrap = css`
    height: 100%; width: 100%; box-sizing: border-box;
    position: relative;
    overflow: hidden;
    font-family: inherit;
    color: var(--ref-palette-neutral-1100, #1a1a1a);
    background: var(--ref-palette-neutral-100, #fff);

    .widget-scroll {
      height: 100%; width: 100%; box-sizing: border-box;
      display: flex; flex-direction: column;
      padding: 14px; gap: 12px; overflow: auto;
    }
    .widget-scroll[hidden] { display: none; }

    .header-row {
      display: flex; align-items: center; justify-content: flex-end;
      min-height: 28px;
      margin-bottom: -6px;
    }

    .card {
      background: var(--ref-palette-neutral-200, #fafafa);
      border: 1px solid var(--ref-palette-neutral-500, #d0d0d0);
      border-radius: 10px;
      padding: 14px;
      display: flex; flex-direction: column; gap: 10px;
    }
    .card-head {
      display: flex; align-items: center; gap: 6px;
    }
    .card-title {
      margin: 0;
      font-size: 13px; font-weight: 600; line-height: 1.2;
      color: var(--ref-palette-neutral-1100, #1a1a1a);
    }
    .meta {
      font-size: 11px;
      color: var(--ref-palette-neutral-1100, #1a1a1a);
      opacity: 0.75;
    }

    .progress-track {
      width: 100%; height: 10px;
      background: var(--ref-palette-neutral-400, #e8e8e8);
      border: 1px solid var(--ref-palette-neutral-600, #b5b5b5);
      border-radius: 5px;
      overflow: hidden;
    }
    .progress-fill {
      height: 100%;
      background: var(--sys-color-primary-main, #0079c1);
      transition: width .2s ease;
    }
    .progress-text {
      display: flex; justify-content: space-between;
      font-size: 12px;
      color: var(--ref-palette-neutral-1100, #1a1a1a);
    }

    .stats { display: flex; gap: 10px; flex-wrap: wrap; }
    .breakdown {
      display: flex; flex-wrap: wrap; gap: 6px;
      margin: 0; padding: 0; list-style: none;
    }
    .breakdown li {
      display: inline-flex; align-items: center; gap: 5px;
      padding: 3px 8px;
      font-size: 11px; line-height: 1.3;
      border-radius: 999px;
      background: var(--ref-palette-neutral-100, #fff);
      border: 1px solid var(--ref-palette-neutral-600, #b5b5b5);
      color: var(--ref-palette-neutral-1100, #1a1a1a);
    }
    .breakdown li strong { font-weight: 700; }
    .review-actions {
      display: flex; justify-content: flex-end; gap: 8px; flex-wrap: wrap;
      padding-top: 2px;
    }
    .quick-done {
      font-size: 12px; line-height: 1.4;
      color: var(--sys-color-success-main, #2e7d32);
      overflow-wrap: anywhere;
    }

    /* Two rows, not one: a single flex row crushes the label to zero width at
       narrow widget sizes and paints the button over it. */
    .layer-note {
      display: flex; flex-direction: column; gap: 6px;
      padding: 9px 11px;
      border-radius: 8px;
      font-size: 12px; line-height: 1.45;
      background: color-mix(in srgb, var(--sys-color-primary-main, #0079c1) 8%, var(--ref-palette-neutral-100, #fff));
      border: 1px solid var(--ref-palette-neutral-500, #d0d0d0);
      border-left: 3px solid var(--sys-color-primary-main, #0079c1);
      color: var(--ref-palette-neutral-1100, #1a1a1a);
    }
    .layer-note .layer-line {
      display: flex; align-items: flex-start; gap: 8px;
      min-width: 0;
    }
    .layer-note .layer-name {
      font-weight: 600;
      overflow-wrap: anywhere;
    }
    .layer-note .layer-actions {
      display: flex; justify-content: flex-end;
    }

    .actions {
      display: flex; gap: 8px; justify-content: flex-end;
      padding-top: 4px;
      flex-wrap: wrap;
    }

    .btn {
      display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      min-height: 36px;
      padding: 7px 14px;
      font: 600 13px/1.2 inherit;
      border-radius: 6px;
      cursor: pointer;
      transition: background .12s ease, box-shadow .12s ease, border-color .12s ease;
      border: 1px solid transparent;
    }
    .btn:focus-visible {
      outline: 2px solid var(--sys-color-primary-main, #0079c1);
      outline-offset: 2px;
    }
    .btn[disabled] { opacity: 0.45; cursor: not-allowed; }

    .btn.primary {
      background: var(--sys-color-primary-main, #0079c1);
      color: #fff;
    }
    .btn.primary:hover:not([disabled]) {
      background: color-mix(in srgb, var(--sys-color-primary-main, #0079c1) 88%, #000);
    }
    .btn.secondary {
      background: var(--ref-palette-neutral-100, #fff);
      color: var(--ref-palette-neutral-1100, #1a1a1a);
      border-color: var(--ref-palette-neutral-600, #b5b5b5);
    }
    .btn.secondary:hover:not([disabled]) {
      background: var(--ref-palette-neutral-300, #f0f0f0);
    }
    .btn.small {
      min-height: 28px;
      padding: 4px 10px;
      font-size: 12px;
    }
    .btn.danger {
      background: var(--sys-color-error-main, #d32f2f);
      color: #fff;
    }

    .banner {
      display: flex; align-items: flex-start; gap: 10px;
      padding: 10px 12px;
      border-radius: 8px;
      font-size: 12px; line-height: 1.4;
    }
    .banner.error {
      background: color-mix(in srgb, var(--sys-color-error-main, #d32f2f) 10%, var(--ref-palette-neutral-100, #fff));
      border: 1px solid var(--sys-color-error-main, #d32f2f);
      color: var(--sys-color-error-main, #d32f2f);
    }
    .banner.warn {
      background: color-mix(in srgb, var(--sys-color-warning-main, #ed6c02) 10%, var(--ref-palette-neutral-100, #fff));
      border: 1px solid var(--sys-color-warning-main, #ed6c02);
      color: var(--ref-palette-neutral-1100, #1a1a1a);
    }
    .banner-icon { flex-shrink: 0; margin-top: 1px; }
    .banner button.close {
      margin-left: auto;
      width: 28px; height: 28px;
      display: inline-flex; align-items: center; justify-content: center;
      background: transparent; border: 1px solid transparent;
      border-radius: 4px;
      color: inherit; cursor: pointer; padding: 0;
      flex-shrink: 0;
    }
    .banner button.close:hover {
      background: rgba(0,0,0,0.06);
    }
    .banner button.close:focus-visible {
      outline: 2px solid currentColor;
      outline-offset: 2px;
    }

    /* Reduced motion */
    @media (prefers-reduced-motion: reduce) {
      .progress-fill, .btn, .banner button.close {
        transition: none;
      }
    }
    /* Forced colors / Windows high-contrast */
    @media (forced-colors: active) {
      .card { border-color: CanvasText; }
      .btn { border-color: CanvasText; }
      .btn:focus-visible { outline-color: Highlight; }
      .progress-track { border: 1px solid CanvasText; }
      .progress-fill { background: Highlight; }
      .banner { border-color: CanvasText; }
      .layer-note { border-color: CanvasText; }
      .breakdown li { border-color: CanvasText; }
    }
  `

    // Human-readable phase summary for screen readers via a polite live region.
    // Updates whenever phase changes so AT users hear "Reading file…",
    // "Geocoding…", "Geocoding complete, 32 of 40 matched." etc.
    const phaseAnnouncement = React.useMemo((): string => {
        switch (state.phase) {
            case 'parsing': return __t("readingFile")
            case 'mapping':
                return state.table
                    ? __t("fileLoadedToLocaleStringRowsReadyTo", { toLocaleString: state.table.rows.length.toLocaleString(__locale()) })
                    : ''
            case 'geocoding':
                return __t("geocodingToLocaleStringOfToLocaleString2", { toLocaleString: state.progress.completed.toLocaleString(__locale()), toLocaleString2: state.progress.total.toLocaleString(__locale()) })
            case 'done': {
                if (!state.results) return ''
                const base = __t("geocodingCompleteToLocaleStringOfToLocaleString2Matched", { toLocaleString: successCount.toLocaleString(__locale()), toLocaleString2: state.results.length.toLocaleString(__locale()) })
                return state.layerInfo
                    ? __t("baseAddedToTheMapAs", { base: base, title: state.layerInfo.title })
                    : base
            }
            case 'error': return state.error ?? __t("anErrorOccurred")
            default: return ''
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state.phase, state.results, state.layerInfo, state.progress.completed, state.progress.total])

    // Focus the error banner when one appears so AT and keyboard users notice it.
    const errorRef = React.useRef<HTMLDivElement>(null)
    React.useEffect(() => {
        if (state.error) errorRef.current?.focus()
    }, [state.error])

    // -- Render ----------------------------------------------------------------
    return (
        <main css={wrap} aria-label={t('addressGeocoder')}>
            <div
                className='widget-scroll'
                hidden={isFailureReviewOpen}
                aria-hidden={isFailureReviewOpen ? true : undefined}
            >
                {/* Polite live region, invisible: announces phase transitions. */}
                <span
                    role='status'
                    aria-live='polite'
                    aria-atomic='true'
                    style={{
                        position: 'absolute', width: 1, height: 1, padding: 0, margin: -1,
                        overflow: 'hidden', clip: 'rect(0,0,0,0)', whiteSpace: 'nowrap', border: 0
                    }}
                >{phaseAnnouncement}</span>

                {/* Map widget binding (renders nothing visible). */}
                {useMapWidgetIds && useMapWidgetIds.length > 0 && (
                    <JimuMapViewComponent
                        useMapWidgetId={useMapWidgetIds[0]}
                        onActiveViewChange={jmv => {
                            jmvRef.current = jmv ?? null
                            setState(s => ({ ...s, jmv: jmv ?? null }))
                        }}
                    />
                )}

                {/* Help button, top right of the widget. */}
                <div className='header-row'>
                    {props.config?.showHelp !== false && (
                        <Button
                            size='sm'
                            type='tertiary'
                            icon
                            onClick={openHelp}
                            title={t('helpTitle')}
                            aria-label={t('helpTitle')}
                            style={{ flexShrink: 0 }}
                        >
                            <CalciteIcon icon='question' scale='s' />
                        </Button>
                    )}
                </div>

                {props.config?.showHelp !== false && showFirstRunHint && (
                    <FirstRunHint
                        title={t('firstRunTitle')}
                        body={t('firstRunBody')}
                        linkLabel={t('firstRunHelpLink')}
                        dismissLabel={t('firstRunDismiss')}
                        onOpenHelp={openHelp}
                        onDismiss={dismissHint}
                    />
                )}

                <StepIndicator phase={state.phase} />

                {/* ------- 1. Upload --------------------------------------------- */}
                <section className='card' aria-labelledby='csvg-card-upload'>
                    <div className='card-head'>
                        <h3 id='csvg-card-upload' className='card-title'>{t('_1ChooseAFile')}</h3>
                        <Tooltip text={t('supportedFormatsCsvTsvTxtXlsx')} />
                    </div>
                    <FileUpload
                        onFile={onFile}
                        disabled={isBusy}
                        fileName={state.table?.fileName}
                    />
                </section>

                {/* ------- 2. Map fields ----------------------------------------- */}
                {state.table && (
                    <section className='card' aria-labelledby='csvg-card-map'>
                        <div className='card-head'>
                            <h3 id='csvg-card-map' className='card-title'>{t('_2MapAddressFields')}</h3>
                            <Tooltip text={t('pickWhichColumnSHoldThe')} />
                        </div>
                        <div className='meta'>
                            {t('rowsCountRowsFieldsCountColumns', { rowsCount: state.table.rows.length.toLocaleString(__locale()), fieldsCount: String(state.table.fields.length) })}
                        </div>
                        <FieldMapper
                            fields={state.table.fields}
                            value={state.mapping}
                            onChange={m => {
                                setState(s => ({ ...s, mapping: m, error: null }))
                            }}
                        />
                    </section>
                )}

                {/* ------- Error / warning banner --------------------------------- */}
                {state.error && (
                    <div
                        ref={errorRef}
                        className='banner error'
                        role='alert'
                        tabIndex={-1}
                    >
                        <svg className='banner-icon' width='16' height='16' viewBox='0 0 24 24' fill='none' aria-hidden='true' focusable='false'>
                            <path d='M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z' stroke='currentColor' strokeWidth='2' strokeLinecap='round' strokeLinejoin='round' />
                        </svg>
                        <span className='banner-text'>{state.error}</span>
                        <button
                            type='button'
                            className='close'
                            aria-label={t('dismissErrorMessage')}
                            onClick={() => { setState(s => ({ ...s, error: null })) }}
                        >
                            <svg width='14' height='14' viewBox='0 0 24 24' fill='none' aria-hidden='true' focusable='false'>
                                <path d='M6 6l12 12M18 6L6 18' stroke='currentColor' strokeWidth='2' strokeLinecap='round' />
                            </svg>
                        </button>
                    </div>
                )}

                {!useMapWidgetIds?.length && (
                    <div className='banner warn' role='status'>
                        <svg className='banner-icon' width='16' height='16' viewBox='0 0 24 24' fill='none' aria-hidden='true'>
                            <circle cx='12' cy='12' r='10' stroke='currentColor' strokeWidth='2' />
                            <path d='M12 8v4m0 4h.01' stroke='currentColor' strokeWidth='2' strokeLinecap='round' />
                        </svg>
                        <span className='banner-text'>{t('noMapWidgetIsConnectedAddresses')}</span>
                    </div>
                )}

                {/* ------- Geocoding progress ------------------------------------ */}
                {state.phase === 'geocoding' && (
                    <section className='card' aria-labelledby='csvg-card-progress'>
                        <div className='card-head'>
                            <h3 id='csvg-card-progress' className='card-title'>{t('geocoding')}</h3>
                        </div>
                        <div
                            className='progress-track'
                            role='progressbar'
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={progressPct}
                            aria-label={t('geocodingProgress')}
                        >
                            <div className='progress-fill' style={{ width: `${progressPct}%` }} />
                        </div>
                        <div className='progress-text' aria-live='polite'>
                            <span className='progress-count'>{state.progress.completed.toLocaleString(__locale())} {__t("uiOf")} {state.progress.total.toLocaleString(__locale())}</span>
                            <span className='progress-pct'>{progressPct}%</span>
                        </div>
                    </section>
                )}

                {/* ------- Results ------------------------------------------------ */}
                {state.phase === 'done' && state.results && (
                    <section className='card' aria-labelledby='csvg-card-results'>
                        <div className='card-head'>
                            <h3 id='csvg-card-results' className='card-title'>{t('_3Results')}</h3>
                        </div>
                        <div className='stats' role='group' aria-label={t('geocodingResultsSummary')}>
                            <StatCard
                                tone='success'
                                value={successCount.toLocaleString(__locale())}
                                label={t('matched')}
                                icon={
                                    <svg width='14' height='14' viewBox='0 0 24 24' fill='none'>
                                        <path d='M5 12l5 5L20 7' stroke='currentColor' strokeWidth='3' strokeLinecap='round' strokeLinejoin='round' />
                                    </svg>
                                }
                            />
                            <StatCard
                                tone='error'
                                value={failureCount.toLocaleString(__locale())}
                                label={t('failed')}
                                icon={
                                    <svg width='12' height='12' viewBox='0 0 24 24' fill='none'>
                                        <path d='M6 6l12 12M18 6L6 18' stroke='currentColor' strokeWidth='3' strokeLinecap='round' />
                                    </svg>
                                }
                            />
                            <StatCard
                                tone='neutral'
                                value={`${matchRate}%`}
                                label={t('matchRate')}
                                icon={
                                    <svg width='14' height='14' viewBox='0 0 24 24' fill='none'>
                                        <path d='M3 17l6-6 4 4 8-8M14 7h7v7' stroke='currentColor' strokeWidth='2' strokeLinecap='round' strokeLinejoin='round' />
                                    </svg>
                                }
                            />
                        </div>

                        {/* Why rows did not match, only the reasons that occurred. */}
                        {(failureCount > 0 || statusCounts.tied > 0) && (
                            <ul className='breakdown' aria-label={t('unmatchedRowsByReason')}>
                                {(['low-score', 'no-match', 'blank', 'error'] as const)
                                    .filter(k => statusCounts[k] > 0)
                                    .map(k => (
                                        <li key={k}>
                                            <strong>{statusCounts[k].toLocaleString(__locale())}</strong> {statusText(k)}
                                        </li>
                                    ))}
                                {statusCounts.tied > 0 && (
                                    <li key='tied' title={t('matchedButTheLocatorFoundMore')}>
                                        <strong>{statusCounts.tied.toLocaleString(__locale())}</strong> {t('matchedWithATie')}
                                    </li>
                                )}
                            </ul>
                        )}

                        {/* The whole point of the FeatureLayer: say where the results
                            went, in the words the Layer List uses. */}
                        {state.layerInfo && (
                            <div className='layer-note' role='status'>
                                <div className='layer-line'>
                                    <svg width='15' height='15' viewBox='0 0 24 24' fill='none' aria-hidden='true' focusable='false' style={{ flexShrink: 0, marginTop: 1 }}>
                                        <path d='M12 2l9 5-9 5-9-5 9-5z' stroke='currentColor' strokeWidth='2' strokeLinejoin='round' />
                                        <path d='M3 12l9 5 9-5M3 17l9 5 9-5' stroke='currentColor' strokeWidth='2' strokeLinejoin='round' />
                                    </svg>
                                    <span>
                                        {t('addedToTheMapAs')} <span className='layer-name'>{state.layerInfo.title}</span>{t('openItFromTheMapS')}
                                    </span>
                                </div>
                                <div className='layer-actions'>
                                    <button
                                        type='button'
                                        className='btn secondary small'
                                        onClick={onRemoveLayer}
                                    >{t('removeFromMap')}</button>
                                </div>
                            </div>
                        )}

                        {failureCount > 0 && (
                            <div className='review-actions'>
                                <button
                                    ref={reviewTriggerRef}
                                    type='button'
                                    className='btn secondary'
                                    aria-haspopup='dialog'
                                    aria-controls={failurePanelId}
                                    aria-expanded={isFailureReviewOpen}
                                    onClick={openFailureReview}
                                >
                                    <svg width='14' height='14' viewBox='0 0 24 24' fill='none' aria-hidden='true' focusable='false'>
                                        <path d='M4 5h16M4 12h16M4 19h10' stroke='currentColor' strokeWidth='2' strokeLinecap='round' />
                                    </svg>
                                    {t('reviewUnmatchedFailureCount', { failureCount: failureCount.toLocaleString(__locale()) })}
                                </button>
                                <button
                                    type='button'
                                    className='btn secondary'
                                    onClick={onDownloadUnmatched}
                                    aria-label={t('downloadTheFailureCountUnmatchedRowsAs', { failureCount: failureCount.toLocaleString(__locale()) })}
                                >
                                    <svg width='14' height='14' viewBox='0 0 24 24' fill='none' aria-hidden='true' focusable='false'>
                                        <path d='M12 3v12m0 0l-5-5m5 5l5-5M4 21h16' stroke='currentColor' strokeWidth='2' strokeLinecap='round' strokeLinejoin='round' />
                                    </svg>
                                    {t('downloadUnmatched')}
                                </button>
                            </div>
                        )}
                        {quickExport && (
                            <span className='quick-done' role='status'>{t('downloaded')} <strong>{quickExport}</strong></span>
                        )}
                    </section>
                )}

                {/* ------- 4. Export ---------------------------------------------- */}
                {state.phase === 'done' && state.results && state.table && (
                    <section className='card' aria-labelledby='csvg-card-export'>
                        <div className='card-head'>
                            <h3 id='csvg-card-export' className='card-title'>{t('_4Export')}</h3>
                            <Tooltip text={t('addressCheckTableEveryRowWith')} />
                        </div>
                        <ExportBar
                            table={state.table}
                            results={state.results}
                            mapping={state.resultMapping ?? state.mapping}
                            symbolColor={cfg.symbol.color}
                            locatorUrl={cfg.geocoderUrl}
                            minScore={cfg.minScore}
                            onExported={onExported}
                            onExportError={onExportError}
                        />
                    </section>
                )}

                {/* ------- Actions ------------------------------------------------ */}
                <div className='actions'>
                    {state.phase === 'geocoding'
                        ? (
                            <button type='button' className='btn danger' onClick={onCancel}>
                                {t('cancel')}
                            </button>
                        )
                        : (
                            <React.Fragment key='idle-actions'>
                                <button
                                    type='button'
                                    className='btn secondary'
                                    onClick={onClear}
                                    disabled={!state.table}
                                >{t('clear')}</button>
                                <button
                                    type='button'
                                    className='btn primary'
                                    onClick={() => { void onRunGeocode() }}
                                    disabled={!state.table || isBusy}
                                    aria-describedby={!state.jmv ? 'csvg-no-map-hint' : undefined}
                                >
                                    <svg width='14' height='14' viewBox='0 0 24 24' fill='none' aria-hidden='true'>
                                        <path d='M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0118 0z' stroke='currentColor' strokeWidth='2' />
                                        <circle cx='12' cy='10' r='3' stroke='currentColor' strokeWidth='2' />
                                    </svg>
                                    {t('geocode')}
                                </button>
                            </React.Fragment>
                        )}
                </div>

                {/* sr-only hint for the disabled state of Geocode */}
                <span
                    id='csvg-no-map-hint'
                    style={{
                        position: 'absolute', width: 1, height: 1, padding: 0, margin: -1,
                        overflow: 'hidden', clip: 'rect(0,0,0,0)', whiteSpace: 'nowrap', border: 0
                    }}
                >{t('noMapIsConnectedSoResults')}</span>
            </div>

            {isFailureReviewOpen && state.table && state.results && (
                <FailureReviewPanel
                    panelId={failurePanelId}
                    table={state.table}
                    results={state.results}
                    mapping={state.resultMapping ?? state.mapping}
                    minScore={cfg.minScore}
                    onClose={closeFailureReview}
                    onExported={count => { onExported('csv', `unmatched-panel:${count}`) }}
                />
            )}

            <HelpPopup
                open={isHelpOpen}
                onClose={() => { setHelpOpen(false) }}
                sections={helpSections}
                title={t('helpTitle')}
                intro={t('helpIntro')}
                searchPlaceholder={t('helpSearchPlaceholder')}
                noMatches={t('helpNoMatches')}
                closeLabel={t('close')}
            />
        </main>
    )
}

export default Widget

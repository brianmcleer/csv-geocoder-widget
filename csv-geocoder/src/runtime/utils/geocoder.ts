/**
 * Thin wrapper around Esri's Locator REST endpoints.
 *
 * Batches go to geocodeAddresses through the Maps SDK's esri/request rather
 * than a plain fetch, so:
 *   - a secured locator runs as the signed-in user: the SDK's IdentityManager
 *     adds the portal credential the app already holds, or asks the user to
 *     sign in. Nobody has to save a token in the app to reach a City locator.
 *   - the app's proxy rules apply, and the widget's "Use the app's proxy"
 *     setting forces the proxy for the locator.
 *   - batches stay larger than addressToLocations() allows, and each record
 *     still reports why it failed (score below threshold, quota, and so on).
 *
 * Every record comes back with a `status` code so the address-check table
 * export and the Results breakdown can say WHY a row did not match, not just
 * that it did not.
 */
import { loadArcGISJSAPIModules } from 'jimu-arcgis'
import { type AddressRole } from '../../config'

export interface GeocodeInput {
  /** Index into the original row table, used to merge results back onto the row. */
  objectId: number
  /** Either a single-line address string or an object keyed by Locator field names. */
  address: string | Partial<Record<AddressRole, string>>
}

export interface GeocodePoint {
  x: number
  y: number
  longitude: number
  latitude: number
  spatialReference: { wkid: number }
}

/**
 * Outcome of one record.
 *  - matched:   a candidate at or above the minimum score; has a point.
 *  - low-score: the locator found a candidate, but below the minimum score.
 *  - no-match:  the locator returned no usable candidate (Status U, or nothing).
 *  - blank:     the mapped address columns were empty, so nothing was sent.
 *  - error:     the request for this record's batch failed (HTTP, token, quota).
 */
export type MatchStatus = 'matched' | 'low-score' | 'no-match' | 'blank' | 'error'

export interface GeocodeResult {
  objectId: number
  point: GeocodePoint | null
  score: number
  matchAddress: string
  status: MatchStatus
  /** Locator's own Status attribute: M (matched), T (tied), U (unmatched). */
  locatorStatus?: string
  /** Locator's Addr_type, e.g. PointAddress, StreetAddress, Locality. */
  addrType?: string
  /** Reason the record failed, if any. */
  error?: string
}

export interface GeocodeOptions {
  url: string
  apiKey?: string
  batchSize: number
  minScore: number
  /** Called after every batch so the UI can update a progress bar. */
  onProgress?: (completed: number, total: number) => void
  /** Used to short-circuit if the user cancels. */
  signal?: AbortSignal
  /** Send every locator request through the app's configured proxy. */
  useProxy?: boolean
  /**
   * The request function. Defaults to the Maps SDK's esri/request; tests pass
   * their own. Same contract: resolves to { data }, rejects with a name of
   * AbortError when cancelled.
   */
  request?: RequestFn
}

/** The slice of esri/request this module uses. */
export type RequestFn = (url: string, options: {
  method: 'post'
  query: Record<string, string>
  responseType: 'json'
  signal?: AbortSignal
  useProxy?: boolean
}) => Promise<{ data: any }>

let sdkRequest: RequestFn | null = null

/** esri/request, loaded once through Experience Builder's module loader. */
async function loadSdkRequest (): Promise<RequestFn> {
  if (!sdkRequest) {
    const [esriRequest] = await loadArcGISJSAPIModules(['esri/request'])
    sdkRequest = esriRequest as RequestFn
  }
  return sdkRequest
}

/**
 * One readable line from whatever the request rejected with. esri/request
 * rejects with an esri Error whose details carry the HTTP status and the
 * service's own error, for example 498 Invalid token.
 */
export function requestErrorMessage (e: any): string {
  const d = e?.details
  const code = d?.messageCode ?? d?.httpStatus ?? d?.error?.code
  const msg = (e?.message as string) || d?.error?.message || String(e)
  return code && String(msg).indexOf(String(code)) < 0 ? `${code}: ${msg}` : String(msg)
}

interface GeocodeAddressesResponse {
  spatialReference?: { wkid: number, latestWkid?: number }
  locations?: Array<{
    address: string
    location: { x: number | string, y: number | string }
    score: number
    attributes: { ResultID: number, Status?: string, Addr_type?: string, [k: string]: unknown }
  }>
  error?: { code: number, message: string }
}

/**
 * Encode a batch into the records JSON the geocodeAddresses endpoint expects.
 * See https://developers.arcgis.com/rest/geocode/api-reference/geocoding-geocode-addresses.htm
 */
function encodeBatch (inputs: GeocodeInput[]): string {
  return JSON.stringify({
    records: inputs.map(i => ({
      attributes:
        typeof i.address === 'string'
          ? { OBJECTID: i.objectId, SingleLine: i.address }
          : { OBJECTID: i.objectId, ...i.address }
    }))
  })
}

/** Split an array into fixed-size chunks. */
function chunk<T> (arr: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

/**
 * True when there is nothing to send. A blank row would spend a locator call
 * (and on the world locator, a credit) to learn nothing, so it is reported
 * as "blank" without a request.
 */
export function isBlankInput (input: GeocodeInput): boolean {
  if (typeof input.address === 'string') return input.address.trim() === ''
  return Object.values(input.address).every(v => (v ?? '').trim() === '')
}

function toNumber (v: number | string | undefined): number {
  return typeof v === 'number' ? v : Number(v)
}

export async function geocodeBatch (
  inputs: GeocodeInput[],
  opts: GeocodeOptions
): Promise<GeocodeResult[]> {
  const { url, apiKey, batchSize, minScore, onProgress, signal, useProxy } = opts
  const endpoint = `${url.replace(/\/+$/, '')}/geocodeAddresses`
  const out: GeocodeResult[] = []
  let completed = 0

  // Blank rows are settled up front and never sent.
  const toSend: GeocodeInput[] = []
  for (const i of inputs) {
    if (isBlankInput(i)) {
      out.push({
        objectId: i.objectId,
        point: null,
        score: 0,
        matchAddress: '',
        status: 'blank',
        error: 'Address columns are blank'
      })
      completed++
    } else {
      toSend.push(i)
    }
  }
  if (completed > 0) onProgress?.(completed, inputs.length)

  const batches = chunk(toSend, Math.max(1, batchSize))
  const request = toSend.length > 0 ? (opts.request ?? await loadSdkRequest()) : null

  for (const batch of batches) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')

    const query: Record<string, string> = {
      f: 'json',
      addresses: encodeBatch(batch),
      outSR: '4326'
    }
    // An app-saved key is only a fallback for a locator nobody signs in to.
    // It goes in the POST body, never the address. Without one, esri/request
    // supplies the signed-in user's token for a secured locator.
    if (apiKey) query.token = apiKey

    let data: GeocodeAddressesResponse
    try {
      const res = await request(endpoint, {
        method: 'post',
        query,
        responseType: 'json',
        signal,
        ...(useProxy ? { useProxy: true } : {})
      })
      data = (res?.data ?? {}) as GeocodeAddressesResponse
    } catch (e) {
      // A cancel must stop the run, not be recorded as a failed batch.
      if ((e as Error)?.name === 'AbortError' || signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError')
      }
      // Whole-batch failure -> mark every record in the batch as errored.
      const msg = requestErrorMessage(e)
      for (const i of batch) {
        out.push({
          objectId: i.objectId, point: null, score: 0, matchAddress: '', status: 'error', error: msg
        })
      }
      completed += batch.length
      onProgress?.(completed, inputs.length)
      continue
    }

    if (data.error) {
      for (const i of batch) {
        out.push({
          objectId: i.objectId,
          point: null,
          score: 0,
          matchAddress: '',
          status: 'error',
          error: `${data.error.code}: ${data.error.message}`
        })
      }
      completed += batch.length
      onProgress?.(completed, inputs.length)
      continue
    }

    type GeocodeLocation = NonNullable<GeocodeAddressesResponse['locations']>[number]
    const byId = new Map<number, GeocodeLocation>()
    for (const loc of data.locations ?? []) {
      byId.set(loc.attributes.ResultID as number, loc)
    }

    for (const i of batch) {
      const loc = byId.get(i.objectId)
      const locatorStatus = typeof loc?.attributes?.Status === 'string' ? loc.attributes.Status : undefined
      const addrType = typeof loc?.attributes?.Addr_type === 'string' ? loc.attributes.Addr_type : undefined
      const x = toNumber(loc?.location?.x)
      const y = toNumber(loc?.location?.y)

      // Status U, or a location of NaN, is the locator saying "no match". Without
      // this check a minimum score of 0 would put an unmatched row on the map at NaN.
      const usable = !!loc && locatorStatus !== 'U' && Number.isFinite(x) && Number.isFinite(y)

      if (!usable) {
        out.push({
          objectId: i.objectId,
          point: null,
          score: loc?.score ?? 0,
          matchAddress: loc?.address ?? '',
          status: 'no-match',
          locatorStatus,
          addrType,
          error: 'No candidate returned'
        })
        continue
      }

      if (loc.score < minScore) {
        out.push({
          objectId: i.objectId,
          point: null,
          score: loc.score,
          matchAddress: loc.address ?? '',
          status: 'low-score',
          locatorStatus,
          addrType,
          error: `Score ${loc.score.toFixed(0)} below threshold ${minScore}`
        })
        continue
      }

      out.push({
        objectId: i.objectId,
        point: {
          x,
          y,
          longitude: x,
          latitude: y,
          spatialReference: { wkid: 4326 }
        },
        score: loc.score,
        matchAddress: loc.address,
        status: 'matched',
        locatorStatus,
        addrType
      })
    }

    completed += batch.length
    onProgress?.(completed, inputs.length)
  }

  // Back in source order, since blank rows were settled first.
  out.sort((a, b) => a.objectId - b.objectId)
  return out
}

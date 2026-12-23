/**
 * Geocoded points as data (off unless turned on in settings).
 *
 * The widget already adds the matched points to the map as a layer, but that
 * layer only exists after somebody runs a file, and its columns change with
 * every file. So an app builder cannot point a Table, List or Chart at it
 * ahead of time. With the setting on, the widget also publishes the matched
 * points of the last run as one Experience Builder output data source with a
 * fixed set of fields, which can be wired up in the builder like any layer.
 *
 * This file decides what each record holds. Pure logic: no Experience Builder
 * or Maps SDK code, so it is unit tested (tests/result-records.test.cjs). The
 * widget does the framework calls.
 */

/** Off for any value but true, so apps saved before the setting existed are unchanged. */
export function resultsAsDataEnabled (config: any): boolean {
  return !!config && config.publishResultsAsData === true
}

/** Id of the output data source. The settings panel creates it under this id. */
export function outputDataSourceId (widgetId: string): string {
  return `${widgetId}-geocoded-points`
}

/** Field names of every record, in display order. */
export const FIELD_OBJECTID = 'OBJECTID'
export const FIELD_ROW = 'SourceRow'
export const FIELD_ADDRESS = 'Address'
export const FIELD_MATCH = 'MatchAddress'
export const FIELD_SCORE = 'MatchScore'
export const RECORD_FIELDS = [FIELD_OBJECTID, FIELD_ROW, FIELD_ADDRESS, FIELD_MATCH, FIELD_SCORE]

/** The parts of a geocode result this file reads. */
export interface ResultLike {
  objectId: number
  point: { longitude: number, latitude: number } | null
  score: number
  matchAddress: string
}

export interface ResultRow {
  longitude: number
  latitude: number
  attributes: { [field: string]: any }
}

const clip = (v: any, max: number): string => {
  const s = v === null || v === undefined ? '' : String(v)
  return s.length > max ? s.slice(0, max) : s
}

const isNumber = (v: any): boolean => typeof v === 'number' && isFinite(v)

/**
 * Turn a run's results into the rows of the data source: matched points only,
 * the same ones the map layer shows. `addressOf` gives the address that was sent
 * for a result's row in the file. SourceRow is the row number in the uploaded
 * spreadsheet with headings as row 1, the same as SOURCE_ROW in the exports.
 */
export function buildResultRows (results: ResultLike[] | null | undefined, addressOf: (objectId: number) => string): ResultRow[] {
  const out: ResultRow[] = []
  for (const r of results || []) {
    const p = r?.point
    if (!p || !isNumber(p.longitude) || !isNumber(p.latitude)) continue
    let address = ''
    try { address = addressOf(r.objectId) } catch (e) { address = '' }
    out.push({
      longitude: p.longitude,
      latitude: p.latitude,
      attributes: {
        [FIELD_OBJECTID]: out.length + 1,
        [FIELD_ROW]: isNumber(r.objectId) ? r.objectId + 2 : null,
        [FIELD_ADDRESS]: clip(address, 512),
        [FIELD_MATCH]: clip(r.matchAddress, 512),
        [FIELD_SCORE]: isNumber(r.score) ? r.score : null
      }
    })
  }
  return out
}

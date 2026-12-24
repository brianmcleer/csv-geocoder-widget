/* Geocoded points as data: what each record holds, and that the feature is off unless turned on. */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { loadTs, root } = require('./load-ts.cjs')
const R = loadTs('src/runtime/utils/result-records.ts')
const read = f => fs.readFileSync(path.join(root, f), 'utf8')

const hit = (objectId, lon, lat, score, matchAddress) => ({ objectId, point: { longitude: lon, latitude: lat }, score, matchAddress, status: 'matched' })
const miss = objectId => ({ objectId, point: null, score: 0, matchAddress: '', status: 'unmatched' })
const sent = ['250 N 5th St', '1 Nowhere Rd', '333 West Ave']

test('off unless the setting is exactly true', () => {
  for (const c of [undefined, null, {}, { publishResultsAsData: false }, { publishResultsAsData: 'true' }, { publishResultsAsData: 1 }]) {
    assert.equal(R.resultsAsDataEnabled(c), false)
  }
  assert.equal(R.resultsAsDataEnabled({ publishResultsAsData: true }), true)
})

test('the default config leaves it off', () => {
  assert.equal(JSON.parse(read('config.json')).publishResultsAsData, undefined)
  assert.doesNotMatch(read('src/config.ts').split('export const DEFAULT_CONFIG')[1], /publishResultsAsData/)
})

test('one data source id per widget', () => {
  assert.equal(R.outputDataSourceId('widget_12'), 'widget_12-geocoded-points')
  assert.notEqual(R.outputDataSourceId('widget_1'), R.outputDataSourceId('widget_2'))
})

test('matched results become rows; unmatched ones are left out', () => {
  const rows = R.buildResultRows([hit(0, -108.56, 39.07, 98.5, '250 N 5TH ST'), miss(1), hit(2, -108.6, 39.08, 91, '333 WEST AVE')], i => sent[i])
  assert.equal(rows.length, 2)
  assert.deepEqual(rows[0], { longitude: -108.56, latitude: 39.07, attributes: { OBJECTID: 1, SourceRow: 2, Address: '250 N 5th St', MatchAddress: '250 N 5TH ST', MatchScore: 98.5 } })
  assert.deepEqual(rows[1].attributes, { OBJECTID: 2, SourceRow: 4, Address: '333 West Ave', MatchAddress: '333 WEST AVE', MatchScore: 91 })
  assert.deepEqual(Object.keys(rows[0].attributes), R.RECORD_FIELDS)
})

test('nothing to publish gives an empty list', () => {
  for (const bad of [null, undefined, [], [miss(0)], [null]]) assert.deepEqual(R.buildResultRows(bad, () => ''), [])
})

test('a point with a bad coordinate is left out', () => {
  const rows = R.buildResultRows([hit(0, NaN, 39, 90, 'a'), hit(1, -108, undefined, 90, 'b'), hit(2, -108, 39, 90, 'c')], () => 'x')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].attributes.OBJECTID, 1)
  assert.equal(rows[0].attributes.SourceRow, 4)
})

test('a failing address lookup, a missing score and long text do not break a row', () => {
  const rows = R.buildResultRows([{ objectId: 0, point: { longitude: 1, latitude: 2 }, score: undefined, matchAddress: 'M'.repeat(900) }], () => { throw new Error('no row') })
  assert.equal(rows[0].attributes.Address, '')
  assert.equal(rows[0].attributes.MatchScore, null)
  assert.equal(rows[0].attributes.MatchAddress.length, 512)
})

test('record logic stays free of imports and of the browser', () => {
  const source = read('src/runtime/utils/result-records.ts')
  assert.doesNotMatch(source, /^\s*import\s/m)
  assert.doesNotMatch(source, /\brequire\s*\(|\bwindow\b|\bdocument\b/)
})

test('the widget publishes only when the setting is on, after a run and on Remove from map', () => {
  const w = read('src/runtime/widget.tsx')
  assert.match(w, /if \(!resultsAsData\) return/)
  assert.match(w, /await addResultsLayer\(results, runTable\)\n\s+void publishResults\(results, runTable, runMapping\)/)
  assert.match(w, /removeOwnLayers\(map, layerIdPrefix\)\n\s+void publishResults\(null, null, null\)/)
})

test('settings create the data source with the box ticked and remove it without', () => {
  const s = read('src/setting/setting.tsx')
  assert.match(s, /set\('publishResultsAsData' as any, on\) \}, on \? resultOutputDataSources\(\) : \[\]\)/)
  assert.match(s, /checked=\{resultsAsDataEnabled\(config\)\}/)
  assert.doesNotMatch(s, /from ['"](?:esri\/|@arcgis\/)/)
})

test('the help line shows only with the setting on', () => {
  const { buildHelpSections } = loadTs('src/runtime/helpSections.ts')
  const body = on => buildHelpSections(k => k, { mapConnected: true, zoomToResults: true, replaceLayer: true, worldLocator: false, resultsAsData: on }).find(s => s.key === 'layer').body
  assert.ok(body(true).includes('helpLayerData'))
  assert.ok(!body(false).includes('helpLayerData'))
  assert.ok(!body(undefined).includes('helpLayerData'))
})

test('every new translation key exists in English', () => {
  const runtime = loadTs('src/runtime/translations/default.ts').default
  const setting = loadTs('src/setting/translations/default.ts').default
  assert.equal(typeof runtime.helpLayerData, 'string')
  for (const k of ['resultsAsData', 'resultsAsDataHint', 'dataPoints', 'fieldRow', 'fieldAddress', 'fieldMatch', 'fieldScore']) assert.equal(typeof setting[k], 'string', k)
})

test('manifest, package and lock versions agree and the changelog has the entry', () => {
  const v = JSON.parse(read('manifest.json')).version
  assert.equal(JSON.parse(read('package.json')).version, v)
  const lock = JSON.parse(read('package-lock.json'))
  assert.equal(lock.version, v)
  assert.equal(lock.packages[''].version, v)
  // Plain text search, so the version needs no escaping for a pattern.
  assert.ok(read('CHANGELOG.md').includes('## ' + v + ' '), 'changelog entry for ' + v)
})

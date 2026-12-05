# csv-geocoder-widget

[![License](https://img.shields.io/github/license/brianmcleer/csv-geocoder-widget)](LICENSE) [![Release](https://img.shields.io/github/v/release/brianmcleer/csv-geocoder-widget?display_name=tag)](https://github.com/brianmcleer/csv-geocoder-widget/releases) [![Issues](https://img.shields.io/github/issues/brianmcleer/csv-geocoder-widget)](https://github.com/brianmcleer/csv-geocoder-widget/issues)

GitHub home of the **CSV Geocoder** custom widget for ArcGIS Experience Builder.

The widget lets users upload a CSV or Excel file of addresses, map columns to address fields, geocode against a configurable Esri Locator service, display matched points on a connected Map widget, and export the results as GeoJSON, KML, or Shapefile.

For full feature, install, and configuration documentation, see [`csv-geocoder/README.md`](csv-geocoder/README.md).

## Download

Grab the latest release from the [Releases](https://github.com/brianmcleer/csv-geocoder-widget/releases) page, or clone this repository and use the `csv-geocoder/` subfolder.

The same `.zip` is also attached to the Esri Community post linked below.

### The release zip and the editor shims

The zip is the widget only. The Visual Studio type shims in the repo (`csv-geocoder/src/exb-editor-shims.d.ts`) are left out on purpose: their ambient `declare module` blocks are not file-scoped and would rewrite the react, jimu and esri types for every other widget in your `your-extensions` folder.

If you clone the repository instead of using the zip, delete `csv-geocoder/src/exb-editor-shims.d.ts` before building; nothing else depends on it.

## Repository layout

```
csv-geocoder-widget/
├── README.md                <- this file (GitHub landing page)
├── LICENSE                  <- Apache-2.0
├── .gitignore
├── publish.ps1              <- automation: sync from EB, push, cut release
└── csv-geocoder/            <- the widget; drop this folder into your-extensions/widgets
    ├── package.json
    ├── package-lock.json    <- generated in the real EB environment
    ├── manifest.json
    ├── config.json
    ├── icon.svg
    ├── README.md            <- widget-level install + usage docs
    ├── LICENSE
    ├── .gitignore
    ├── .npmignore
    └── src/ ...
```

## Install (downstream users)

1. Place the `csv-geocoder/` folder directly inside your EB install at `client/your-extensions/widgets/csv-geocoder/` so `manifest.json` sits directly inside that folder, not nested.
2. From the `client` folder, run `pnpm install` (Experience Builder 1.21 and later) or `npm install` (1.20 and earlier). EB picks up the widget's dependencies from its `package.json` automatically.
3. Run `pnpm start` (`npm start` on 1.20 and earlier), then add the widget to a page that has a Map widget.

Full steps are in [`csv-geocoder/README.md`](csv-geocoder/README.md), including settings, usage, and troubleshooting.

## Publishing (maintainer)

This repo follows the City of Grand Junction widget-publishing convention (see the GIS Division handoff playbook). The `publish.ps1` script automates the workflow:

1. Edit the three variables at the top of `publish.ps1`:
   - `$WidgetName` - the widget folder name (default `csv-geocoder`)
   - `$RepoName` - the GitHub repo name (default `csv-geocoder-widget`)
   - `$EBClient` - the local path to the EB `client` folder
2. From the repo root, run:

   ```
   powershell -ExecutionPolicy Bypass -File .\publish.ps1
   ```

   The script pulls the widget folder from EB, strips `node_modules` and `.vs`, commits, and pushes. On the first run it initializes git and creates the GitHub repo via the `gh` CLI.

3. To cut a downloadable release, add the `-Release` flag with a version tag:

   ```
   powershell -ExecutionPolicy Bypass -File .\publish.ps1 -Release v1.0.0
   ```

   This creates the git tag, builds a zip of the `csv-geocoder/` subfolder, and uploads it as the release asset.

### Version tag rules

- Bug fix: `v1.0.1`, `v1.0.2`
- New feature: `v1.1.0`, `v1.2.0`
- Major change: `v2.0.0`

## Esri Community

Discussion, screenshots, and downloadable zip attachments live on the Esri Community thread:

https://community.esri.com/t5/experience-builder-custom-widgets/csv-geocoder-widget/ba-p/1708724

<!-- exb-i18n:languages -->
## Languages

The widget follows the Experience Builder app language: the ArcGIS profile language, the browser, `?locale=xx` in the URL, or the Language Switcher widget. Interface text lives in `src/runtime/translations/default.ts` (and `src/setting/translations/default.ts` for the settings panel), with language files for all 39 Experience Builder locales made by [exb-i18n-kit](https://github.com/brianmcleer/exb-i18n-kit).

- Esri's own Experience Builder translations are used first, so shared words match the out-of-the-box widgets.
- Other strings come from the kit's shared translation memory. Machine translations are marked for review.
- Anything not translated yet shows in English.
- Coverage per language: `csv-geocoder/i18n/STATUS.md`.
- To fix a translation for every widget that uses it, open a pull request on `memory/<locale>.json` in exb-i18n-kit.

## License

Apache-2.0. Copyright 2026 City of Grand Junction, CO. See [LICENSE](LICENSE).

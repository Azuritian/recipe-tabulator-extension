# Recipe Tabulator

Recipe Tabulator is a Chrome extension (Manifest V3) that turns a recipe page into a structured tabular recipe table. Ingredients sit on the left, each cooking step gets its own column, tools and partial amounts appear inside the step cells that use them, and setup and storage rows span the table.

**Version:** 1.0.0

**License:** [MIT](./LICENSE)

## What it does

- Reads the recipe on the current page and shows a tabular cooking table.
- Offers three parsing modes:
  - On-device parser with no AI and no API key
  - Google Gemini, using your own API key
  - xAI Grok, using your own API key
- Previews the table in the side panel.
- Saves recipes to a local dashboard.
- Includes a built-in table editor for titles, ingredients, steps, amounts, and notes.

## Install unpacked

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select this repository root (the folder that contains `manifest.json`).
4. Click the extension icon, then **Settings** (or open Options from the extensions page).
5. Choose how recipes are read:
   - **On this device, no AI** — Recipe Tabulator parses the page locally. Nothing is sent to Gemini or xAI.
   - **Use my API key** — choose **Google Gemini** or **xAI Grok**, paste a [Gemini API key](https://aistudio.google.com/apikey) or an [xAI API key](https://console.x.ai/), then save. A Grok, X, or SuperGrok subscription is not API access, and API use may be billed by the provider. Each provider keeps its own key.
6. Open a recipe page and click **Extract recipe**. The side panel shows matching recipes, a picker when several recipes exist, or “No recipe found,” then builds the table.

## Tests

```bash
npm install
npx playwright install chromium
npm test
```

## Project layout

```
manifest.json          MV3 manifest
service-worker.js      Background (open panel / dashboard / options)
popup/                 Toolbar popup
sidepanel/             Working results panel
dashboard/             Saved recipes
edit/                  Built-in table editor
options/               Parsing mode and API key settings
lib/                   Shared modules (extract, parse, llm, table, edit, ux, i18n, …)
_locales/en/           chrome.i18n strings
icons/                 Extension icons
privacy.md             Privacy policy (repo copy; mirrored in-extension)
tests/                 Automated tests
```

## Permissions

| Permission / host | Why |
|-------------------|-----|
| `activeTab` | Read the current tab only after you click Extract |
| `scripting` | Run the extractor on that tab |
| `storage` | Settings, API keys, and saved recipes |
| `sidePanel` | Results UI |
| `https://generativelanguage.googleapis.com/*` | Direct Gemini API calls only |
| `https://api.x.ai/*` | Direct xAI API calls only |

## Privacy

By default, recipe text stays on your device. When you use your own API key, the recipe text, page title, and page address are sent to the provider you choose (Google Gemini or xAI) only after a one-time notice. Saved tables and save times stay in `chrome.storage.local`. Nothing is sent to the extension developer.

Policy: <https://azuritian.com/recipe-tabulator/privacy>

Contact: [privacy@azuritian.com](mailto:privacy@azuritian.com)

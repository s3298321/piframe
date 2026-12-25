# @piframe/ui

Unified design system, CSS tokens, SVG icons, and React/DOM UI primitives for [piframe](https://piframe.dev) and its extensions.

Supports both built-in piframe themes (**Bond** dark and **Panda** light) via CSS custom properties so extensions match the host workspace automatically.

## Installation

```bash
npm install -D @piframe/ui
```

`react` and `react-dom` (`>=18.0.0`) are optional peer dependencies — only needed if you import `@piframe/ui/react`.

## Subpath Exports

| Import | Contents |
| --- | --- |
| `@piframe/ui/core` | Theme definitions (`BOND_THEME`, `PANDA_THEME`), reading-scale utilities, selection quoting helpers, and ref-counted `createStyleManager` |
| `@piframe/ui/react` | React primitives (`Button`, `IconButton`, `Input`, `Select`, `Switch`, `Tabs`, `Menu`, `Dialog`, `ConfirmDialog`, `Badge`, `Banner`, `SettingsHeader`, `FilePaneHeader`, `Toolbar`, etc.) |
| `@piframe/ui/dom` | Framework-free DOM builders for lightweight non-React extensions |
| `@piframe/ui/icons` | Canonical SVG icon registry (`ICON_REGISTRY`, `isIconName`, `IconName`) |
| `@piframe/ui/tokens.css` | CSS custom property tokens for Bond & Panda themes |
| `@piframe/ui/styles.css` | Full primitive stylesheet (loaded by the piframe host app) |

## Usage

```tsx
import { createStyleManager } from '@piframe/ui/core'
import { Button, FilePaneHeader, Toolbar } from '@piframe/ui/react'
```

## License

MIT

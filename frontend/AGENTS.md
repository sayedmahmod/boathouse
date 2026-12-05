<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# AGENTS.md: frontend

Next.js UI for Boathouse. It renders every workspace area and calls only the Boathouse API through same-origin `/api/*` requests. The rules in the [root AGENTS.md](../AGENTS.md) also apply. Keep the generated Next.js block above this heading unchanged.

## Commands

Run all commands in `frontend/`.

```bash
npm ci                    # install from package-lock.json
npm run lint              # ESLint (eslint-config-next)
npx tsc --noEmit          # type check
npm run build             # production build
npm run dev -- --port 3010   # dev server on a free port, never 3002
LAKEHOUSE_API_URL=http://127.0.0.1:8095 npm run dev -- --port 3010   # against a separate API
LAKEHOUSE_NEXT_DIST_DIR=.next/check npm run build   # build next to a running instance
```

`npm run dev` uses webpack on purpose. Do not switch it to Turbopack. See `docs/troubleshooting.md`.

## Layout

| Path | Purpose |
| --- | --- |
| `src/app/` | App Router routes. One folder per sidebar area. |
| `src/app/globals.css` | Design tokens for light and dark themes. The only place for colour values. |
| `src/components/ui/index.tsx` | Shared primitives: `Button`, `IconButton`, `Modal`, `Tabs`, `Dropdown`, `DataTable`, `EmptyState`, `ErrorBanner`, `Skeleton` and more |
| `src/components/shell/` | Sidebar, header, session, `BrandMark` logo, `nav.ts` |
| `src/components/<area>/` | Components of one area: `sql`, `notebook`, `charts`, `jobs`, `catalog`, `models` |
| `src/lib/api.ts` | The typed API client. Every backend call goes through `api.*`. |
| `src/lib/types.ts` | Shared response types |
| `src/lib/useAsync.ts` | Data loading hook with `loading`, `error`, `reload` |

## Patterns

Load data with `useAsync` and the API client, and use the shared states:

```tsx
const { data, error, loading, reload } = useAsync(() => api.alerts.list(), []);
if (error) return <ErrorBanner message={error} onRetry={reload} />;
if (loading) return <Skeleton className="h-40" />;
```

Add a new endpoint to `src/lib/api.ts` and its type to `src/lib/types.ts`. Do not call `fetch` in a component. The client adds the `X-Open-Lakehouse-Request: workspace` header that the API requires for state changes.

Use tokens, not colour literals:

```tsx
<div className="rounded-md border border-[var(--border)] bg-[var(--bg-secondary)] text-[var(--text-primary)]" />
```

## Boundaries

### ✅ Always

- Reuse a primitive from `src/components/ui` before you write a new one.
- Use `lucide-react` icons. Give icon-only buttons a `title` or `aria-label`.
- Check every UI change in the light and the dark theme, and with a custom accent colour from **Settings**.
- Handle loading, empty and error states on every page.
- Keep components client-side only where they need state or effects (`"use client"`).

### ⚠️ Ask first

- New npm dependencies.
- Changes to `next.config.ts`, the `/api` rewrite or `eslint.config.mjs`.
- Changes to the sidebar structure in `src/components/shell/nav.ts`.
- Changes to the dashboard export format or the notebook export formats.

### 🚫 Never

- Never call Spark, Unity Catalog or any external service from the browser.
- Never hard-code hex or RGB colours in components. Add a token to `globals.css` instead.
- Never add third-party logos, brand fonts or screenshots. Use `BrandMark` for the Boathouse logo.
- Never store tokens or passwords in `localStorage`. Browser storage is for view preferences only.
- Never start or stop the dev server on port 3002. It belongs to the user's running instance.
- Never edit `node_modules/` or commit `.next/`.

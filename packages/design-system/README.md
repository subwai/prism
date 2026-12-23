# @prism/design-system

Tokens and React primitives for Prism's dark, translucent windows. The app draws its own look,
the same on macOS, Windows and Linux, rather than following any one platform's guidelines; only
the accent colour comes from the system.

## Setup

```css
/* app stylesheet */
@import 'tailwindcss';
@import '@prism/design-system/theme.css';
```

The theme registers this package as a Tailwind source, so its components' classes are generated
automatically. On macOS the window should be created with `vibrancy: 'sidebar'` and a transparent
background; the page itself is transparent and each surface paints its own colour. On Windows it
should be created with `titleBarStyle: 'hidden'` and a `titleBarOverlay` as tall as the theme's
`titlebar`; `Toolbar` then keeps clear of the window controls by itself, and other headers do with
`pr-window-controls`.

To follow the system's accent colour, pass it to `setAccentColor` (the renderer does this before
its first frame). Hover colours and text on the accent derive from it, and its lightness is held
in a range that reads on the dark surfaces, so any accent works. `null` keeps the theme's own blue.

## Catalog

Every token and component, in its states, is on one screen: in development, choose
**View › Design System**. An end-to-end test screenshots
each section and fails when one changes; run it with `-u` to record the new look once a change is
intended. Each platform keeps its own screenshots, and a missing one is recorded rather than
failed; CI uploads the Linux ones it records as the `linux-screenshots` artifact, to commit.

## Tokens

Every token, utility and variant is defined in one place, `src/theme.css`. Read it for the full
list; its names say what each one is for.

Use the named tokens, never raw values. Only the semantic palette exists (`--color-*: initial`), so
a colour is always a role, such as `text-label-secondary` for quieter text or `bg-fill-selected` for
a selected row, never a hex value or a Tailwind default colour. Sizes, radii and shadows work the
same way: `text-base` is body text, and `rounded-control` rounds a button. When a design needs a
value the theme lacks, add a token to `@theme` in `src/theme.css` rather than repeat a one-off
value, and add a `@utility` there for a combination used in more than one place.

A few rules the names don't show:

- `focus-ring` is the one focus indicator. Controls that draw their own focus use it too.
- Icons are passed without a `size`; the control sizes them with an `icon-*` utility.
- Write `eyebrow` text in sentence case; the utility capitalises it.
- `Toolbar` is a container, so what sits in it adapts with `@` variants to the toolbar's own
  width, which a sidebar beside it changes, not the window's.

## Layout

| Where                     | What it holds                                                                          |
| ------------------------- | -------------------------------------------------------------------------------------- |
| `src/theme.css`           | Every token, utility and variant. Tokens are defined in its `@theme`.                  |
| `src/components/<group>/` | The components, a folder per group, below. Each group's tests are in its `__tests__/`. |
| `src/catalog/`            | The View › Design System screen, exported as `@prism/design-system/catalog`.           |
| `src/*.ts`                | Helpers the components and the app share, such as `tv` and `cn`.                       |
| `src/index.ts`            | The package's main entry, `@prism/design-system`.                                      |

The app imports components only from the main entry, never from a file inside `src/`.

## Components

Components live in `src/components/`, a folder per group, such as the window's frame, buttons,
fields or feedback. A new one goes in the group it belongs to, in a file named for it. The
catalog shows every one of them.

## Writing components

- Build variants with `tv` from this package, not the plain `tailwind-variants` export: it knows
  the theme's names, so a `className` passed in replaces the default it conflicts with. `cn`
  merges the same way. When adding a token whose name Tailwind's defaults would not recognise
  (a radius, shadow, spacing or tracking name, or a new utility), add it to `cn`'s list too;
  its tests say which kinds need it.
- Take a `className` only where callers need to place or size the component, and merge it last.
- Icons come from `lucide-react`; let the control size them with `icon-*`.
- Add each new component, in its states, to the catalog
  (`src/catalog/`), and record its screenshot.

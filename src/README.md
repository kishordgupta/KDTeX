# KDTeX

A LaTeX editor in the browser, for one person on one machine. Images and tables can be dragged, resized and aligned directly on the PDF; the source is rewritten to match.

## Build the app from this folder

In the [KDTeX repository](https://github.com/kishordgupta/KDTeX), this folder is `src`. To rebuild `kdtex.html` and `kdtex.js` from it, with Node 22+:

```bash
npm install
npm run engine:unpack
npm run build:browser
```

The new files are in `dist/`. `engine:unpack` takes the LaTeX engine out of the finished `kdtex.js` one folder up, so it is not stored twice. `npm run engine` downloads it from its makers instead.

The rest of this page is about the version with a server, and about how both are made.

## Run

```bash
npm start
```

Then open http://localhost:4321. Needs Node 22+ and [Tectonic](https://tectonic-typesetting.github.io) (`brew install tectonic`). After copying the folder to another machine, run `npm install` first.

Set `PORT` to use another port, or `PROJECTS` to keep projects in another folder.

## Without a server

The browser-only version is two files, `kdtex.html` and `kdtex.js`. Keep them in the same folder and double-click `kdtex.html`. There is nothing to install or start: LaTeX runs inside the page.

```bash
npm run build:browser
```

This makes both files in `dist/`. They can be copied anywhere, sent to another computer, or put on any web host.

- **Built in** (31 MB): LaTeX, a set of common packages and one font family. These work without a connection from the start.
- **Other packages and fonts** are downloaded when a document first uses them, and kept in the browser. Nothing to install: write `\usepackage{pgfplots}` or `\setmainfont{TeX Gyre Termes}`.
- **Projects** are kept in that browser, on that computer. They are separate from the ones in `projects/`; the project menu has “Import a folder…” to bring those over and “Download this project (.zip)” for a backup. Clearing the browser's data deletes them, and deleting has no `.trash`. A new `kdtex.js` keeps them.
- **Downloads come from** the two addresses at the end of `kdtex.html` (`browser/config.json` before building): the TeXlyre project's TeX Live files, and Siglum's service for packages missing there. Those sites can see which packages and fonts you fetch, never your documents. To depend on neither, host copies and change the addresses.
- **If the package site is updated**, packages you already have keep working, and new ones ask for a rebuild: delete `browser/engine-pins.json`, then `npm run engine`, `npm run build:browser` and `npm test`.
- **Does not have** Biber: `biblatex` needs `[backend=bibtex]`. Documents in Thai, Khmer, Lao or Burmese download another 14 MB.
- **License:** KDTeX and its LaTeX engine are both AGPL-3.0. Anyone you give the files or offer the site to must be able to get the source. The engine's is linked in the notice at the top of `kdtex.js`, and KDTeX's own is this folder.

## On the page

| Do this | Result in the source |
| --- | --- |
| Drag a corner | New `width`, in the unit you already use. Tables get a `\resizebox` |
| Drag a dashed column line | That column becomes `p{…}` with the same alignment |
| Drag the picture or table | The whole float moves between paragraphs, pinned with `[H]` |
| **Wrap** | `wrapfigure` / `wraptable` |
| **Free** | `textblock*` at an exact spot on the page |
| Drag an edge or corner of a `longtable` | New column widths; the text re-wraps. `p{…}` columns change first |
| Drag a `longtable`, from any of its pages | The whole table moves, with a `{\small …}` group around it if it has one |
| **A−** / **A+** on a `longtable` | Text size, as a `{\small …}` group |
| Drop an image file on the page | Uploaded and inserted as a figure there |
| Double-click text | Jumps to its source (⌘J goes the other way) |

A `longtable` always sits between paragraphs: LaTeX cannot wrap text around one, float it, or put it in a second column. Tables inside `landscape` and the `sideways` floats are left alone.

Hold Alt while dragging to switch off snapping, Esc to cancel. ⌘Z undoes any drag.

## Files

Projects of the server version are plain folders in `projects/`. Deleted things go to `projects/.trash`.

- `lib/latex.js` finds objects in the source and turns gestures into edits
- `lib/page.js` marks the source before a compile and maps the page back to it
- `lib/build.js` runs Tectonic
- `web/` is the interface, `server.js` serves it
- `browser/` is what replaces the server and Tectonic in the browser-only version; `browser/core-files.txt` lists what is in the first download
- `browser/sw.js` and `browser/offline.js` save the online page in the browser, so it opens without internet; a downloaded copy does not use them
- `npm test` runs the tests, including real compiles that check position tracking never changes the PDF, and that the browser engine puts everything where Tectonic does (needs a connection)

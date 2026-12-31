# KDTeX

A LaTeX editor that runs entirely in your browser. Write on the left and see the PDF on the right.

**Unlike Overleaf, KDTeX lets you drag and drop tables and images, and resize them, right on the PDF page.** It rewrites the LaTeX source to match.

There is no server, no account and nothing to install.

**[Open KDTeX in your browser](https://kishordgupta.github.io/KDTeX/)**. After the first visit it also works without internet, on a plane for example.

![A figure is resized and moved, a table column is widened, and the title is edited](media/kdtex.gif)

[Watch it as a sharper video](media/kdtex.mp4) (25 seconds, no sound)

## Start

To use it online, open [kishordgupta.github.io/KDTeX](https://kishordgupta.github.io/KDTeX/). The first visit downloads about 22 MB and saves it in your browser. Once a message says that KDTeX is saved, the same address also opens without internet.

To keep your own copy:

1. Download both files, `kdtex.html` and `kdtex.js`. On GitHub: **Code → Download ZIP**, then unzip it.
2. Keep the two files in the same folder.
3. Double-click `kdtex.html`.

A sample paper opens and compiles. Click the plot in the PDF and drag it to try it out.

## How it works

| File | What is in it |
| --- | --- |
| `kdtex.html` | The page: its layout and style, and the two addresses that extra packages come from |
| `kdtex.js` (31 MB) | Everything else: the editor, the LaTeX engine, common LaTeX packages, one font family, and the PDF viewer |
| `index.html`, `sw.js` | Used only by the online page: the first forwards to `kdtex.html`, the second saves KDTeX in the browser |

`kdtex.js` is squeezed to make it smaller. The readable source code, and how to rebuild both files from it, is in [`src`](src). You do not need that folder to use KDTeX.

A web page opened from a disk is not allowed to load other files next to it, apart from ordinary scripts. That is why everything is packed into one script.

When you type or drag something:

1. The page hands your files to a background worker, so the editor stays smooth.
2. The worker runs XeTeX, a real LaTeX engine compiled to WebAssembly. It is not an imitation, and the PDF is what LaTeX makes.
3. KDTeX notes where each image and table ended up on the page.
4. The PDF is drawn, with handles on those images and tables.
5. When you drag a handle, KDTeX changes the matching line of LaTeX and compiles again.

The sample paper takes about a third of a second to compile.

## Drag and drop

Click an image or table in the PDF. Handles appear around it, and its lines are marked in the source.

### Resize

Drag a corner. A label shows the new size while you drag.

![Dragging the corner of a figure, with a label that says 33% of text width](media/resize.png)

### Move

Drag the image or table itself. A red line shows where it will go.

![Dragging a figure down the page, with a red line where it will be placed](media/move.png)

Let go, and the figure is there. Its block of LaTeX, marked on the left, moved too.

![The figure in its new place, and its LaTeX marked in the source](media/moved.png)

### Change a table column

Click the table, then drag one of the dashed lines between its columns.

![Dragging a column line in a table, with a label that says Column 1: 5.4 cm](media/column.png)

### Everything you can do in the PDF

| Do this | What changes in the source |
| --- | --- |
| Drag a corner | A new `width`. Tables get a `\resizebox` |
| Drag a dashed column line | That column gets a fixed width, `p{…}` |
| Drag the image or table | It moves to another place in the text |
| Choose **Wrap** | Text flows around it (`wrapfigure`, `wraptable`) |
| Choose **Free** | It sits at an exact spot on the page (`textblock*`) |
| Drag an edge or corner of a `longtable` | New column widths, and the text re-wraps |
| Drop an image file on the page | It is added to the project and inserted there |
| Double-click text | Jumps to its place in the source |

Hold Alt while dragging to switch off snapping. Esc cancels a drag, and ⌘Z or Ctrl+Z undoes it.

## Packages and fonts

Common packages are built in and work without internet. When a document uses another one, KDTeX downloads just that part and keeps it in the browser for next time:

```latex
\usepackage{pgfplots}
\setmainfont{TeX Gyre Termes} % needs \usepackage{fontspec}
```

Before you go somewhere without internet, open your paper once, so that everything it uses is saved.

They come from two public sites, run by the [TeXlyre](https://github.com/TeXlyre/texlyre-busytex) and Siglum projects. To use copies of your own, change the two addresses near the end of `kdtex.html`.

## Your projects

- Projects are saved **inside the browser**, not in the folder with the two files.
- Each browser keeps its own. A project made in Chrome does not show up in Safari.
- The online page and a downloaded copy also keep separate projects. To move one across, download it as a .zip, unzip it, and import the folder.
- **Clearing the browser's data deletes them.** Use **Download this project (.zip)** in the project menu, at the top left, to keep a backup.
- **Import a folder…** in the same menu brings in an existing LaTeX project.
- **Safari can delete them too**, together with the saved copy of the online page, after seven days of using Safari without opening KDTeX.
- To update a downloaded copy, replace both files. The online page updates itself: it fetches a new version in the background and uses it the next time you open it. Your projects stay.

## Privacy

Your documents never leave your computer, also when you use the online page. The two package sites can see which packages and fonts are downloaded, and nothing else about your work.

## Limits

- Biber is not included. With `biblatex`, use `\usepackage[backend=bibtex]{biblatex}`. BibTeX works as usual.
- Documents in Thai, Khmer, Lao or Burmese download another 14 MB the first time.
- Tested in Chrome, and more briefly in Safari's engine on a Mac. Not tested in Firefox. Opening the online page without internet is tested in Chrome only.

## What it is built with

- [TeXlyre BusyTeX](https://github.com/TeXlyre/texlyre-busytex): the LaTeX engine, from TeX Live 2026. GNU AGPL 3.0, [source code](https://github.com/TeXlyre/texlyre-busytex-build)
- [TeX Live](https://tug.org/texlive/copying.html): the packages and fonts, each under its own free license
- [PDF.js](https://mozilla.github.io/pdf.js/): the PDF viewer. Apache License 2.0
- [CodeMirror](https://codemirror.net): the editor. MIT License

The same notice is at the top of `kdtex.js`.

## License

Copyright (C) 2026 [kishordgupta](https://github.com/kishordgupta)

KDTeX is free software under the [GNU Affero General Public License, version 3](LICENSE). You may use, change and share it. If you share a changed version, or let others use one over a network, you must offer them its source code under the same license. It comes with no warranty.

KDTeX's own source code is in [`src`](src). The parts listed above keep their own licenses. The papers you write with KDTeX are yours, and this license does not apply to them.

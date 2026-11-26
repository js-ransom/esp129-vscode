# ESP 1.29 OpenCSM for VS Code

Makes `.csm` and `.udc` files for **Engineering Sketch Pad (ESP) 1.29** look
and behave like a real language in VS Code, and shows the live ESP model in a
panel beside your code.

> Built with AI assistance. Not affiliated with the ESP developers at MIT or
> Syracuse University.

## Install

Build the extension package from a clone (needs Node.js), or use a `.vsix` you
already have:

```bash
git clone https://github.com/js-ransom/esp129-vscode.git
cd esp129-vscode
npm install
npm run package          # -> esp129-opencsm-0.2.0.vsix
```

You need ESP 1.29 installed. The extension expects it at `~/ESP129/EngSketchPad`,
or set `esp129.espRoot` (see Settings below).

**From VS Code:** Extensions view → `…` menu (top right) → **Install from VSIX…**
→ pick `esp129-opencsm-0.2.0.vsix`.

**From a terminal:** if the `code` command isn't on your PATH, either use
the full path:

```bash
"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" --install-extension esp129-opencsm-0.2.0.vsix
```

…or first run **Shell Command: Install 'code' command in PATH** from the
Command Palette (Cmd+Shift+P), then:

```bash
code --install-extension esp129-opencsm-0.2.0.vsix
```

Then open any `.csm` file. To use the matching colours: Cmd+K Cmd+T → **ESP Dark**
(or **ESP Light**). The highlighting also works with any other theme.

## What you get

| Feature | Details |
| --- | --- |
| Syntax highlighting | Every OpenCSM statement, coloured by family: flow control (`IFTHEN`, `PATBEG`), parameters (`DESPMTR`, `SET`), primitives (`BOX`, `UDPRIM`), grown (`EXTRUDE`, `BLEND`), booleans (`UNION`, `SUBTRACT`), transforms, sketch commands. Also UDP names and argument names, `$strings`, `@`-parameters, built-in functions, `.size`-style suffixes, `"quoted expressions"`, `\` continuations and `<< … >>` inline data. Everything after `END` is dimmed and struck through, because ESP ignores it. |
| Error checking with fixes | Underlines mistakes as you type and suggests the fix. Press **Cmd+.** or click the 💡 to apply it. See below. |
| Hover help | Hover a command, function, `@`-parameter, UDP or UDP argument for its ESP 1.29 reference text. Hover a parameter to see the line that defines it. |
| Completion | Commands at the start of a line (in the same case the file already uses), then parameters defined above, functions and `@`-parameters. After `UDPRIM` you get the UDP names, then each UDP's argument names. |
| Signature help | While typing arguments, shows e.g. `CYLINDER xbeg ybeg zbeg xend yend zend radius` with the current argument highlighted. |
| Go to definition / Outline | F12 on a parameter jumps to its `DESPMTR`/`SET`, and F12 on a `RESTORE` name jumps to its `STORE`. The Outline shows parameters, stored bodies and `# ----- section` banners. |
| Editing | `#` toggles comments (Cmd+/), auto-indent inside `PATBEG`/`IFTHEN`/`SKBEG`/`MARK`… blocks, folding of those blocks, bracket/quote auto-closing, 3-space indents like the ESP examples. |
| Snippets | `header`, `section`, `despmtr`, `despmtr-array`, `set`, `box`, `cylinder`, `sphere`, `cone`, `patbeg`, `ifthen`, `ifelse`, `catbeg`, `blend`, `rule`, `skbeg`, `naca`, `ellipse`, `store`, `color`, `udc`. |
| **ESP beside your code** | Click the preview button in the editor title bar (or press **Cmd+Shift+Enter**). `serveESP` runs in VS Code's terminal, where the build log and `MESSAGE` output appear, and the full ESP interface opens in a panel beside the editor. See below. |
| Other run options | Under the ▶ menu: **ESP: Open in ESP (web browser)** is the classic way, using Safari on port 7681. **ESP: Build in Batch Mode** runs `serveESP file.csm -batch` with no viewer. |

### ESP in a side panel

**ESP: Run and Show Beside** (preview icon, Cmd+Shift+Enter in a `.csm` file):

- Starts `serveESP yourfile.csm` in a terminal named *ESP: yourfile.csm*, on a
  free port from 7690 up, so it never clashes with an ESP session you already
  have open in Safari on 7681.
- Shows ESP's own interface (3D view, parameters, branches, messages) in a
  panel beside the editor. Drag the panel's tab anywhere, e.g. below the code
  or into its own window.
- **Saving the file rebuilds the model** (setting `esp129.viewer.rebuildOnSave`).
  There is also a **Rebuild** button in the panel's bottom-right corner, next to
  **Open in browser**, which opens the same session in your web browser.
- ESP's pop-up questions (file names, attribute values, "are you sure?")
  appear as VS Code input boxes and dialogs. Its Help pages open in your normal
  browser.
- Closing the panel stops `serveESP` and deletes the `portNNNN.jrnl` file it
  wrote next to your model.

### What the checker catches

Open `samples/mistakes.csm` to see each one:

- **Undefined parameters**, with the closest defined name: `spna` → *did you mean `span`?*
- **Misspelt or mixed-case commands**: `TRANSLAT` → `TRANSLATE`, `Box` → `BOX` (ESP requires all-lower or all-UPPER).
- **Unknown functions** (`sqr(` → `sqrt(`), **@-parameters** (`@volum` → `@volume`) and **dot-suffixes** (`.siz` → `.size`).
- **UDP typos**: `UDPRIM nacca` → `naca`, and argument names like `thicknes` → `thickness`.
- **Too few arguments**, e.g. a `CYLINDER` with 6 numbers instead of 7.
- **Unmatched blocks**: `PATBEG` without `PATEND`, `ENDIF` closing a `PATBEG`, `ELSE` outside `IFTHEN`.
- **A stray backslash**: `EXTRUDE 0 0 1 \ note` silently glues the next line on, so that command never runs. The fix changes it to `#`.
- **RESTORE of a name that is never STOREd**, and `.udc` rules (`INTERFACE` first, no `DESPMTR` in a function-style `.udc`).
- **Use before definition**: a `SET` variable used above its `SET` is shown as information, not an error.

It follows `.udc` includes (`UDPRIM $/file`, `$$/name`) to learn the
parameters and `PREFIX` they define. It was tuned against all 3,960
`.csm`/`.udc` files shipped with ESP 1.29. On those, it reports nothing on
over 99% of files, and most of what it does report are real problems (ESP's
own deliberate error tests, a few typos, an old training file that calls a
function ESP 1.29 no longer has).

Settings (Cmd+, then search "ESP"):

- `esp129.espRoot`: your `EngSketchPad` folder (default `~/ESP129/EngSketchPad`).
- `esp129.viewer.rebuildOnSave`: rebuild the side-panel model on save (default on).
- `esp129.diagnostics.enabled`: turn the checker off.
- `esp129.diagnostics.undefinedSeverity`: show undefined parameters as `error`, `warning` (default) or `information`.

## How it's built

All the reference data comes from your own ESP install, not from memory:

- `scripts/extract-docs.js` reads `$ESP_ROOT/ESP/ESP-help.html` (generated from
  `OpenCSM.h`) → `data/esp-docs.json`: 87 commands with signatures and notes,
  72 UDPs/UDFs/UDCs with their arguments, 55 functions and 42 `@`-parameters.
- `scripts/build-grammar.js` → `syntaxes/opencsm.tmLanguage.json`. It refuses
  to build if any documented command or function is missing from the grammar.
- `scripts/build-themes.js` → `themes/esp-{dark,light}-color-theme.json`.
- `src/viewer.js` is the side panel: it serves `$ESP_ROOT` on 127.0.0.1, injects
  a small script so ESP's `prompt`/`confirm`/`alert` go to VS Code, and shows
  the page in a webview next to the editor.
- `src/analyzer.js` is the checker. It's plain JavaScript with no VS Code
  dependency, so it can be tested with node. `src/extension.js` wires it into VS Code.

```bash
npm install
npm run build             # re-extract docs from ESP, rebuild the grammar
node scripts/build-themes.js
npm test                  # grammar scope assertions + checker unit tests
npm run test:corpus       # run the checker over every file shipped with ESP
node test/integration/run.js   # run the extension inside VS Code, including the ESP side panel (opens a window briefly)
npm run package           # -> esp129-opencsm-<version>.vsix
```

For a new ESP release, point `scripts/extract-docs.js` at the new
`EngSketchPad` folder, run `npm run build`, and add any new commands the
grammar build complains about to `scripts/build-grammar.js`.

## Limits

- The checker reads files statically. It can't follow names built at run
  time, such as `SET !$name+i` (names starting with that prefix are skipped)
  or a `PREFIX` that changes inside a loop.
- Argument names for UDPs whose ESP help lists no arguments aren't checked.
- It doesn't run ESP. Geometry errors (a failed `UNION`, a bad loft) still only
  show up when you build. Use **ESP: Build in Batch Mode** to check those
  without opening the browser.

The ESP reference text in `data/esp-docs.json` comes from ESP's documentation
(LGPL-2.1, © MIT / Syracuse University). The extension code is MIT.

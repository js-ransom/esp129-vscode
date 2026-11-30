# Changelog

## 0.3.1

- Brought back the argument hint box (e.g. `CYLINDER xbeg ybeg …`) that
  shows a command's arguments as you type them.

## 0.3.0

- Removed the error checker ("did you mean" squiggles and quick fixes),
  auto-complete and argument hint pop-ups. Hover help, highlighting, snippets,
  Go to Definition, Outline and the ESP side panel stay.
- Fixed: the side panel could pick a port already used by another serveESP.

## 0.2.0

- **ESP: Run and Show Beside** (Cmd+Shift+Enter): runs serveESP in the VS Code
  terminal and shows ESP's interface in a panel beside the editor; rebuilds on
  save; ESP's prompts/confirms become VS Code input boxes and dialogs.

## 0.1.0

- OpenCSM grammar for `.csm` / `.udc` (ESP 1.29), ESP Dark / ESP Light themes.
- Checker with "did you mean" quick fixes: undefined parameters, misspelt
  commands/functions/@-parameters/UDPs/UDP arguments, argument counts,
  unmatched blocks, stray backslash continuations, STORE/RESTORE, .udc rules.
- Hovers, completion, signature help, go to definition, outline, snippets.
- "Open in ESP" and "Build in Batch Mode" commands.

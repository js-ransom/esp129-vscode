// Runs test/integration/suite.js inside a real VS Code with a throwaway
// profile (no other extensions, nothing written to your normal settings).
//   node test/integration/run.js [path-to-VS-Code-executable]
'use strict';
const os = require('os');
const fs = require('fs');
const path = require('path');
const { runTests } = require('@vscode/test-electron');

(async () => {
  const exe =
    process.argv[2] ||
    process.env.VSCODE_EXECUTABLE ||
    ['Code', 'Electron'].map((n) => `/Applications/Visual Studio Code.app/Contents/MacOS/${n}`).find((p) => fs.existsSync(p)) || '';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'esp129-vscode-test-'));
  try {
    await runTests({
      vscodeExecutablePath: fs.existsSync(exe) ? exe : undefined, // else downloads VS Code
      extensionDevelopmentPath: path.resolve(__dirname, '..', '..'),
      extensionTestsPath: process.env.ESP_SUITE || path.resolve(__dirname, 'suite.js'),
      launchArgs: [
        path.resolve(__dirname, '..', '..', 'samples'),
        '--disable-extensions',
        '--user-data-dir', path.join(tmp, 'user'),
        '--extensions-dir', path.join(tmp, 'ext'),
        '--skip-welcome',
        '--skip-release-notes',
        '--disable-workspace-trust',
      ],
    });
  } catch (err) {
    console.error('integration tests failed:', err);
    process.exitCode = 1;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
})();

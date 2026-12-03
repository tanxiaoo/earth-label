const router = require('express').Router();
const { execFile } = require('child_process');
const { saveToDir } = require('../lib/save-file');

// POST /api/files/save { dir, filename, content } — write an export to a
// folder on this machine, overwriting a file of the same name.
router.post('/save', (req, res) => {
  const { dir, filename, content } = req.body || {};
  if (typeof content !== 'string') return res.status(400).json({ error: 'No content' });
  try {
    res.json({ path: saveToDir(dir, filename, content) });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// POST /api/files/pick-folder { start } — open the operating system's folder
// dialog on this machine (the server runs locally) and return the chosen
// path, or { path: null } when cancelled. A browser page cannot learn a real
// folder path by itself, so the server shows the dialog instead.
// The start folder is passed through an environment variable, never pasted
// into the script.
const WIN_SCRIPT = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$d = New-Object System.Windows.Forms.FolderBrowserDialog
$d.Description = 'Choose the EarthLabel export folder'
$d.ShowNewFolderButton = $true
if ($env:EL_START -and (Test-Path -LiteralPath $env:EL_START)) { $d.SelectedPath = $env:EL_START }
$owner = New-Object System.Windows.Forms.Form
$owner.TopMost = $true
if ($d.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }
`;

router.post('/pick-folder', (req, res) => {
  const start = typeof req.body?.start === 'string' ? req.body.start : '';
  let cmd, args;
  if (process.platform === 'win32') {
    cmd  = 'powershell.exe';
    args = ['-NoProfile', '-NonInteractive', '-STA', '-Command', WIN_SCRIPT];
  } else if (process.platform === 'darwin') {
    cmd  = 'osascript';
    args = ['-e', 'POSIX path of (choose folder with prompt "Choose the EarthLabel export folder")'];
  } else {
    return res.status(501).json({ error: 'Folder browsing is not available on this system — type the path instead.' });
  }
  execFile(cmd, args, { env: { ...process.env, EL_START: start }, windowsHide: true },
    (err, stdout) => {
      const picked = String(stdout || '').trim();
      // osascript exits with an error when the user cancels.
      if (err && !picked) {
        return process.platform === 'darwin'
          ? res.json({ path: null })
          : res.status(500).json({ error: `Could not open the folder dialog: ${err.message}` });
      }
      res.json({ path: picked || null });
    });
});

module.exports = router;

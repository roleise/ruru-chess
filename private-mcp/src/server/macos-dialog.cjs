// Invoked by osascript -l JavaScript; AppKit owns the native panels.
ObjC.import('AppKit');
ObjC.import('Foundation');
function run(argv) {
  const [kind, initialDir, name] = argv;
  const saving = ['save', 'savebook', 'savedb'].includes(kind);
  const panel = saving ? $.NSSavePanel.savePanel : $.NSOpenPanel.openPanel;
  if (initialDir) panel.directoryURL = $.NSURL.fileURLWithPath(initialDir);
  if (name && saving) panel.nameFieldStringValue = name;
  if (!saving) {
    panel.canChooseDirectories = false;
    panel.canChooseFiles = true;
    panel.allowsMultipleSelection = kind === 'open';
  }
  const extensions = kind === 'exe' ? null : kind === 'savedb' ? ['kbdb'] :
    ['book', 'savebook'].includes(kind) ? ['bin'] : kind === 'save' ? ['pgn'] :
    ['pgn', 'cbh', 'cbv', 'si4', 'si5', 'hce', 'kbdb', 'skdb', '7z', 'zip'];
  if (extensions) panel.allowedFileTypes = extensions;
  $.NSApplication.sharedApplication.activateIgnoringOtherApps(true);
  if (Number(panel.runModal) !== 1) return '[]';
  const urls = saving ? [panel.URL] : ObjC.unwrap(panel.URLs);
  return JSON.stringify(urls.map(url => ObjC.unwrap(url.path)));
}

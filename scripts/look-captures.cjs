// Runs a verification harness in another look and writes its captures to another folder, for the pictures
// of a visual change:
//
//   electron scripts/look-captures.cjs <harness> <folder> [effects=off|subtle|full] [forced] [reduced]
//
// <harness> is the name before "-verification.cjs" (github, docker, …). The harness runs unchanged and
// checks what it always checks; only its PNG files go to <folder> instead of screenshots/. `forced`
// emulates forced colours and `reduced` reduced motion, through the DevTools protocol.
const fs = require('node:fs/promises');
const path = require('node:path');
const { app } = require('electron');

const [harness, folder, ...options] = process.argv.slice(2);
const script = path.join(__dirname, `${harness}-verification.cjs`);
if (!harness || !folder || !require('node:fs').existsSync(script)) {
  console.error('Usage: electron scripts/look-captures.cjs <harness> <folder> [effects=off|subtle|full] [forced] [reduced]');
  process.exit(2);
}
const out = path.resolve(folder);
const effects = options.find(option => option.startsWith('effects='))?.slice('effects='.length);
if (effects && !['off', 'subtle', 'full'].includes(effects)) {
  console.error('effects is off, subtle or full');
  process.exit(2);
}
const features = [];
if (options.includes('forced')) features.push({ name: 'forced-colors', value: 'active' });
if (options.includes('reduced')) features.push({ name: 'prefers-reduced-motion', value: 'reduce' });

// The harnesses write their pictures with fs/promises under screenshots/.
const shots = path.join(__dirname, '..', 'screenshots') + path.sep;
const writeFile = fs.writeFile;
fs.writeFile = async (file, ...rest) => {
  const target = typeof file === 'string' && file.endsWith('.png') && path.resolve(file).startsWith(shots) ? path.join(out, path.basename(file)) : file;
  if (target !== file) await fs.mkdir(out, { recursive: true });
  return writeFile(target, ...rest);
};

app.on('web-contents-created', (event, contents) => {
  if (contents.getType() !== 'window') return;
  contents.on('did-finish-load', async () => {
    try {
      if (features.length) {
        if (!contents.debugger.isAttached()) contents.debugger.attach('1.3');
        await contents.debugger.sendCommand('Emulation.setEmulatedMedia', { features });
      }
      if (effects) {
        await contents.executeJavaScript(`if (typeof settings === 'object' && typeof applySettings === 'function') { settings.effects = ${JSON.stringify(effects)}; applySettings(); }`);
      }
    } catch (error) {
      console.error('look-captures: ' + error.message);
    }
  });
});

require(script);

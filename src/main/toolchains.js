'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { isLocalPath, pathKey } = require('./util');

// Project environments: which Java, Node, Maven and Gradle a project's files ask for, which versions this
// computer has, and the variables a new terminal in the project gets. Everything is read from files, on demand,
// and no program is ever run to learn its version. The renderer names a version by its key only; every folder that
// reaches a terminal's PATH comes from the list found here.
const toolNames = ['java', 'node', 'maven', 'gradle'];
const homeVariables = { java: 'JAVA_HOME', maven: 'MAVEN_HOME', gradle: 'GRADLE_HOME' };
const variableLimit = 64;
const variableTotal = 16 * 1024;
const folderLimit = 300;
// Names JovTerm sets itself, for the project or for every terminal.
const reservedVariables = /^(?:PATH|JAVA_HOME|MAVEN_HOME|GRADLE_HOME|TERM|COLORTERM|TERM_PROGRAM|PROMPT|ZDOTDIR|ENV|JOVTERM_.*)$/i;
const nodeCodenames = { argon: 4, boron: 6, carbon: 8, dubnium: 10, erbium: 12, fermium: 14, gallium: 16, hydrogen: 18, iron: 20, jod: 22, krypton: 24 };

const flavour = platform => platform === 'win32' ? path.win32 : path.posix;
const numbers = version => (String(version).match(/\d+/g) || []).map(Number);

function compareVersions(a, b) {
  const [x, y] = [numbers(a), numbers(b)];
  for (let index = 0; index < Math.max(x.length, y.length); index++) {
    const difference = (x[index] || 0) - (y[index] || 0);
    if (difference) return difference;
  }
  return 0;
}

// Java 8 and older call themselves 1.8.0_211; they are listed as 8.0.211.
function javaVersion(value) {
  const found = /(?:^|[-_ ])(\d+(?:[._]\d+)*)/.exec(String(value || ''))?.[1].replaceAll('_', '.');
  return found?.replace(/^1\.(?=[5-9](?:\.|$))/, '') || null;
}

function shortVersion(tool, version) {
  return String(version).split('.').slice(0, tool === 'java' || tool === 'node' ? 1 : 2).join('.');
}

// The project's settings as the renderer sends them. Anything that does not hold up is left out, because a
// terminal has to start either way.
function projectEnvironment(value) {
  const tools = {};
  for (const tool of toolNames) {
    const key = value?.tools?.[tool];
    if (typeof key === 'string' && /^[a-z0-9][a-z0-9.+_-]{0,63}$/.test(key)) tools[tool] = key;
  }
  const variables = [];
  const seen = new Set();
  let total = 0;
  for (const entry of Array.isArray(value?.variables) ? value.variables.slice(0, variableLimit) : []) {
    const { name, value: text } = entry || {};
    if (typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name) || reservedVariables.test(name) || seen.has(name.toUpperCase())) continue;
    if (typeof text !== 'string' || text.length > 4096 || /[\x00-\x1f\x7f]/.test(text) || (total += name.length + text.length) > variableTotal) continue;
    seen.add(name.toUpperCase());
    variables.push({ name, value: text });
  }
  return { tools, variables };
}

// The start of a regular file as text, or null. Anything else (a folder, a pipe) is not opened.
async function readText(file, limit = 64 * 1024) {
  try {
    if (!(await fs.stat(file)).isFile()) return null;
    const handle = await fs.open(file);
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(limit), 0, limit, 0);
      return buffer.toString('utf8', 0, bytesRead).replace(/^\uFEFF/, '');
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

async function isFile(file) {
  try { return (await fs.stat(file)).isFile(); } catch { return false; }
}

const firstLine = text => text?.split(/\r?\n/).map(line => line.replace(/#.*/, '').trim()).find(Boolean) || '';

function keyedLine(text, keys, separator) {
  for (const raw of (text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const split = line.search(separator);
    if (split > 0 && keys.includes(line.slice(0, split).trim())) return line.slice(split + 1).trim().split(/\s+/)[0] || '';
  }
  return '';
}

// A version a file asks for: `prefix` is what an installed one has to start with, `min` the lowest that will do.
function wantedVersion(tool, text) {
  let value = String(text || '').trim();
  if (!value || value.length > 64 || value === 'system') return null;
  if (tool === 'java') {
    const version = javaVersion(value);
    return version && { text: version, short: shortVersion(tool, version), prefix: version };
  }
  if (tool === 'node') {
    const codename = /^lts[/-]([a-z]+)$/i.exec(value)?.[1].toLowerCase();
    if (codename && nodeCodenames[codename]) value = String(nodeCodenames[codename]);
    else if (/^lts(?:$|[/-])/i.test(value)) return { text: value, short: 'LTS', lts: true };
    else if (/^(?:node|stable|current|latest)$/i.test(value)) return { text: value, short: 'Latest', prefix: '' };
  }
  // One simple version or range. Anything longer, such as "18 || 20", is not guessed at.
  const found = /^(\^|~|>=)?\s*[v=]?\s*(\d+(?:\.\d+){0,2}(?:-[\w.]+)?)(?:\.[x*]){0,2}$/i.exec(value);
  if (!found) return null;
  const [, range, version] = found;
  const wanted = { text: value, short: shortVersion(tool, version), prefix: version };
  if (range === '>=') Object.assign(wanted, { prefix: '', min: version });
  else if (range) Object.assign(wanted, { prefix: version.split('.').slice(0, range === '~' ? 2 : 1).join('.'), min: version });
  return wanted;
}

function matchVersion(tool, wanted, installed) {
  const best = list => list.filter(item => !item.jre).at(-1) || list.at(-1);
  const starts = (item, prefix) => !prefix || item.version === prefix || item.version.startsWith(prefix + '.');
  const found = best(installed.filter(item => wanted.lts ? numbers(item.version)[0] % 2 === 0
    : starts(item, wanted.prefix) && (!wanted.min || compareVersions(item.version, wanted.min) >= 0)));
  // Java updates within one release are interchangeable, so 21.0.12 serves a project that names 21.0.2.
  return found || (tool === 'java' ? best(installed.filter(item => starts(item, wanted.short))) : undefined);
}

// The wrapper's own version on this computer. Only the exact one: a wrapper never runs another.
const wrapperInstalled = (wanted, installed) => wanted.text ? installed.find(item => item.version === wanted.text) : undefined;

async function wrapperVersion(directory, tool) {
  const script = tool === 'maven' ? 'mvnw' : 'gradlew';
  if (!await isFile(path.join(directory, script)) && !await isFile(path.join(directory, script + (tool === 'maven' ? '.cmd' : '.bat')))) return null;
  const text = await readText(path.join(directory, ...(tool === 'maven' ? ['.mvn', 'wrapper', 'maven-wrapper.properties'] : ['gradle', 'wrapper', 'gradle-wrapper.properties'])));
  const version = /^\s*distributionUrl\s*=.*\/(?:apache-maven|gradle)-(\d+(?:\.\d+)*(?:-(?!bin|all)[\w.]+?)?)-(?:bin|all)\.zip/m.exec(text || '')?.[1];
  return { version: version || null, script };
}

// What a project's own files ask for. Build files are only a hint, because the version they name is the one they
// compile for and not always the one they run on.
async function readProject(directory) {
  const read = (name, limit) => readText(path.join(directory, name), limit);
  const [javaFile, sdkman, asdf, nvmrc, nodeFile, packageText, pom, gradle, gradleKts, maven, gradleWrapper] = await Promise.all([
    read('.java-version'), read('.sdkmanrc'), read('.tool-versions'), read('.nvmrc'), read('.node-version'), read('package.json', 1024 * 1024),
    read('pom.xml', 512 * 1024), read('build.gradle'), read('build.gradle.kts'), wrapperVersion(directory, 'maven'), wrapperVersion(directory, 'gradle'),
  ]);
  let manifest;
  try { manifest = JSON.parse(packageText); } catch {}
  const word = value => typeof value === 'string' ? value : '';
  const sources = {
    java: [['.java-version', firstLine(javaFile)], ['.sdkmanrc', keyedLine(sdkman, ['java'], '=')], ['.tool-versions', keyedLine(asdf, ['java'], /\s/)]],
    node: [['.nvmrc', firstLine(nvmrc)], ['.node-version', firstLine(nodeFile)], ['package.json', word(manifest?.volta?.node)],
      ['.tool-versions', keyedLine(asdf, ['nodejs', 'node'], /\s/)], ['package.json', word(manifest?.engines?.node)]],
    maven: [['.sdkmanrc', keyedLine(sdkman, ['maven'], '=')], ['.tool-versions', keyedLine(asdf, ['maven'], /\s/)]],
    gradle: [['.sdkmanrc', keyedLine(sdkman, ['gradle'], '=')], ['.tool-versions', keyedLine(asdf, ['gradle'], /\s/)]],
  };
  const result = {};
  for (const tool of toolNames) {
    const wrapper = { maven, gradle: gradleWrapper }[tool];
    if (wrapper) {
      result[tool] = { wrapper: true, text: wrapper.version || '', short: wrapper.version ? shortVersion(tool, wrapper.version) : 'Wrapper', source: wrapper.script };
      continue;
    }
    for (const [source, text] of sources[tool]) {
      const wanted = wantedVersion(tool, text);
      if (wanted) { result[tool] = { ...wanted, source }; break; }
    }
  }
  if (!result.java) {
    const build = (gradle || gradleKts || '');
    const hint = /<(?:maven\.compiler\.release|java\.version|maven\.compiler\.source|release)>\s*([\d.]+)\s*</.exec(pom || '')?.[1];
    const target = /JavaLanguageVersion\.of\(\s*(\d+)/.exec(build)?.[1] || /sourceCompatibility\s*=?\s*(?:JavaVersion\.VERSION_)?['"]?([\d._]+)/.exec(build)?.[1];
    const version = javaVersion(hint || target);
    if (version) result.hint = { tool: 'java', short: shortVersion('java', version), source: hint ? 'pom.xml' : gradle ? 'build.gradle' : 'build.gradle.kts' };
  }
  return result;
}

// Where each tool is usually installed, as path patterns in which `*` stands for part of one folder name.
function toolPatterns({ platform = process.platform, env = process.env, home = os.homedir(), managed } = {}) {
  const p = flavour(platform);
  const get = name => {
    const key = platform === 'win32' ? Object.keys(env).find(item => item.toLowerCase() === name.toLowerCase()) : name;
    const value = key && env[key];
    return typeof value === 'string' && p.isAbsolute(value) && !/[*\x00-\x1f]/.test(value) ? value : undefined;
  };
  const at = (base, ...parts) => base ? [p.join(base, ...parts)] : [];
  const patterns = { java: [], node: [], maven: [], gradle: [] };
  const add = (tool, ...lists) => patterns[tool].push(...lists.flat());
  for (const tool of managed ? ['java', 'node'] : []) add(tool, at(managed, tool + '-*'));
  add('java', at(get('JAVA_HOME')), Object.keys(env).filter(name => /^JAVA_HOME_/i.test(name)).flatMap(name => at(get(name))), at(home, '.jdks', '*'), at(home, '.gradle', 'jdks', '*'), at(home, '.gradle', 'jdks', '*', '*'));
  add('maven', at(get('MAVEN_HOME')), at(get('M2_HOME')), at(home, '.m2', 'wrapper', 'dists', 'apache-maven-*', '*'), at(home, '.m2', 'wrapper', 'dists', 'apache-maven-*', '*', 'apache-maven-*'));
  add('gradle', at(get('GRADLE_HOME')), at(get('GRADLE_USER_HOME') || p.join(home, '.gradle'), 'wrapper', 'dists', 'gradle-*', '*', 'gradle-*'));
  const local = platform === 'win32' ? get('LOCALAPPDATA') || p.join(home, 'AppData', 'Local') : undefined;
  const mise = get('MISE_DATA_DIR') || (local ? p.join(local, 'mise') : p.join(get('XDG_DATA_HOME') || p.join(home, '.local', 'share'), 'mise'));
  add('java', at(mise, 'installs', 'java', '*'));
  for (const tool of ['node', 'maven', 'gradle']) add(tool, at(mise, 'installs', tool, '*'));
  add('maven', at(mise, 'installs', 'maven', '*', 'apache-maven-*'));
  if (platform === 'win32') {
    const programs = [...new Set([get('ProgramFiles') || 'C:\\Program Files', get('ProgramW6432'), get('ProgramFiles(x86)')].filter(Boolean))];
    const roaming = get('APPDATA') || p.join(home, 'AppData', 'Roaming');
    const nvm = get('NVM_HOME') || p.join(roaming, 'nvm');
    const scoop = get('SCOOP') || p.join(home, 'scoop');
    for (const base of [...programs, p.join(local, 'Programs')]) {
      for (const vendor of ['Java', 'Eclipse Adoptium', 'Eclipse Foundation', 'AdoptOpenJDK', 'Microsoft', 'Zulu', 'Amazon Corretto', 'BellSoft', 'GraalVM', 'Semeru', 'RedHat', 'SapMachine\\JDK']) add('java', at(base, vendor, '*'));
      add('node', at(base, 'nodejs'));
      add('maven', at(base, 'apache-maven-*'), at(base, 'Maven', 'apache-maven-*'));
      add('gradle', at(base, 'gradle-*'), at(base, 'Gradle', 'gradle-*'));
    }
    add('node', at(nvm, 'v*'), at(nvm, 'installs', 'v*'), at(get('FNM_DIR') || p.join(roaming, 'fnm'), 'node-versions', '*', 'installation'), at(get('VOLTA_HOME') || p.join(local, 'Volta'), 'tools', 'image', 'node', '*'));
    add('java', at(scoop, 'apps', '*jdk*', '*'), at(scoop, 'apps', '*jre*', '*'));
    add('node', at(scoop, 'apps', 'nodejs*', '*'));
    for (const tool of ['maven', 'gradle']) add(tool, at(scoop, 'apps', tool, '*'));
    const chocolatey = get('ChocolateyInstall') || p.join(get('ProgramData') || 'C:\\ProgramData', 'chocolatey');
    add('maven', at(chocolatey, 'lib', 'maven', 'apache-maven-*'));
    add('gradle', at(chocolatey, 'lib', 'gradle', 'tools', 'gradle-*'), ['C:\\Gradle\\gradle-*']);
  } else {
    const sdkman = get('SDKMAN_DIR') || p.join(home, '.sdkman');
    const asdf = get('ASDF_DATA_DIR') || p.join(home, '.asdf');
    for (const tool of ['java', 'maven', 'gradle']) add(tool, at(sdkman, 'candidates', tool, '*'), at(asdf, 'installs', tool, '*'));
    add('node', at(asdf, 'installs', 'nodejs', '*'), at(get('NVM_DIR') || p.join(home, '.nvm'), 'versions', 'node', '*'),
      ...[get('FNM_DIR'), p.join(home, '.fnm'), p.join(home, '.local', 'share', 'fnm'), p.join(home, 'Library', 'Application Support', 'fnm')].map(base => at(base, 'node-versions', '*', 'installation')),
      at(get('VOLTA_HOME') || p.join(home, '.volta'), 'tools', 'image', 'node', '*'), at(get('N_PREFIX') || '/usr/local', 'n', 'versions', 'node', '*'));
    for (const brew of platform === 'darwin' ? ['/opt/homebrew', '/usr/local'] : ['/home/linuxbrew/.linuxbrew']) {
      add('java', at(brew, 'opt', 'openjdk*', 'libexec', ...(platform === 'darwin' ? ['openjdk.jdk', 'Contents', 'Home'] : [])));
      add('node', at(brew, 'opt', 'node*'));
      for (const tool of ['maven', 'gradle']) add(tool, at(brew, 'opt', tool + '*', 'libexec'));
    }
    if (platform === 'darwin') for (const base of ['/Library', p.join(home, 'Library')]) add('java', at(base, 'Java', 'JavaVirtualMachines', '*', 'Contents', 'Home'));
    else add('java', ['/usr/lib/jvm/*', '/usr/java/*', '/opt/java/*', '/opt/jdk*']);
    for (const tool of ['maven', 'gradle']) add(tool, ['/opt/' + tool, '/opt/' + tool + '-*', '/opt/apache-' + tool + '-*']);
  }
  return patterns;
}

async function expand(pattern) {
  const { root } = path.parse(pattern);
  let folders = [root];
  for (const segment of pattern.slice(root.length).split(/[\\/]/).filter(Boolean)) {
    if (!segment.includes('*')) { folders = folders.map(folder => path.join(folder, segment)); continue; }
    const match = new RegExp('^' + segment.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$', 'i');
    const found = await Promise.all(folders.map(async folder => {
      try { return (await fs.readdir(folder)).filter(name => !name.startsWith('.') && match.test(name)).slice(0, folderLimit).map(name => path.join(folder, name)); } catch { return []; }
    }));
    folders = found.flat().slice(0, folderLimit);
  }
  return folders;
}

const vendors = [[/graalvm/i, 'GraalVM'], [/temurin|adoptium|adoptopenjdk/i, 'Temurin'], [/zulu|azul/i, 'Zulu'], [/corretto|amazon/i, 'Corretto'], [/microsoft/i, 'Microsoft'],
  [/liberica|bellsoft/i, 'Liberica'], [/sapmachine|sap se/i, 'SapMachine'], [/semeru|ibm/i, 'Semeru'], [/red ?hat/i, 'Red Hat'], [/jetbrains|jbr/i, 'JetBrains'], [/oracle|commercial/i, 'Oracle'], [/homebrew/i, 'Homebrew']];

async function inspectJava(home, exe) {
  if (!await isFile(path.join(home, 'bin', 'java' + exe))) return null;
  const release = await readText(path.join(home, 'release')) || '';
  const field = name => new RegExp('^' + name + '="?([^"\\r\\n]*)', 'm').exec(release)?.[1] || '';
  // The folder's name gives the update that Java 7 leaves out of its release file.
  const named = javaVersion(path.basename(home).replace(/^jdk(?=1\.)/, ''));
  const version = [javaVersion(field('JAVA_VERSION')), named].filter(Boolean).sort((a, b) => b.length - a.length).find((item, _, all) => item.startsWith(all.at(-1))) || named;
  if (!version) return null;
  const words = [path.basename(home), field('IMPLEMENTOR_VERSION'), field('IMPLEMENTOR'), field('BUILD_TYPE')].join(' ');
  const jre = !await isFile(path.join(home, 'bin', 'javac' + exe));
  return { version, from: vendors.find(([pattern]) => pattern.test(words))?.[1] || 'OpenJDK', jre, bin: path.join(home, 'bin') };
}

// The version in a Windows program's own resources, for a Node installed in Program Files, whose folder does not
// name it. Only the headers and the resource section are read.
async function programVersion(file) {
  let handle;
  try {
    handle = await fs.open(file);
    const read = async (position, length) => (await handle.read(Buffer.alloc(length), 0, length, position)).buffer;
    const start = (await read(0, 64)).readUInt32LE(0x3c);
    const header = await read(start, 24);
    if (header.toString('latin1', 0, 4) !== 'PE\0\0') return null;
    const sections = await read(start + 24 + header.readUInt16LE(20), Math.min(96, header.readUInt16LE(6)) * 40);
    for (let offset = 0; offset < sections.length; offset += 40) {
      if (sections.toString('latin1', offset, offset + 5) !== '.rsrc') continue;
      const data = await read(sections.readUInt32LE(offset + 20), Math.min(sections.readUInt32LE(offset + 16), 4 * 1024 * 1024));
      const at = data.indexOf(Buffer.from([0xbd, 0x04, 0xef, 0xfe]));
      if (at < 0 || at + 16 > data.length) return null;
      return [data.readUInt16LE(at + 10), data.readUInt16LE(at + 8), data.readUInt16LE(at + 14)].join('.');
    }
  } catch {} finally {
    await handle?.close();
  }
  return null;
}

async function inspectNode(home, exe) {
  const bin = exe ? home : path.join(home, 'bin');
  const program = path.join(bin, 'node' + exe);
  if (!await isFile(program)) return null;
  const header = await readText(path.join(home, 'include', 'node', 'node_version.h'));
  const part = name => new RegExp('#define NODE_' + name + '_VERSION (\\d+)').exec(header || '')?.[1];
  const real = await fs.realpath(home).catch(() => home);
  const version = part('MAJOR') ? [part('MAJOR'), part('MINOR'), part('PATCH')].join('.')
    : [home, real, path.dirname(real)].map(item => /^(?:node-)?v?(\d+\.\d+\.\d+)(?:$|-)/.exec(path.basename(item))?.[1]).find(Boolean) || (exe && await programVersion(program));
  if (!version) return null;
  const from = [[/[\\/]\.?nvm[\\/]/i, 'nvm'], [/fnm/i, 'fnm'], [/volta/i, 'Volta'], [/asdf/i, 'asdf'], [/mise/i, 'mise'], [/homebrew|linuxbrew|cellar/i, 'Homebrew'], [/scoop/i, 'Scoop']].find(([pattern]) => pattern.test(home))?.[1] || 'installed';
  return { version, from, bin };
}

// Maven and Gradle name their version in their own library files.
async function inspectBuildTool(tool, home, exe) {
  const script = tool === 'maven' ? 'mvn' + (exe && '.cmd') : 'gradle' + (exe && '.bat');
  const bin = path.join(home, 'bin');
  if (!await isFile(path.join(bin, script))) return null;
  const jar = tool === 'maven' ? /^maven-core-(\d[\w.-]*)\.jar$/ : /^gradle-(?:core|base-services|launcher)-(\d[\w.-]*)\.jar$/;
  let names;
  try { names = await fs.readdir(path.join(home, 'lib')); } catch { return null; }
  const version = names.map(name => jar.exec(name)?.[1]).find(Boolean);
  const from = /[\\/]wrapper[\\/]dists[\\/]/i.test(home) ? 'wrapper' : 'installed';
  return version ? { version, from, bin } : null;
}

// One folder's version with its key, or null.
async function inspectVersion(tool, home) {
  const exe = process.platform === 'win32' ? '.exe' : '';
  const item = await (tool === 'java' ? inspectJava(home, exe) : tool === 'node' ? inspectNode(home, exe) : inspectBuildTool(tool, home, exe));
  if (!item) return null;
  const vendor = tool === 'java' ? item.from.toLowerCase().replace(/\W+/g, '-') + '-' : '';
  return { ...item, home, key: (vendor + item.version + (item.jre ? '-jre' : '')).toLowerCase() };
}

// Every installed version of one tool, oldest first. `key` names it in a project's settings.
async function findInstalled(tool, options = {}) {
  const patterns = options.patterns || toolPatterns(options);
  const homes = (await Promise.all(patterns[tool].map(expand))).flat();
  // A folder with the PATH separator, a quote or a line break in its name cannot go into a PATH.
  const usable = [...new Set(homes)].filter(home => isLocalPath(home) && !home.includes(path.delimiter) && !home.includes('"'));
  const found = (await Promise.all(usable.map(async home => {
    const item = await inspectVersion(tool, home);
    if (!item) return null;
    const managed = Boolean(options.managed) && pathKey(path.dirname(home)) === pathKey(options.managed);
    return { ...item, managed, real: pathKey(await fs.realpath(home).catch(() => home)) };
  }))).filter(Boolean);
  const seen = new Set();
  return found.filter(item => ![item.real, item.key].some(value => seen.has(value)) && seen.add(item.real) && seen.add(item.key))
    .map(({ real, ...item }) => item)
    .sort((a, b) => compareVersions(a.version, b.version) || a.key.localeCompare(b.key));
}

// A folder as the sheet and the header show it, with the user's own folder as ~.
function shownFolder(folder, home = os.homedir()) {
  return home && pathKey(folder + path.sep).startsWith(pathKey(home + path.sep)) ? '~' + folder.slice(home.length) : folder;
}

// A saved choice on this computer: the same build, else the same version from another vendor.
function chosenVersion(key, installed) {
  const version = value => value.replace(/^[a-z-]+-(?=\d)/, '').replace(/-jre$/, '');
  return installed.find(item => item.key === key) || installed.find(item => version(item.key) === version(key));
}

// What one tool comes to for a project. `state` is `set` (a version found here), `wrapper`
// (with its folder once that version is on this computer), `missing` or `system`.
function resolveTool(tool, wanted, choice, installed) {
  const item = found => ({ state: 'set', short: shortVersion(tool, found.version), full: found.version, from: found.from, home: found.home, bin: found.bin, key: found.key, shown: shownFolder(found.home) });
  if (choice === 'system') return { state: 'system', source: 'Your choice' };
  if (choice) {
    const found = chosenVersion(choice, installed);
    const version = choice.replace(/^[a-z-]+-(?=\d)/, '').replace(/-jre$/, '');
    return found ? { ...item(found), source: 'Your choice' } : { state: 'missing', short: shortVersion(tool, version), source: 'You chose ' + version };
  }
  if (!wanted) return { state: 'system', source: 'No version in this project' };
  if (wanted.wrapper) {
    const found = wrapperInstalled(wanted, installed);
    return { ...(found && item(found)), state: 'wrapper', short: wanted.short, full: wanted.text, source: 'Uses its wrapper' };
  }
  const found = matchVersion(tool, wanted, installed);
  if (!found) return { state: 'missing', short: wanted.short, source: wanted.source + ' asks for ' + wanted.text };
  const exact = !wanted.prefix || found.version === wanted.prefix || found.version.startsWith(wanted.prefix + '.');
  return { ...item(found), source: exact ? 'From ' + wanted.source : wanted.source + ' asks for ' + wanted.text };
}

// The variables and PATH folders those tools and the project's own variables come to.
function terminalChanges(resolved, variables) {
  const set = [];
  const folders = [];
  for (const tool of toolNames) {
    const entry = resolved[tool];
    if (!entry?.bin) continue;
    if (homeVariables[tool]) set.push({ name: homeVariables[tool], value: entry.home });
    folders.push(entry.bin);
  }
  return { variables: [...set, ...variables], folders };
}

function createToolchains({ managed, environment = () => process.env } = {}) {
  const cache = new Map();
  const lifetime = 5 * 60 * 1000;

  function installed(tool, fresh = false) {
    const entry = cache.get(tool);
    if (entry && !fresh && Date.now() - entry.at < lifetime) return entry.found;
    const found = findInstalled(tool, { managed, env: environment() });
    cache.set(tool, { at: Date.now(), found });
    found.catch(() => cache.delete(tool));
    return found;
  }

  // For the Loadout sheet: what the project asks for and every version found.
  async function inspect(directory, fresh = false) {
    if (!isLocalPath(directory)) throw new Error('Choose a valid project folder.');
    const [wanted, ...lists] = await Promise.all([readProject(directory), ...toolNames.map(tool => installed(tool, fresh))]);
    const tools = {};
    toolNames.forEach((tool, index) => {
      const want = wanted[tool];
      const match = want && (want.wrapper ? wrapperInstalled(want, lists[index]) : matchVersion(tool, want, lists[index]));
      tools[tool] = {
        installed: lists[index].map(item => ({ ...item, short: shortVersion(tool, item.version), shown: shownFolder(item.home), shownBin: shownFolder(item.bin) })),
        wanted: want ? { text: want.text, short: want.short, source: want.source, wrapper: Boolean(want.wrapper), key: match?.key || null } : null,
        hint: wanted.hint?.tool === tool ? { short: wanted.hint.short, source: wanted.hint.source } : null,
      };
    });
    return { tools };
  }

  // For a new terminal. A version that cannot be found is looked for once more, in case it was just installed.
  async function resolve(project) {
    if (!project || typeof project !== 'object' || !isLocalPath(project.directory)) return null;
    const settings = projectEnvironment(project.environment);
    const wanted = await readProject(project.directory);
    const resolved = {};
    await Promise.all(toolNames.map(async tool => {
      const choice = settings.tools[tool];
      const needed = choice ? choice !== 'system' : wanted[tool] && (!wanted[tool].wrapper || wanted[tool].text);
      const look = async fresh => resolveTool(tool, wanted[tool], choice, needed ? await installed(tool, fresh) : []);
      const first = await look(false);
      const gone = needed && (!first.bin || !await fs.stat(first.bin).catch(() => null));
      resolved[tool] = gone ? await look(true) : first;
    }));
    return { tools: resolved, ...terminalChanges(resolved, settings.variables) };
  }

  return { inspect, resolve, list: tool => installed(tool, true), forget: tool => cache.delete(tool) };
}

function registerToolchains({ handle, managed, environment }) {
  const toolchains = createToolchains({ managed, environment });
  handle('toolchains:inspect', (directory, fresh) => toolchains.inspect(directory, fresh === true));
  return toolchains;
}

module.exports = registerToolchains;
Object.assign(module.exports, {
  createToolchains, projectEnvironment, readProject, wantedVersion, matchVersion, javaVersion, compareVersions, toolPatterns, findInstalled, inspectVersion, readText, isFile, programVersion, resolveTool, terminalChanges, toolNames,
});

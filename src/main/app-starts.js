'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { isLocalPath } = require('./util');
const { readText, isFile } = require('./toolchains');

// How a project's apps start, from its own files: package.json scripts, Spring Boot, Quarkus and Micronaut through
// Maven or Gradle, and Docker Compose, in the project folder and its direct subfolders. Files are only read. Only
// known names reach a command, so nothing a file says can add words to one.
const skipped = /^(?:\.|node_modules$|target$|build$|dist$|out$|vendor$|bin$|obj$)/i;
const folderLimit = 60;
const startLimit = 24;
const scriptName = /^(?:dev|start|serve|develop)(?::[\w-]{1,30}){0,2}$/;
const lockFiles = [['pnpm', 'pnpm-lock.yaml'], ['yarn', 'yarn.lock'], ['bun', 'bun.lock'], ['bun', 'bun.lockb'], ['npm', 'package-lock.json']];
const composeFiles = ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml'];

async function packageManager(folder, manifest) {
  const named = /^(npm|pnpm|yarn|bun)@/.exec(typeof manifest?.packageManager === 'string' ? manifest.packageManager : '')?.[1];
  if (named) return named;
  for (const [name, file] of lockFiles) if (await isFile(path.join(folder, file))) return name;
  return undefined;
}

async function scriptStarts(folder, root) {
  let manifest;
  try { manifest = JSON.parse(await readText(path.join(folder, 'package.json'), 1024 * 1024)); } catch {}
  const scripts = manifest?.scripts;
  if (!scripts || typeof scripts !== 'object') return [];
  const names = Object.keys(scripts).filter(name => scriptName.test(name) && typeof scripts[name] === 'string');
  if (!names.length) return [];
  // A subfolder of a workspace has its lock file in the project folder.
  const manager = await packageManager(folder, manifest) || (folder !== root && await packageManager(root)) || 'npm';
  const order = name => ['dev', 'start', 'serve', 'develop'].indexOf(name.split(':')[0]) + (name.includes(':') ? 10 : 0);
  return names.sort((a, b) => order(a) - order(b)).slice(0, 8).map(name => ({ name, command: manager + ' run ' + name }));
}

function mavenGoal(pom) {
  if (!pom || /<packaging>\s*pom\s*</.test(pom)) return undefined;
  return [['Spring Boot', 'spring-boot-maven-plugin', 'spring-boot:run'], ['Quarkus', 'quarkus-maven-plugin', 'quarkus:dev'], ['Micronaut', 'micronaut-maven-plugin', 'mn:run']]
    .find(([, plugin]) => pom.includes(plugin));
}

function gradleTask(build) {
  // A root build often names a plugin for its modules only.
  const used = (build || '').split(/\r?\n/).filter(line => !/^\s*\/\/|\bapply\s*\(?\s*false/.test(line)).join('\n');
  return [['Spring Boot', /org\.springframework\.boot['"]|libs\.plugins\.spring\.?boot\b/i, 'bootRun'], ['Quarkus', /['"]io\.quarkus['"]/, 'quarkusDev'],
    ['Micronaut', /['"]io\.micronaut\.application['"]/, 'run'], ['Application', /\bid\s*\(?\s*['"]application['"]|^\s*application\s*$/m, 'run']]
    .find(([, plugin]) => plugin.test(used));
}

// `posix` is true for a shell that calls ./mvnw, also WSL on Windows.
async function buildStarts(folder, root, posix) {
  const child = folder === root ? '' : path.basename(folder);
  const read = name => readText(path.join(folder, name), 512 * 1024);
  const [pom, gradle, kotlin] = await Promise.all([read('pom.xml'), read('build.gradle'), read('build.gradle.kts')]);
  const starts = [];
  const add = async (kind, tool, script, goal, moduleCall) => {
    const file = script + (posix ? '' : tool === 'mvn' ? '.cmd' : '.bat');
    const call = (posix ? './' : '.\\') + file;
    if (await isFile(path.join(folder, file))) starts.push({ name: kind, command: call + ' ' + goal });
    // A module without a wrapper of its own starts from the project folder. Its name goes into the command.
    else if (child && /^\w[\w.-]{0,60}$/.test(child) && await isFile(path.join(root, file))) starts.push({ name: kind, command: call + ' ' + moduleCall(child), directory: root });
    else starts.push({ name: kind, command: tool + ' ' + goal });
  };
  const maven = mavenGoal(pom);
  if (maven) await add(maven[0], 'mvn', 'mvnw', maven[2], name => '-pl ' + name + ' ' + maven[2]);
  const task = gradleTask(gradle ?? kotlin);
  if (task) await add(task[0], 'gradle', 'gradlew', task[2], name => ':' + name + ':' + task[2]);
  return starts;
}

async function composeStarts(folder) {
  for (const file of composeFiles) if (await isFile(path.join(folder, file))) return [{ name: 'Docker Compose', command: 'docker compose up' }];
  return [];
}

// Every start command: { name, command, directory }. The project folder's own come first.
async function readStarts(directory, posix = process.platform !== 'win32') {
  if (!isLocalPath(directory)) throw new Error('Choose a valid project folder.');
  let entries;
  try { entries = await fs.readdir(directory, { withFileTypes: true }); }
  catch { throw new Error('The project folder could not be read.'); }
  const children = entries.filter(entry => entry.isDirectory() && !skipped.test(entry.name) && !/[\x00-\x1f\x7f]/.test(entry.name))
    .map(entry => entry.name).sort((a, b) => a.localeCompare(b)).slice(0, folderLimit);
  const found = await Promise.all(['', ...children].map(async child => {
    const folder = child ? path.join(directory, child) : directory;
    const starts = (await Promise.all([scriptStarts(folder, directory), buildStarts(folder, directory, posix), composeStarts(folder)])).flat();
    return starts.map(start => ({ directory: folder, ...start, name: (child ? child + ' · ' : '') + start.name }));
  }));
  return found.flat().slice(0, startLimit);
}

function registerAppStarts({ handle }) {
  handle('projects:starts', (directory, posix) => readStarts(directory, posix === true || process.platform !== 'win32'));
}

module.exports = registerAppStarts;
module.exports.readStarts = readStarts;

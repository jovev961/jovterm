'use strict';
// The start commands found in a project's files, for both kinds of shell, on every system.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { readStarts } = require('../src/main/app-starts');

const windows = process.platform === 'win32';
const spring = '<project><build><plugins><plugin><artifactId>spring-boot-maven-plugin</artifactId></plugin></plugins></build></project>';

async function project(t, files) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-starts-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, ...name.split('/'));
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, typeof text === 'string' ? text : JSON.stringify(text));
  }
  return async posix => (await readStarts(root, posix)).map(({ name, command, directory }) => [name, command, path.relative(root, directory)]);
}

test('scripts start with the project’s own package manager, dev first', async t => {
  const scripts = { build: 'x', start: 'x', dev: 'vite', 'dev:api': 'x', test: 'x', prestart: 'x', serve: 'x' };
  for (const [manager, files] of Object.entries({ npm: {}, pnpm: { 'pnpm-lock.yaml': '' }, yarn: { 'yarn.lock': '' }, bun: { 'bun.lock': '' } })) {
    const starts = await project(t, { 'package.json': { scripts }, ...files });
    assert.deepEqual(await starts(true), [['dev', manager + ' run dev', ''], ['start', manager + ' run start', ''], ['serve', manager + ' run serve', ''], ['dev:api', manager + ' run dev:api', '']], manager);
  }
  const named = await project(t, { 'package.json': { packageManager: 'pnpm@9.1.0', scripts: { dev: 'x' } }, 'package-lock.json': '{}' });
  assert.deepEqual(await named(true), [['dev', 'pnpm run dev', '']]);
  const workspace = await project(t, { 'pnpm-lock.yaml': '', 'web/package.json': { scripts: { dev: 'x' } }, 'node_modules/x/package.json': { scripts: { dev: 'x' } }, '.cache/package.json': { scripts: { dev: 'x' } } });
  assert.deepEqual(await workspace(true), [['web · dev', 'pnpm run dev', 'web']]);
});

test('Maven and Gradle apps use the wrapper the shell can call', async t => {
  const maven = await project(t, { 'pom.xml': spring, mvnw: '', 'mvnw.cmd': '' });
  assert.deepEqual(await maven(true), [['Spring Boot', './mvnw spring-boot:run', '']]);
  assert.deepEqual(await maven(false), [['Spring Boot', '.\\mvnw.cmd spring-boot:run', '']]);
  const bare = await project(t, { 'pom.xml': spring.replace('spring-boot-maven-plugin', 'quarkus-maven-plugin') });
  assert.deepEqual(await bare(true), [['Quarkus', 'mvn quarkus:dev', '']]);
  const gradle = await project(t, { 'build.gradle.kts': 'plugins {\n  id("org.springframework.boot") version "3.4.0"\n}', gradlew: '', 'gradlew.bat': '' });
  assert.deepEqual(await gradle(true), [['Spring Boot', './gradlew bootRun', '']]);
  assert.deepEqual(await gradle(false), [['Spring Boot', '.\\gradlew.bat bootRun', '']]);
  for (const [build, kind, task] of [["plugins { id 'io.quarkus' }", 'Quarkus', 'quarkusDev'], ['plugins { id("io.micronaut.application") }', 'Micronaut', 'run'], ["plugins {\n  id 'application'\n}", 'Application', 'run'], ['plugins {\n  alias(libs.plugins.spring.boot)\n}', 'Spring Boot', 'bootRun']]) {
    assert.deepEqual(await (await project(t, { 'build.gradle': build }))(true), [[kind, 'gradle ' + task, '']], build);
  }
});

test('modules start through the project folder’s wrapper, and a root that only lists them does not', async t => {
  const maven = await project(t, { 'pom.xml': spring.replace('<build>', '<packaging>pom</packaging><build>'), mvnw: '', 'api/pom.xml': spring, 'web/package.json': { scripts: { dev: 'vite' } } });
  assert.deepEqual(await maven(true), [['api · Spring Boot', './mvnw -pl api spring-boot:run', ''], ['web · dev', 'npm run dev', 'web']]);
  const gradle = await project(t, { 'build.gradle': "plugins {\n  id 'org.springframework.boot' version '3.4.0' apply false\n}", 'gradlew.bat': '', 'api/build.gradle': "plugins { id 'org.springframework.boot' }" });
  assert.deepEqual(await gradle(false), [['api · Spring Boot', '.\\gradlew.bat :api:bootRun', '']]);
});

test('nothing a file or folder is called adds words to a command', async t => {
  const starts = await project(t, {
    'package.json': { packageManager: 'evil && x@1', scripts: { 'dev && rm': 'x', 'dev;x': 'x', 'start $(x)': 'x', dev: 7, start: 'x' } },
    mvnw: '', 'a & b/pom.xml': spring, 'compose.yaml': 'services: {}',
  });
  assert.deepEqual(await starts(true), [['start', 'npm run start', ''], ['Docker Compose', 'docker compose up', ''], ['a & b · Spring Boot', 'mvn spring-boot:run', 'a & b']]);
});

test('odd files and folders are no start, and a missing folder says so', async t => {
  assert.deepEqual(await (await project(t, { 'package.json': '{ broken', 'pom.xml/x': '', 'build.gradle': "// id 'org.springframework.boot'", 'README.md': 'npm run dev' }))(true), []);
  assert.deepEqual(await (await project(t, { 'package.json': 'null' }))(true), []);
  assert.deepEqual(await (await project(t, { 'package.json': { scripts: ['dev'] } }))(true), []);
  await assert.rejects(readStarts(path.join(os.tmpdir(), 'jovterm-not-there')), /could not be read/);
  await assert.rejects(readStarts('relative'), /valid project folder/);
  await assert.rejects(readStarts(windows ? '\\\\?\\C:\\x\0' : '/x\0'), /valid project folder|could not be read/);
});

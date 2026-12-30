'use strict';
// The startup lines of real tools, however the output is cut, and what must not count as an app that is ready.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createReadyWatch, readyWatched, readyPrompt, readyAddress } = require('../src/renderer/core/terminal-ready');

function watch() {
  const found = [];
  let time = 0;
  let jobs = [];
  const watcher = createReadyWatch(info => found.push(info), {
    clock: () => time,
    later: (run, delay) => { const job = { run, at: time + delay }; jobs.push(job); return job; },
    cancel: job => { jobs = jobs.filter(item => item !== job); },
  });
  const wait = ms => {
    const end = time + ms;
    for (;;) {
      const next = jobs.filter(job => job.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      jobs = jobs.filter(job => job !== next);
      time = next.at;
      next.run();
    }
    time = end;
  };
  return { ...watcher, found, wait };
}

const spring = '2026-12-30T10:00:03.120+02:00  INFO 4711 --- [billing] [  restartedMain] o.s.b.w.embedded.tomcat.TomcatWebServer  : Tomcat started on port 8081 (http) with context path \'/\'\r\n' +
  '2026-12-30T10:00:03.140+02:00  INFO 4711 --- [billing] [  restartedMain] com.example.billing.BillingApplication   : Started BillingApplication in 3.912 seconds (process running for 4.401)\r\n';
const samples = {
  'Spring Boot 3': [spring, 'Spring Boot', 'BillingApplication', 'http://localhost:8081'],
  'Spring Boot 2': ['2021-01-01 10:00:00.000  INFO 1 --- [  main] o.s.b.w.embedded.tomcat.TomcatWebServer  : Tomcat started on port(s): 8443 (https) with context path \'\'\n2021-01-01 10:00:00.100  INFO 1 --- [  main] c.e.shop.ShopApplication : Started ShopApplication in 2.5 seconds (JVM running for 3.1)\n', 'Spring Boot', 'ShopApplication', 'https://localhost:8443'],
  Quarkus: ['2026-12-30 10:00:01,234 INFO  [io.quarkus] (Quarkus Main Thread) orders 1.0.0-SNAPSHOT on JVM (powered by Quarkus 3.8.1) started in 1.532s. Listening on: http://localhost:8080\n', 'Quarkus', '', 'http://localhost:8080'],
  Micronaut: ['10:00:01.123 [main] INFO  io.micronaut.runtime.Micronaut - Startup completed in 612ms. Server Running: http://localhost:8080\n', 'Micronaut', '', 'http://localhost:8080'],
  Tomcat: ['30-Dec-2026 10:00:01.123 INFO [main] org.apache.catalina.startup.Catalina.start Server startup in [1234] milliseconds\n', 'Tomcat', '', ''],
  Vite: ['\n  \x1b[32m\x1b[1mVITE\x1b[22m v5.4.2\x1b[39m  \x1b[2mready in \x1b[0m\x1b[1m345\x1b[22m\x1b[2m\x1b[0m ms\x1b[22m\n\n  \x1b[32m➜\x1b[39m  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://localhost:\x1b[1m5173\x1b[22m/\x1b[39m\n  ➜  Network: use --host to expose\n', 'Vite', '', 'http://localhost:5173'],
  'Vite through ConPTY': ['\x1b[?25l\x1b[2J\x1b[m\x1b[3;3H\x1b[32m\x1b[1mVITE\x1b[22m v6.0.1\x1b[m\x1b[2Cready in 512 ms\x1b[5;3H➜  Local:\x1b[3Chttp://localhost:5174/\x1b[K\x1b[6;3H', 'Vite', '', 'http://localhost:5174'],
  'Next.js': ['   ▲ Next.js 14.1.0\n   - Local:        http://localhost:3000\n\n ✓ Starting...\n ✓ Ready in 1823ms\n', 'Next.js', '', 'http://localhost:3000'],
  'Next.js 12': ['ready - started server on 0.0.0.0:3000, url: http://localhost:3000\n', 'Next.js', '', 'http://localhost:3000'],
  Angular: ['Application bundle generation complete. [2.345 seconds]\n\nWatch mode enabled. Watching for file changes...\n  ➜  Local:   http://localhost:4200/\n', 'Angular', '', 'http://localhost:4200'],
  'Angular 15': ['** Angular Live Development Server is listening on localhost:4200, open your browser on http://localhost:4200/ **\n', 'Angular', '', 'http://localhost:4200'],
  webpack: ['<i> [webpack-dev-server] Loopback: http://localhost:8080/, http://[::1]:8080/\nwebpack 5.90.0 compiled successfully in 1234 ms\n', 'webpack', '', 'http://localhost:8080'],
  Nuxt: ['Nuxt 3.10.0 with Nitro 2.8.1\n\n  ➜ Local:    http://localhost:3000/\n  ➜ Network:  use --host to expose\n\n✔ Vite client built in 21ms\n✔ Nuxt Nitro server built in 512 ms\n', 'Nuxt', '', 'http://localhost:3000'],
  Astro: ['\n astro  v4.4.0 ready in 213 ms\n\n┃ Local    http://localhost:4321/\n┃ Network  use --host to expose\n', 'Astro', '', 'http://localhost:4321'],
  'Docker Compose': ['web-1  |   VITE v5.4.2  ready in 345 ms\nweb-1  |   ➜  Local:   http://localhost:5173/\n', 'Vite', '', 'http://localhost:5173'],
};

test('each framework is recognized once, whole or cut anywhere', () => {
  for (const [name, [text, app, title, address]] of Object.entries(samples)) {
    for (const size of [text.length, 1, 7, 64]) {
      const run = watch();
      run.start('npm run dev');
      run.wait(4000);
      for (let at = 0; at < text.length; at += size) run.feed(text.slice(at, at + size));
      assert.deepEqual(run.found, [], name + ' waits to see that it still runs');
      run.wait(1900);
      assert.deepEqual(run.found, [{ app, name: title, address, elapsed: 4000 }], name + ' in pieces of ' + size);
      run.feed(text);
      run.wait(5000);
      assert.equal(run.found.length, 1, name + ' again');
    }
  }
});

test('a last line without a break counts once the output rests', () => {
  const run = watch();
  run.start('./mvnw spring-boot:run');
  run.feed(spring.trimEnd());
  run.wait(2000);
  assert.equal(run.found[0].name, 'BillingApplication');
});

test('an old log, a build and other programs do not count', () => {
  const log = watch();
  log.start('node print-log.js');
  log.feed(spring);
  log.wait(1000);
  log.stop();
  log.wait(5000);
  assert.deepEqual(log.found, [], 'the command ended');

  for (const text of [
    '\nReady in 5 minutes\n', 'Local: http://localhost:3000\n', 'webpack 5.90.0 compiled successfully in 1234 ms\n',
    'Application bundle generation complete. [2.345 seconds]\n', 'the server started in 3 seconds\n', 'Started by user admin in 3 seconds\n',
    '<i> [webpack-dev-server] Loopback: http://localhost:8080/\nwebpack 5.90.0 compiled with 1 error in 900 ms\n', 'vite v5.4.2 building for production...\n✓ built in 1.2s\n',
  ]) {
    const run = watch();
    run.start('npm run build');
    run.feed(text);
    run.wait(5000);
    assert.deepEqual(run.found, [], text);
  }
  const idle = watch();
  idle.feed(spring);
  idle.wait(5000);
  assert.deepEqual(idle.found, [], 'no command runs');
});

test('programs that show logs are not read, the ones that start apps are', () => {
  for (const command of ['tail -f app.log', 'Get-Content app.log -Wait', 'less app.log', 'docker logs -f web', 'docker compose logs -f', 'kubectl -n x logs pod', 'ssh box', '/usr/bin/tail -f x', 'claude', 'sudo journalctl -f', '']) assert.equal(readyWatched(command), false, command);
  for (const command of ['npm run dev', './gradlew bootRun', '.\\mvnw.cmd spring-boot:run', 'docker compose up', 'java -jar app.jar', 'npx vite', 'make run']) assert.equal(readyWatched(command), true, command);
});

test('without prompt reports the row at Enter names the command, and its prompt coming back ends it', () => {
  assert.deepEqual(readyPrompt('ann@box:~/shop$ npm run dev'), { prompt: 'ann@box:~/shop$', command: 'npm run dev' });
  assert.deepEqual(readyPrompt('\u276f npx vite'), { prompt: '\u276f', command: 'npx vite' });
  assert.equal(readyPrompt('ann@box:~$'), undefined);
  assert.equal(readyPrompt('Password:'), undefined);
  for (const running of [true, false]) {
    const run = watch();
    run.start('node print-log.js', () => running);
    run.feed(spring);
    run.wait(3000);
    assert.equal(run.found.length, running ? 1 : 0);
  }
});

test('heavy output ends the reading, and addresses are cleaned', () => {
  const run = watch();
  run.start('npm run dev');
  for (let i = 0; i < 300; i++) run.feed('x'.repeat(16 * 1024));
  run.feed(samples.Vite[0]);
  run.wait(5000);
  assert.deepEqual(run.found, []);
  assert.equal(readyAddress('http://0.0.0.0:8080/api?token=1#x'), 'http://localhost:8080/api');
  assert.equal(readyAddress('http://user:secret@localhost:8080/'), 'http://localhost:8080');
  assert.equal(readyAddress('javascript:alert(1)'), '');
  assert.equal(readyAddress('http://['), '');
});

# JovTerm performance

## Reproduce the Windows baseline

From the repository root with dependencies installed and a desktop session available:

```powershell
npm run benchmark -- --out "$env:TEMP/jovterm-perf.json"
npm run benchmark -- --check
```

Use the same machine, display, power conditions, Electron version, and PowerShell profile for a comparison. Run at least three repetitions for a release decision and report medians and outliers. The checked-in data is one matched before/after pair from the working tree, so small differences and unrelated stage timings are directional. The benchmark enters the real Electron main process under an isolated temporary profile, opens the real window, sends terminal input, and uses the existing pane and workspace entry points. The temporary profiles use the `jovterm-benchmark-` prefix in the OS temp directory.

The reference host was Windows build 26200 x64, Intel Core i7-1255U, 12 logical cores, 15.7 GiB RAM, Electron 45.5.0, Chromium 156, and embedded Node 24.22.3. Electron reported hardware acceleration enabled. The starting pane uses the app's PowerShell profile including its local prompt configuration. Additional panes use Command Prompt. Captures are from source mode.

- **Process memory and count.** Combine Electron metric PIDs and tracked shell PIDs with available Windows parent/child discovery. Sum private committed bytes and working sets from Windows process counters. Shared pages can be counted multiple times in summed working sets, so use private bytes for gate comparisons. The raw reports include per-process-type totals and GPU process working set. That is CPU-side memory for the GPU process. Dedicated VRAM was unavailable.
- **CPU and idle.** Compare cumulative CPU counters between two samples, expressed as a percentage of one logical core. Over 100% means more than one core's worth of CPU. Stages include power and OS noise. Short-lived child processes that exit before sampling can be missed in CPU totals. Idle and minimized samples wait 1.4 and 1.8 seconds respectively, plus sampling overhead. A report indicates whether ancestry was available.
- **Time and rendering.** Startup measures JavaScript main entry to first nonblank xterm buffer content. It includes shell initialization and excludes OS loading before main entry. Seven interactive input samples measure from installing the renderer observer to a parsed response marker, including input injection and shell work. The burst drives 5,000 lines and records time to a completion marker and the longest sampled animation-frame interval. These are parsed-output and frame-scheduling measures, not a physical key-to-display measurement.
- **IPC and resources.** The harness counts application IPC calls and outbound messages per stage, plus main-process Timeout and Immediate resources at each sampling boundary. This is not a Chromium-internal, native timer, or compositor trace. Code inspection found one-shot notification and tooltip delays, event-driven directory probes, resize observers, and no app-owned recurring renderer polling. Cleanup tracks remaining renderer sessions and known shell PIDs after 12 create/close cycles and closing restored tabs. Memory retention at a sampling boundary can reflect allocator or graphics caches. A heap or handle trend over a longer run is needed to establish a leak.
- **Workspace and background.** Restore two saved split layouts, alternate the resulting tabs 30 times, and wait for two animation frames. The current Open Workspace action appends tabs. Then minimize with all five shells running and measure quiet background behavior.

## Reference measurements

Values are baseline → batched. Memory is MiB and CPU is percent of one logical core. See [baseline JSON](../performance/baseline.json) and [batched JSON](../performance/batched.json) for process-type, GPU, IPC, and timer detail.

| Scenario | Private memory | Working set | Processes | CPU | Timing or activity |
| --- | ---: | ---: | ---: | ---: | --- |
| Startup | 345.1 → 341.3 | 507.6 → 505.1 | 7 → 7 | — | First terminal text 1,194 → 1,225 ms |
| One terminal idle | 344.7 → 340.7 | 507.7 → 505.2 | 7 → 7 | 0.8 → 1.5% | No app IPC and zero sampled main timers |
| Four visible panes idle | 428.6 → 423.1 | 603.4 → 598.3 | 13 → 13 | 2.2 → 0.7% | No app IPC in either sample |
| Eight visible panes idle | 534.6 → 530.1 | 721.5 → 716.3 | 21 → 21 | 1.5 → 0.7% | One application renderer in both runs |
| 5,000 lines with eight panes | 584.2 → 568.2 | 775.2 → 758.8 | 21 → 21 | 184.9 → 157.0% | 9,311 → 299 output messages, 1,176 → 930 ms, 17.5 → 16.8 ms longest sampled frame interval |
| Create/close 12 panes | 507.1 → 490.8 | 674.6 → 657.7 | 7 → 7 | 61.2 → 65.9% | Private growth from pre-churn sample +34.5 → +28.4 MiB |
| Restore four panes and switch | 573.1 → 561.7 | 755.4 → 746.0 | 15 → 15 | 68.1 → 84.9% | Restore 153 → 218 ms, 30 switches plus frames 159 → 259 ms |
| Minimized with five shells | 572.5 → 559.2 | 755.4 → 743.7 | 15 → 15 | 0.6 → 0.6% | No app IPC and zero sampled main timers |
| Settled back to one pane | 504.8 → 492.8 | 673.6 → 661.8 | 7 → 7 | — | One renderer session and zero closed shell PIDs remaining |

Median interactive command latency was 65.0 → 46.1 ms (seven samples per run). One-pane GPU-process working set was 130.4 → 129.4 MiB. Twelve main timer resources were sampled after churn in both runs and cleared by the minimized sample. The existing node-pty `AttachConsole failed` diagnostic still occurs when closing sessions. The PID check passed for known shells. This does not establish long-run memory stability, prove native helper cleanup for all external processes, or compare JovTerm with Wave Terminal.

## Bottlenecks and mitigation

- **Implemented** · Bursty ConPTY output previously paid an IPC send per incoming chunk. Send the first chunk immediately after a quiet period, then coalesce trailing chunks for up to about 4 ms, with a 16 Ki UTF-16 code-unit queue bound per session. Flush before sending exit and discard pending output on pane close. This reduced output IPC by about 97% in the matched run. The bound covers the coalescer, not downstream queues.
- **Next** · Measure long-session retention and teardown with heap, GPU, handle, and process traces. The baseline retained about 160 MiB of additional private bytes after returning from the stress workload to one pane. Separate shell, renderer, allocator and compositor effects before attributing it to a leak.
- **Next** · Measure restore and switching separately and address repeated sidebar rebuilds, fitting, and per-pane Git probes. Both timed workspace stages were slower in the paired run. The batching change only touches PTY output. Repeat the workload and profile before attributing the difference.
- **Next** · Establish backpressure for sustained output end to end, and visibility-based scheduling for widgets. Keep ordered VT parsing for live terminals. Avoid replacing direct terminal input with periodic flushing.

## Performance gates

The automated `--check` gate uses conservative reference-host limits. Run it on a Windows desktop runner with equivalent resources and an available process tree. Compare trend metrics independently. If a machine, runtime, prompt, or workload changes, record it and establish a new reference instead of silently raising the limits.

| Metric | Automated ceiling |
| --- | ---: |
| Startup to first terminal text | 2,400 ms |
| Median interactive command | 130 ms |
| Private committed memory for one / four / eight panes | 425 / 520 / 650 MiB |
| One-pane idle and minimized CPU | 5% of one logical core |
| Burst output IPC | 1,500 messages |
| Burst completion and largest sampled frame interval | 4,000 ms / 80 ms |
| Post-churn private memory increase | 80 MiB |
| Four-terminal restore / 30 switches to frame completion | 600 / 500 ms |

Also enforce one application renderer at eight panes, zero application IPC and sampled main timers at settled idle/minimized, bounded 4,000-line scrollback plus viewport (the default; Settings → Terminal → Scrollback allows 1,000 to 100,000 lines per terminal, about 14 MB of cell data per 10,000 lines at 120 columns by xterm's 12 bytes per cell, calculated rather than measured, and the benchmark keeps the default), and zero surviving tracked closed shells. The independent budget run passed and recorded 325 output messages and zero tracked closed shells. The desktop regression run also passed final output ordering before the exit notification, terminal I/O, search, workspace restore, previews, SSH refusal, and settings persistence. The short automated check is a smoke gate. Profile sustained workloads, simultaneous activity across panes, and long-duration churn before making release performance claims.

New widgets must be idle without a visible consumer, share system sampling and watchers, and release timers, observers and leases on close. Use bounded queues and caches and keep IPC payloads scoped. Any additional renderer, dependency, synchronous hot-path work, or new background activity requires a measured justification in the change. See [AGENTS.md](../AGENTS.md) for the permanent requirements.


## Phase 4 modular workspace measurements

The same Windows 26200 x64 host ran the benchmark before and after the changes with Electron 45.5.0 and the existing thresholds. The harness now explicitly visits the two restored tabs before checking that all four restored terminals are running. The restore timer includes this first visit. The frame wait now fails after five seconds if it receives no frames.

| Metric | Before | First completed after | Final after |
| --- | ---: | ---: | ---: |
| Startup to first text (ms) | 1,591.7 | 788.0 | 795.5 |
| Median interactive command (ms) | 43.5 | 28.6 | 29.3 |
| Private memory, one / four / eight panes (MiB) | 299.8 / 389.9 / 477.7 | 290.9 / 384.5 / 488.0 | 297.5 / 388.4 / 490.3 |
| One-pane / minimized CPU (% of one logical core) | 6.1 / 11.8 | 0.8 / 8.7 | 2.4 / 0.0 |
| 5,000-line burst duration (ms) | 1,604.9 | 5,194.1 | 907.1 |
| Longest sampled burst frame interval (ms) | No frames sampled | 5,147.3 | 17.3 |
| Burst terminal data messages | 504 | 575 | 284 |
| Private memory added after 12-pane churn (MiB) | 46.5 | 50.0 | 38.2 |
| Restore four terminals (ms) | 311.8 | 168.2 | 135.8 |
| 30 tab switches to frame completion (ms) | 1,101,154.7 | 212.2 | 144.6 |
| Settled private memory at one pane (MiB) | 376.8 | 448.7 | 443.9 |
| Surviving tracked closed shells | 0 | 0 | 0 |

The final run passed all thresholds and recorded one application renderer, zero settled idle and minimized IPC, and zero sampled main timers at those boundaries. The before run exceeded both CPU ceilings and the tab-switch limit. Its extreme switch interval and missing burst frames make those data unsuitable for comparison. The first completed after run exceeded the minimized CPU, burst duration, and burst frame limits. Two additional attempts timed out waiting for terminal startup during restore or pane creation and did not produce reports. The final run retained 67.1 MiB more private memory than the baseline after settling back to one pane. A controlled multi-run trace is needed to distinguish cache retention from a regression. This is a smoke test with a noisy baseline and does not establish a release trend.

The functional suite checks that filesystem changes are observed while the explorer is visible, that the last hidden consumer stops native notifications, and that the listing refreshes on resume. The terminal benchmark does not measure mixed-widget memory or long-session throughput.

Raw reports are available for [before](../performance/phase4-before.json), [first completed after](../performance/phase4-after.json), and [final after](../performance/phase4-final.json).

## Phase 5 monitoring measurements

Run the existing gate and monitoring workloads together on Windows:

```powershell
npm run benchmark -- --check --monitoring --out performance/phase5-local.json
```

The benchmark runs the unchanged terminal workloads first, then measures a terminal with one System Monitor, one Process Manager, and two of each. The mixed layout preserves the terminal's width while arranging the four monitoring panes alongside it. Visible stages wait 6.8 seconds. The harness counts backend field queries and outbound metric batches alongside the existing process-tree, CPU, IPC, frame-gap, and output-marker measurements. It drives 5,000 and 20,000 PowerShell lines with four monitoring leases active, then hides the widgets by maximizing the terminal, closes them, and runs 12 open/close cycles. The sustained workload requires an actual metrics batch during terminal output. Hidden and closed settle checks require zero active leases, field queries, collector timers, and metric IPC. The separate desktop suite verifies helper release and compares its PID across multiple consumers.

The default System Monitor workload covers CPU, RAM and paging file, disk, and network. CPU cores share the CPU sample, hardware sensors run no faster than every 5 seconds, and disk, GPU and processes have a 2-second floor. Disk capacity is refreshed about every 15 seconds and Windows paging-file counters about every 5 seconds. GPU uses the busiest Windows GPU engine. Firmware may omit a CPU thermal zone, and Windows-reported clock speed can reflect the nominal clock. Network aggregates active non-loopback and non-tunnel interfaces, so virtual interfaces can contribute to the result. Process CPU is normalized to machine logical-core capacity. Process memory is working set, with private bytes in details. The provider caps each process snapshot at 8,192 rows.

### Results

Three completed runs used Windows 26200, the 12-logical-core i7-1255U reference host, Electron 45.5.0, Chromium 156, and the existing PowerShell profile. The pre-change attempt failed the Electron install ACL check before launch. The before column uses the archived Phase 4 final result on the same reference host. Use this comparison as directional.

| Terminal-only metric | Phase 4 final | Phase 5 median |
| --- | ---: | ---: |
| Startup to first terminal text | 795.5 ms | 670.6 ms |
| Median interactive command | 29.3 ms | 30.2 ms |
| Private memory, one / four / eight panes | 297.5 / 388.4 / 490.3 MiB | 294.2 / 391.1 / 496.9 MiB |
| One-pane idle / minimized CPU | 2.4 / 0.0% | 1.6 / 0.6% |
| 5,000-line burst / longest sampled frame interval | 907.1 / 17.3 ms | 892.0 / 17.1 ms |
| Tracked closed shells after settled cleanup | 0 | 0 in all three runs |

| Monitoring scenario | Median private MiB | Median CPU (% of one logical core) | Metric batches during action |
| --- | ---: | ---: | ---: |
| Terminal + System Monitor | 466.5 | 6.5 | 4 |
| Terminal + Process Manager | 464.1 | 4.9 | 3 |
| Terminal + two of each | 471.8 | 9.3 | 6–7 |
| 5,000 lines with four monitors | 462.7 | 134.0 | 0–1 |
| All monitors hidden | 360.1 | 0.4 | 0 |
| 12 monitor open/close cycles | 390.7 | 26.5 | 0 |
| All monitors closed | 370.6 | 0.4 | 0 |

The 5,000-line mixed burst took a median 743.3 ms with a largest observed frame interval of 17.1 ms. The 20,000-line extension ran in the last two captures and finished in 2.72–3.37 seconds with 2–3 metric batches during output and a largest sampled frame interval of 17.3 ms. Throughput comparisons with the eight-terminal stage are directional because the visible layouts differ. Frame intervals measure animation callback scheduling. These short runs do not establish long-session heap or handle trends.

Four simultaneous widgets queried each requested field 3–4 times per window, matching the cadence of a single visible consumer within one sample. All hidden and closed windows recorded zero collector activity, metric IPC, and sampled main timers. Twelve rapid reopen cycles queued six queries per field across alternating widget types, completed with zero leases or collector timers, and delivered no batches before those leases closed. The active PowerShell helper and its Windows console host increased process-tree memory. The mixed runs show this cost and the working-set drop after suspension. Short-lived churn helpers can exit between process-tree samples.

Two runs passed the full existing smoke gate. One run recorded a single `term:exit` during the terminal-only minimized stage and failed the zero-IPC gate before opening any monitoring widget. The existing node-pty `AttachConsole failed` cleanup diagnostic also appeared. All three runs passed the monitoring assertions and recorded zero surviving tracked closed shells at settled cleanup.

Raw reports are available for [run 1](../performance/phase5-run-1.json), [run 2](../performance/phase5-run-2.json), and [run 3](../performance/phase5-run-3.json).


## Phase 6 filesystem measurements

The isolated Electron widget suite measures elapsed time from renderer navigation to the 2,500-entry status, including IPC and its 50 ms polling interval, and a direct IPC tail read against a 2,147,483,667-byte log. The last capture observed **119.3 ms** for the directory with **31 rows** mounted and **3.4 ms** for the tail, returning an 18-character marker after dropping the partial first line. It also checked live append, notification suppression while the tab was hidden, refresh on resume, and no notifications after 12 viewer open/close cycles. These are smoke measurements. The sparse log fixture and short runs do not characterize physical disk throughput or long-running memory. The concurrent terminal probe timed out before returning its parsed output marker, leaving mixed-workload input latency unverified.

Browser blocks are off by default and create no web contents until a visible block opens a page. Each open page is a separate `WebContentsView` with its own renderer processes. They appear in `app.getAppMetrics()` and so in the benchmark's process tree. A browser-heavy run must therefore be compared only with another run that has the same pages open, never with terminal-only references. The benchmark has no Browser workload yet, and no memory or CPU figures for it have been measured. A hidden page stays loaded but is not drawn; closing the block or turning the setting off closes its web contents (`npm run verify:browser` checks the count returns to baseline after 20 cycles).

The Jira block starts no process until a visible block reads and has no timers: each read or change is one short `acli` process, identical reads in flight share one, and statuses and work types are cached for five minutes. Lists and details are bounded (100 work items, 64 KiB descriptions and comments, the last 100 comments). No benchmark was run for it (on request only).

The GitHub block starts no process until a visible block reads, and keeps none running: each read or change is one short `gh` process, and identical reads in flight share one. Its timers run only while the block is visible: every 30 seconds while a workflow run or check is pending, and every minute while the Inbox is shown; hidden or closed blocks stop them and cancel a log read. The one exception is opt-in: with Notify while hidden on (off by default), a hidden block reads unread notifications every five minutes, one short gh process each. Lists, details and logs are bounded (100 items, 50 notifications, 64 KiB bodies, 50 comments, a 512 KiB log tail); Files changed reads at most 300 files and 512 KiB per patch and draws 2,000 lines at a time. No benchmark was run for it (on request only).
Explorer caps each listing at 10,000 entries, with at most 16 expanded folders per widget. The service caps metadata concurrency per scan at 48 and serializes up to 32 pending mutations. Watchers share a canonical directory key and coalesce events for 250 ms, with at most 256 watched directories. The viewer reads up to 1 MiB of editable text, 256 KiB of a large file or log window, 8 KiB for hex, or 4 MiB of encoded image input. Other bounded data includes the syntax and Markdown render windows.

The original baseline attempt was blocked by the Windows AppContainer ACL check. Two subsequent default benchmark attempts launched with Electron's sandbox enabled, but timed out waiting for animation frames during workspace switching. Three reports used `npm run benchmark -- --check --disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion`, with unchanged workloads and gates. The Windows 26200 host used an i7-1255U with 12 logical cores, Electron 45.5.0 and Chromium 156. The previous Phase 5 median is an archived reference under different window-occlusion conditions.

| Terminal workload | Phase 5 median | Phase 6 median |
| --- | ---: | ---: |
| Startup to first terminal text | 670.6 ms | 865.4 ms |
| Median interactive command, median of each run | 30.2 ms | 30.0 ms |
| Private memory, one / four / eight panes | 294.2 / 391.1 / 496.9 MiB | 295.7 / 390.6 / 492.8 MiB |
| 5,000-line burst and longest sampled frame interval | 892.0 / 17.1 ms | 998.8 / 16.9 ms |
| Four-terminal restore / 30 switches | — | 315.7 / 125.3 ms |
| Tracked closed shells surviving cleanup | 0 in all three runs | 0 / 1 / 0 |

Two runs passed all gates. The other completed capture failed the cleanup invariant with one tracked closed shell still present at sampling. The existing node-pty `AttachConsole failed` diagnostic was also present. No like-for-like pre-change comparison or sustained mixed filesystem-plus-terminal performance claim is available. Raw reports are available for [run 3](../performance/phase6-files-after-3.json), [run 4](../performance/phase6-files-after-4.json), and [run 5](../performance/phase6-files-after-5.json).

The optional `--monitoring` extension reached the four-monitor stage with four active leases and six metric batches in its sample. The terminal output marker timed out in the next stage, so the run produced no complete report or gate result.

## Wave layout measurements

Three runs each on the reference host with Electron 45.5.0, using `npm run benchmark -- --check --disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion`. Workloads and gates are unchanged. All nine runs passed every gate. Compare reports with `node scripts/performance-summary.cjs a-1.json,a-2.json b-1.json,b-2.json`. Values are medians.

| Metric | Before | Phase 0 terminal module | Phase 1 block layout | WebGL trial (rejected) |
| --- | ---: | ---: | ---: | ---: |
| Startup to first terminal text (ms) | 874.7 | 803.0 | 684.3 | 724.5 |
| Median interactive command (ms) | 42.0 | 30.1 | 30.0 | 30.2 |
| Private memory, one / four / eight panes (MiB) | 298.9 / 392.5 / 493.4 | 295.1 / 391.3 / 496.7 | 295.3 / 389.8 / 493.5 | 331.6 / 446.7 / 547.8 |
| One-pane idle / minimized CPU (% of one core) | 1.5 / 1.3 | 1.6 / 1.2 | 1.6 / 0.6 | 1.6 / 0.6 |
| 5,000-line burst (ms) | 829.8 | 1,054.1 | 787.2 | 749.4 |
| Growth after 12-pane churn (MiB) | 41.8 | 36.2 | 46.7 | 79.7 |
| Four-terminal restore / 30 switches (ms) | 273.2 / 177.4 | 157.9 / 88.1 | 143.8 / 95.8 | 161.2 / 659.8 |
| Settled back to one pane (MiB) | 448.5 | 445.2 | 447.2 | 673.9 |
| Surviving tracked closed shells | 0 | 0 | 0 | 0 |

The first baseline run had a cold 1,809.5 ms startup, and the burst, restore, and switch times vary between runs. Treat differences between the first three columns as noise. They show no measured regression and do not establish an improvement.

The trial attached `@xterm/addon-webgl` 0.19.0 to visible terminals and released it on suspend. All three runs exceeded a gate for memory, churn growth, or tab switching, with no meaningful throughput gain, so the addon was removed. Pooling contexts was not tried.

One `--monitoring` run passed on the new layout. Four monitoring widgets used 481.0 MiB and 8.9% CPU. Magnifying the terminal over them released every lease. Memory retained after closing panes is still unexplained and remains the next performance investigation. Raw reports are in [performance/wave](../performance/wave/).

### Phase 2 commands, snippets, and projects

Three runs before the phase passed every gate ([phase2-before-1.json](../performance/wave/phase2-before-1.json) to `phase2-before-3.json`). Medians were 735.1 ms startup, 30.3 ms input, 296.0 / 390.8 / 493.2 MiB for one / four / eight panes, a 782.4 ms burst, 41.3 MiB churn growth, 142.8 ms restore, 112.7 ms for 30 switches, and 415.3 MiB settled. **The matching runs after the phase are still outstanding.** The host ran low on memory and the run was stopped, so no before/after comparison exists yet.

Shells and commands that exited by themselves were never released by node-pty 1.1.0, because it frees them only in `kill()`. Thirty short `cmd` commands in a plain Node process, sampled 7 seconds after each batch of ten:

| After 30 exits | Before | After |
| --- | ---: | ---: |
| Private memory (17 MiB at start) | 454 MiB | 21 MiB |
| Threads (13 at start) | 41 | 11 |
| Surviving `conhost.exe` | 30 | 0 |
| Process handles (192 at start) | 623 | 293 |

The After column was measured on a scratch copy with the same release steps. About three native handles per exit remain inside node-pty. The benchmark closes panes instead of letting shells exit, so this does not explain the memory it retains.

Three runs after the File Explorer rebuild passed every gate ([performance/wave/explorer-1.json](../performance/wave/explorer-1.json) to `explorer-3.json`). Medians were 704.4 ms startup, 30.1 ms input, 293.4 / 388.7 / 491.4 MiB for one / four / eight panes, and a 685.1 ms burst. Four-terminal restore measured 309.1 ms (270.9 to 314.2) against 143.8 ms in the Phase 1 runs and 273.2 ms in the original baseline. The workload opens no explorer, and restore time has varied between sessions, but the cause was not isolated. Recheck it with the pane-retention investigation.

## UI refresh and background media

One clean run with terminals always transparent ([ui-transparent-terminals.json](../performance/wave/ui-transparent-terminals.json)) passed every gate but measured a 1123 ms burst, against 773–891 ms in `phase2-before-*`; an earlier run of the same build measured 1029 ms. Terminals therefore use a transparent canvas only while a background image or video is shown, and the default path keeps the opaque canvas. **The after-change runs for the default path are still outstanding:** later runs on 2026-12-04 overlapped heavy IDE and browser load (startup up to 1952 ms, idle CPU about 19%) and were discarded. Background media itself (image, video, blur) has not been benchmarked; measure it separately before relying on it for long sessions.

## File Viewer editor (Monaco) and Code intelligence

A light measurement on 2026-12-17, not the benchmark (the owner asks for benchmarks when memory looks high). Machine: Intel Core i7-1255U, 15.7 GB RAM, Windows 11 Pro build 26300, Electron 45.5.0, `monaco-editor` 0.58.0. Method: an Electron harness with a temporary profile starts the real main process with one Windows PowerShell terminal, opens File Viewers through the native picker (mocked), and samples the process-tree working set (`app.getAppMetrics()`, summed over every process, in MiB) 6 s after each step, taking the median of five samples 400 ms apart. Workers run inside the renderer process, so their memory is in its working set; nothing is counted twice. Files: `file-widgets.js` as `a.js` (about 1,700 lines), the same as `b.ts`, a 3,000-entry `c.json` and `ARCHITECTURE.md` as `d.md`. Each column is the median of three runs; "main" is the same harness on `main` (fd710c5) with the old `<pre>`/`<textarea>` viewer.

| Build | Idle | 1 viewer (a.js) | 4 viewers | 4 viewers, Code intelligence on | After closing them |
| --- | --- | --- | --- | --- | --- |
| main (old viewer) | 405 | 440 | 503 | — | 445 |
| Monaco editor | 393 | 491 | 536 | 764 | 463–469 after 26 s |

- The first viewer costs about 50 MiB more than the old one (Monaco's code, its CSS and one editor), and each further viewer adds about 15 MiB, against about 20 MiB for the old viewer, which put the whole highlighted file in the DOM.
- Code intelligence on with these four files adds about 230 MiB, mostly the TypeScript worker with the full DOM and ES library typings. It is off by default for this reason.
- After the viewers close, Monaco stays loaded for the window (about 60 MiB over idle once garbage collection has run; the first sample 6 s after closing reads 704 MiB when intelligence had been on, 478 MiB when not). Turning intelligence off stops the JSON, JavaScript and TypeScript workers, checked by counting `Worker` construction and `terminate` calls in the page; the shared editor worker stops when the last viewer closes.
- Installer (`electron-builder --win nsis`, built from this branch and from `main` on the same machine): 132.4 MB against 129.4 MB, +3.0 MB. The packaged app holds 15 MB of Monaco (`min/` without translations; `esm/`, `dev/` and the bundled-only dependencies are excluded in `build.files`).
- Not measured: startup time (Monaco is not loaded at startup, so it is unchanged by design), typing latency in the editor, and macOS.

'use strict';
const { spawn } = require('node:child_process');
const { powershellPath, encodeScript } = require('./util');

// One long-lived Windows PowerShell process answers sampling requests that Node cannot
// serve directly (network counters, disk throughput, process lists, serial port names).
// It blocks on stdin between requests, so it uses no CPU while idle, and it is started
// only when the first consumer acquires it and stopped when the last consumer releases it.
const script = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$tab = [char]9
$utf8 = New-Object Text.UTF8Encoding $false
$stdout = New-Object IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$stdout.AutoFlush = $true
$stdin = New-Object IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$swapAt = [datetime]::MinValue
$swap = ''
while ($true) {
  $line = $stdin.ReadLine()
  if ($null -eq $line) { break }
  $space = $line.IndexOf(' ')
  if ($space -ge 0) { $cmd = $line.Substring(0, $space); $arg = $line.Substring($space + 1) } else { $cmd = $line; $arg = '' }
  $out = ''
  try {
    switch ($cmd) {
      'net' {
        $rx = [int64]0; $tx = [int64]0
        foreach ($n in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
          if ($n.OperationalStatus -eq 'Up' -and $n.NetworkInterfaceType -ne 'Loopback' -and $n.NetworkInterfaceType -ne 'Tunnel') {
            $s = $n.GetIPStatistics(); $rx += $s.BytesReceived; $tx += $s.BytesSent
          }
        }
        $out = "$rx $tx"
      }
      'disk' {
        $d = Get-CimInstance -ClassName Win32_PerfRawData_PerfDisk_PhysicalDisk -Filter "Name='_Total'"
        $out = "$($d.DiskReadBytesPersec) $($d.DiskWriteBytesPersec)"
      }
      'volumes' {
        $out = ([IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -eq 'Fixed' -and $_.IsReady } |
          ForEach-Object { "$($_.Name)$tab$($_.TotalSize)$tab$($_.AvailableFreeSpace)" }) -join [char]30
      }
      'swap' {
        if (([datetime]::UtcNow - $swapAt).TotalSeconds -ge 5) {
          $pages = @(Get-CimInstance Win32_PageFileUsage -ErrorAction Stop)
          $total = ($pages | Measure-Object AllocatedBaseSize -Sum).Sum * 1MB
          $used = ($pages | Measure-Object CurrentUsage -Sum).Sum * 1MB
          $swap = "$total$tab$used"
          $swapAt = [datetime]::UtcNow
        }
        $out = $swap
      }
      'hardware' {
        $clocks = @(Get-CimInstance Win32_Processor -Property CurrentClockSpeed | Where-Object { $_.CurrentClockSpeed -gt 0 })
        $frequency = ($clocks | Measure-Object CurrentClockSpeed -Average).Average
        $zones = @(Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature |
          Where-Object { $_.InstanceName -match 'CPU|PROC' -and $_.CurrentTemperature -ge 2332 -and $_.CurrentTemperature -le 4232 })
        $temp = ''
        if ($zones.Count) { $temp = (($zones | Measure-Object CurrentTemperature -Maximum).Maximum / 10 - 273.15).ToString([Globalization.CultureInfo]::InvariantCulture) }
        $out = "$frequency$tab$temp"
      }
      'gpu' {
        $engines = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine)
        if ($engines.Count) {
          $out = ($engines | Group-Object { $_.Name -replace '^pid_\d+_', '' } |
            ForEach-Object { ($_.Group | Measure-Object UtilizationPercentage -Sum).Sum } |
            Measure-Object -Maximum).Maximum
        }
      }
      'procs' {
        $parents = @{}
        foreach ($entry in (Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId)) {
          $parents[[int]$entry.ProcessId] = $entry.ParentProcessId
        }
        $sb = New-Object Text.StringBuilder 65536
        foreach ($p in ([Diagnostics.Process]::GetProcesses() | Select-Object -First 8192)) {
          $c = ''; $s = ''; $w = ''; $b = ''; $session = ''
          try { $c = [int64]$p.TotalProcessorTime.TotalMilliseconds } catch { }
          try { $s = $p.StartTime.ToFileTimeUtc() } catch { }
          try { $w = $p.WorkingSet64; $b = $p.PrivateMemorySize64; $session = $p.SessionId } catch { }
          $name = $p.ProcessName -replace '[\x00-\x1f]', ' '
          [void]$sb.Append($p.Id).Append($tab).Append($name).Append($tab).Append($c).Append($tab).Append($w).Append($tab).Append($b).Append($tab).Append($s).Append($tab).Append($session).Append($tab).Append($parents[$p.Id]).Append([char]30)
          $p.Dispose()
        }
        $out = $sb.ToString()
      }
      'proc' {
        $p = [Diagnostics.Process]::GetProcessById([int]$arg)
        $out = "$($p.ProcessName)$($tab)$($p.StartTime.ToFileTimeUtc())"
        $p.Dispose()
      }
      'end' {
        if (-not ('JovProcess' -as [type])) {
          Add-Type -ErrorAction Stop @"
using System;
using System.Runtime.InteropServices;
public static class JovProcess {
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr handle, out long creation, out long exit, out long kernel, out long user);
  [DllImport("kernel32.dll")] static extern bool TerminateProcess(IntPtr handle, uint code);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  public static string End(int pid, long expected) {
    var handle = OpenProcess(0x1001, false, pid);
    if (handle == IntPtr.Zero) return Marshal.GetLastWin32Error() == 5 ? "denied" : "stale";
    try {
      long creation, exit, kernel, user;
      if (!GetProcessTimes(handle, out creation, out exit, out kernel, out user) || creation != expected || exit != 0) return "stale";
      return TerminateProcess(handle, 1) ? "ok" : "denied";
    } finally { CloseHandle(handle); }
  }
}
"@
        }
        $target = $arg.Split(' ')
        $out = [JovProcess]::End([int]$target[0], [long]$target[1])
      }
      'serial' {
        $names = @{}
        foreach ($e in (Get-CimInstance -ClassName Win32_PnPEntity -Filter "Name LIKE '%(COM%'")) {
          if ($e.Name -match '\((COM\d+)\)') { $names[$Matches[1]] = $e.Name }
        }
        $sb = New-Object Text.StringBuilder
        foreach ($port in [IO.Ports.SerialPort]::GetPortNames()) {
          [void]$sb.Append($port).Append($tab).Append($names[$port]).Append([char]30)
        }
        $out = $sb.ToString()
      }
    }
  } catch { $out = '' }
  $stdout.WriteLine(($out -replace '[\r\n]', ' '))
}
`;

function createHelper() {
  let child;
  let buffer = '';
  let users = 0;
  const queue = [];

  function fail(error) {
    while (queue.length) {
      const request = queue.shift();
      clearTimeout(request.timer);
      request.reject(error);
    }
  }

  function start() {
    child = spawn(powershellPath(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodeScript(script)], {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    const current = child;
    current.stdout.setEncoding('utf8');
    current.stdout.on('data', chunk => {
      if (child !== current) return;
      buffer += chunk;
      if (buffer.length > 8 * 1024 * 1024) {
        buffer = '';
        current.kill();
        return;
      }
      let index;
      while ((index = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        const request = queue.shift();
        if (request) {
          clearTimeout(request.timer);
          request.resolve(line);
        }
      }
    });
    current.on('error', error => {
      if (child !== current) return;
      child = undefined;
      buffer = '';
      fail(error);
    });
    current.on('exit', () => {
      if (child !== current) return;
      child = undefined;
      buffer = '';
      fail(new Error('The system sampler stopped.'));
    });
    current.stdin.on('error', () => {});
  }

  function stop() {
    if (!child) return;
    const current = child;
    child = undefined;
    buffer = '';
    fail(new Error('The system sampler stopped.'));
    current.kill();
  }

  return {
    acquire() {
      users++;
    },
    release() {
      users = Math.max(0, users - 1);
      if (!users) stop();
    },
    stopNow() {
      users = 0;
      stop();
    },
    request(command, timeout = 10000) {
      if (!users) return Promise.reject(new Error('The system sampler is not in use.'));
      if (!child) start();
      return new Promise((resolve, reject) => {
        const entry = { resolve, reject };
        entry.timer = setTimeout(() => {
          const index = queue.indexOf(entry);
          if (index !== -1) queue.splice(index, 1);
          reject(new Error('The system sampler did not respond.'));
          stop();
        }, timeout);
        queue.push(entry);
        child.stdin.write(command + '\n');
      });
    },
    running: () => Boolean(child),
    pid: () => child?.pid,
    stop,
  };
}

module.exports = { createHelper };

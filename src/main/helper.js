'use strict';
const { spawn } = require('node:child_process');
const { powershellPath, encodeScript } = require('./util');

// Sockets and adapters for the Network block, compiled once per helper process on first use. The source is
// too long for the helper's -EncodedCommand line, so `netRequest` sends it over stdin when the helper answers
// `jovnet-missing`. The socket
// tables come from iphlpapi (GetExtendedTcpTable / GetExtendedUdpTable) with numeric states, so the output
// does not depend on the Windows display language the way netstat's does. Records end with \x1e and fields
// are separated by tabs; text fields lose control characters. C# 5 only: Windows PowerShell compiles it.
const netSource = String.raw`
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Net;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Text;

public static class JovNet {
  [DllImport("iphlpapi.dll")] static extern uint GetExtendedTcpTable(IntPtr table, ref int size, bool order, int family, int kind, uint reserved);
  [DllImport("iphlpapi.dll")] static extern uint GetExtendedUdpTable(IntPtr table, ref int size, bool order, int family, int kind, uint reserved);
  const int Limit = 8192;

  static byte[] Table(bool tcp, int family) {
    int size = 0;
    for (int attempt = 0; attempt < 4; attempt++) {
      IntPtr buffer = size > 0 ? Marshal.AllocHGlobal(size) : IntPtr.Zero;
      try {
        uint result = tcp ? GetExtendedTcpTable(buffer, ref size, false, family, 5, 0) : GetExtendedUdpTable(buffer, ref size, false, family, 1, 0);
        if (result == 0 && buffer != IntPtr.Zero) {
          byte[] data = new byte[size];
          Marshal.Copy(buffer, data, 0, size);
          return data;
        }
        if (result != 122) return new byte[0];
      } finally {
        if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
      }
    }
    return new byte[0];
  }

  static int Port(byte[] data, int offset) {
    return (data[offset] << 8) | data[offset + 1];
  }

  static string Address(byte[] data, int offset, int length) {
    byte[] bytes = new byte[length];
    Array.Copy(data, offset, bytes, 0, length);
    return new IPAddress(bytes).ToString();
  }

  static string Clean(string text) {
    if (text == null) return "";
    StringBuilder result = new StringBuilder(text.Length);
    foreach (char c in text) result.Append(c < ' ' || c == (char)127 ? ' ' : c);
    return result.ToString();
  }

  public static string Sockets() {
    List<string[]> rows = new List<string[]>();
    int[] families = { 2, 23 };
    foreach (int family in families) {
      bool six = family == 23;
      byte[] tcp = Table(true, family);
      int size = six ? 56 : 24;
      int count = tcp.Length >= 4 ? (int)BitConverter.ToUInt32(tcp, 0) : 0;
      for (int i = 0; i < count && rows.Count < Limit; i++) {
        int o = 4 + i * size;
        if (o + size > tcp.Length) break;
        if (six) {
          rows.Add(new string[] { "tcp6", Address(tcp, o, 16), Port(tcp, o + 20).ToString(), Address(tcp, o + 24, 16), Port(tcp, o + 44).ToString(),
            BitConverter.ToUInt32(tcp, o + 48).ToString(), BitConverter.ToUInt32(tcp, o + 52).ToString() });
        } else {
          rows.Add(new string[] { "tcp", Address(tcp, o + 4, 4), Port(tcp, o + 8).ToString(), Address(tcp, o + 12, 4), Port(tcp, o + 16).ToString(),
            BitConverter.ToUInt32(tcp, o).ToString(), BitConverter.ToUInt32(tcp, o + 20).ToString() });
        }
      }
      byte[] udp = Table(false, family);
      size = six ? 28 : 12;
      count = udp.Length >= 4 ? (int)BitConverter.ToUInt32(udp, 0) : 0;
      for (int i = 0; i < count && rows.Count < Limit; i++) {
        int o = 4 + i * size;
        if (o + size > udp.Length) break;
        if (six) rows.Add(new string[] { "udp6", Address(udp, o, 16), Port(udp, o + 20).ToString(), "", "", "", BitConverter.ToUInt32(udp, o + 24).ToString() });
        else rows.Add(new string[] { "udp", Address(udp, o, 4), Port(udp, o + 4).ToString(), "", "", "", BitConverter.ToUInt32(udp, o + 8).ToString() });
      }
    }
    Dictionary<int, string> names = new Dictionary<int, string>();
    foreach (Process process in Process.GetProcesses()) {
      try { names[process.Id] = Clean(process.ProcessName); } catch { }
      process.Dispose();
    }
    Dictionary<int, string> starts = new Dictionary<int, string>();
    StringBuilder output = new StringBuilder(rows.Count * 64);
    foreach (string[] row in rows) {
      int pid = int.Parse(row[6]);
      string name;
      if (!names.TryGetValue(pid, out name)) name = "";
      string started;
      if (!starts.TryGetValue(pid, out started)) {
        started = "";
        if (pid > 4 && names.ContainsKey(pid)) {
          try {
            using (Process process = Process.GetProcessById(pid)) started = process.StartTime.ToFileTimeUtc().ToString();
          } catch { }
        }
        starts[pid] = started;
      }
      output.Append(string.Join("\t", row)).Append('\t').Append(name).Append('\t').Append(started).Append((char)30);
    }
    return output.ToString();
  }

  public static string Interfaces() {
    StringBuilder output = new StringBuilder();
    int count = 0;
    foreach (NetworkInterface item in NetworkInterface.GetAllNetworkInterfaces()) {
      if (count++ >= 64) break;
      string rx = "", tx = "", speed = "", mac = "";
      List<string> addresses = new List<string>(), gateways = new List<string>(), dns = new List<string>();
      try { IPInterfaceStatistics stats = item.GetIPStatistics(); rx = stats.BytesReceived.ToString(); tx = stats.BytesSent.ToString(); } catch { }
      try { if (item.Speed > 0) speed = item.Speed.ToString(); } catch { }
      try { mac = item.GetPhysicalAddress().ToString(); } catch { }
      try {
        IPInterfaceProperties properties = item.GetIPProperties();
        foreach (UnicastIPAddressInformation address in properties.UnicastAddresses) {
          if (addresses.Count < 32) addresses.Add(address.Address.ToString() + "/" + address.PrefixLength);
        }
        foreach (GatewayIPAddressInformation gateway in properties.GatewayAddresses) {
          if (gateways.Count < 8) gateways.Add(gateway.Address.ToString());
        }
        foreach (IPAddress server in properties.DnsAddresses) {
          if (dns.Count < 8) dns.Add(server.ToString());
        }
      } catch { }
      output.Append(Clean(item.Id)).Append('\t').Append(Clean(item.Name)).Append('\t').Append(Clean(item.Description)).Append('\t')
        .Append(item.NetworkInterfaceType.ToString()).Append('\t').Append(item.OperationalStatus.ToString()).Append('\t')
        .Append(speed).Append('\t').Append(mac).Append('\t').Append(rx).Append('\t').Append(tx).Append('\t')
        .Append(string.Join(",", addresses)).Append('\t').Append(string.Join(",", gateways)).Append('\t').Append(string.Join(",", dns)).Append((char)30);
    }
    return output.ToString();
  }
}
`;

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
      'netsource' {
        if (-not ('JovNet' -as [type])) { Add-Type -ErrorAction Stop -TypeDefinition ($utf8.GetString([Convert]::FromBase64String($arg))) }
        $out = 'ok'
      }
      { $_ -eq 'sockets' -or $_ -eq 'ifaces' } {
        if (-not ('JovNet' -as [type])) { $out = 'jovnet-missing' }
        elseif ($cmd -eq 'sockets') { $out = [JovNet]::Sockets() } else { $out = [JovNet]::Interfaces() }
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

const netSourceLine = 'netsource ' + Buffer.from(netSource, 'utf8').toString('base64');

// A Network block request ('sockets' or 'ifaces'); the first one in a helper process compiles JovNet.
async function netRequest(helper, command) {
  let reply = await helper.request(command);
  if (reply === 'jovnet-missing') {
    if (await helper.request(netSourceLine, 30000) !== 'ok') throw new Error('Network tables are unavailable.');
    reply = await helper.request(command);
  }
  return reply;
}

module.exports = { createHelper, netRequest, netSource };

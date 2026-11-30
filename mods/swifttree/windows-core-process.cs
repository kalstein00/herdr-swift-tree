using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

internal static class SwiftTreeWindowsCoreProcess
{
    private const uint SnapshotProcesses = 2;
    private static readonly Regex BatchConnect = new Regex(
        "\\s/c\\s+\"\"(?<path>[^\"\\r\\n]+\\.(?:cmd|bat))\"\\s+connect\"\\s*$", RegexOptions.IgnoreCase);

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ProcessEntry
    {
        public uint Size, Usage, Id;
        public UIntPtr DefaultHeap;
        public uint ModuleId, Threads, ParentId;
        public int Priority;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string Executable;
    }

    [DllImport("kernel32.dll")]
    private static extern SafeFileHandle CreateToolhelp32Snapshot(uint flags, uint id);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool Process32FirstW(SafeFileHandle snapshot, ref ProcessEntry entry);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern bool Process32NextW(SafeFileHandle snapshot, ref ProcessEntry entry);

    private static IEnumerable<ProcessEntry> Processes()
    {
        using (var snapshot = CreateToolhelp32Snapshot(SnapshotProcesses, 0))
        {
            if (snapshot.IsInvalid) yield break;
            var entry = new ProcessEntry { Size = (uint)Marshal.SizeOf(typeof(ProcessEntry)) };
            if (!Process32FirstW(snapshot, ref entry)) yield break;
            do { yield return entry; } while (Process32NextW(snapshot, ref entry));
        }
    }

    public static int ParentId()
    {
        using (var current = Process.GetCurrentProcess())
            foreach (var entry in Processes())
                if (entry.Id == current.Id) return (int)entry.ParentId;
        return 0;
    }

    private static string ConfiguredName(string home)
    {
        try
        {
            var settings = SwiftTreeWindowsLocalService.ReadJson<Dictionary<string, object>>(
                File.ReadAllText(Path.Combine(home, "settings.json")));
            object core;
            return settings != null && settings.TryGetValue("core", out core) ? Path.GetFileName(core as string) : null;
        }
        catch (ArgumentException) { return null; }
        catch (InvalidOperationException) { return null; }
        catch (IOException) { return null; }
        catch (UnauthorizedAccessException) { return null; }
    }

    public static string FindExecutable(int ownerId, string home)
    {
        var configured = ConfiguredName(home);
        string executable = null;
        DateTime oldest = DateTime.MaxValue;
        foreach (var entry in Processes())
        {
            if (entry.ParentId != ownerId || entry.Executable == null) continue;
            bool shell = entry.Executable.Equals("cmd.exe", StringComparison.OrdinalIgnoreCase);
            if (!(shell || entry.Executable.Equals("hc.exe", StringComparison.OrdinalIgnoreCase) ||
                  entry.Executable.Equals("herdr-core.exe", StringComparison.OrdinalIgnoreCase) ||
                  entry.Executable.Equals(configured, StringComparison.OrdinalIgnoreCase))) continue;
            try
            {
                using (var process = Process.GetProcessById((int)entry.Id))
                {
                    // Herdr starts its resident connect before the UI and its one-shot commands.
                    var started = process.StartTime;
                    if (started >= oldest) continue;
                    string candidate = shell ? ReadBatchConnectPath(process.Id, ownerId) : process.MainModule.FileName;
                    if (candidate == null) continue;
                    executable = candidate;
                    oldest = started;
                }
            }
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }
            catch (Win32Exception) { }
        }
        return executable;
    }

    private static string ReadBatchConnectPath(int id, int ownerId)
    {
        var query = new ObjectQuery(String.Format(CultureInfo.InvariantCulture,
            "SELECT CommandLine FROM Win32_Process WHERE ProcessId = {0} AND ParentProcessId = {1} AND Name = 'cmd.exe'", id, ownerId));
        var options = new EnumerationOptions { Rewindable = false, Timeout = TimeSpan.FromSeconds(1) };
        try
        {
            using (var search = new ManagementObjectSearcher(new ManagementScope(@"root\cimv2"), query, options))
            using (var results = search.Get())
            foreach (ManagementBaseObject shell in results)
            {
                using (shell)
                {
                    // Herdr's Windows launcher invokes batch files as cmd /c ""script.cmd" connect".
                    var match = BatchConnect.Match(shell["CommandLine"] as string ?? "");
                    if (!match.Success) return null;
                    string path = match.Groups["path"].Value;
                    return Path.IsPathRooted(path) && File.Exists(path) ? path : null;
                }
            }
        }
        catch (ManagementException) { }
        catch (COMException) { }
        catch (UnauthorizedAccessException) { }
        return null;
    }

    public static Process StartConnect(string program)
    {
        var start = new ProcessStartInfo(program, "connect")
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = new UTF8Encoding(false, true),
        };
        string extension = Path.GetExtension(program);
        if (extension.Equals(".cmd", StringComparison.OrdinalIgnoreCase) ||
            extension.Equals(".bat", StringComparison.OrdinalIgnoreCase))
        {
            const string wrapper = "SWIFTTREE_CORE_BATCH_FILE";
            start.FileName = Path.Combine(Environment.SystemDirectory, "cmd.exe");
            start.Arguments = "/d /e:on /v:off /s /c \"\"%" + wrapper + "%\" connect\"";
            start.EnvironmentVariables[wrapper] = program;
        }
        return Process.Start(start);
    }
}

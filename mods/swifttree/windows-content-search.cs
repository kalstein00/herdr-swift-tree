using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

internal static class SwiftTreeWindowsContentSearch
{
    private const int OutputLimit = 4 * 1024 * 1024;
    private const int PageSize = 32 * 1024;

    public static int Run(string directory, string root, string[] arguments)
    {
        try
        {
            string cancelled = Path.Combine(directory, "cancel");
            using (var output = new FileStream(Path.Combine(directory, "results"), FileMode.CreateNew,
                                               FileAccess.Write, FileShare.ReadWrite | FileShare.Delete))
            using (var errors = new MemoryStream())
            using (var search = StartRipgrep(root, arguments))
            {
                if (search == null) throw new IOException("program not found");
                var copying = CopyBounded(search.StandardOutput.BaseStream, output, OutputLimit);
                var diagnostics = CopyBounded(search.StandardError.BaseStream, errors, PageSize);
                var elapsed = Stopwatch.StartNew();
                while (!search.WaitForExit(40))
                {
                    if (File.Exists(cancelled) || elapsed.ElapsedMilliseconds >= 28000 ||
                        copying.IsFaulted || diagnostics.IsFaulted)
                    {
                        try { search.Kill(); }
                        catch (InvalidOperationException) { }
                        break;
                    }
                }
                search.WaitForExit();
                Task.WaitAll(copying, diagnostics);
                Console.Error.Write(Encoding.UTF8.GetString(errors.ToArray()));
                return search.ExitCode;
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("Cannot run rg: " + error.Message);
            return 2;
        }
    }

    internal static Process StartRipgrep(string root, string[] arguments)
    {
        var start = new ProcessStartInfo("rg", String.Join(" ", arguments.Select(Quote)))
        {
            UseShellExecute = false,
            WorkingDirectory = root,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        try { return Process.Start(start); }
        catch (Win32Exception error)
        {
            if (error.NativeErrorCode == 2 || error.NativeErrorCode == 3) return null;
            throw;
        }
    }

    public static int Read(string directory, int offset, bool settled)
    {
        try
        {
            string path = Path.Combine(directory, "results");
            if (!File.Exists(path)) return settled ? 2 : 0;
            using (var file = new FileStream(path, FileMode.Open, FileAccess.Read,
                                             FileShare.ReadWrite | FileShare.Delete))
            {
                file.Seek(offset, SeekOrigin.Begin);
                var bytes = new byte[PageSize];
                int length = 0;
                while (length < bytes.Length)
                {
                    int count = file.Read(bytes, length, bytes.Length - length);
                    if (count == 0) break;
                    length += count;
                }
                if (length > 0) Console.Write("%" + BitConverter.ToString(bytes, 0, length).Replace("-", "%").ToLowerInvariant());
            }
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 2;
        }
    }

    private static async Task CopyBounded(Stream source, Stream destination, int remaining)
    {
        var buffer = new byte[PageSize];
        int count;
        while ((count = await source.ReadAsync(buffer, 0, buffer.Length)) != 0)
        {
            int available = Math.Min(remaining, count);
            if (available == 0) continue;
            await destination.WriteAsync(buffer, 0, available);
            await destination.FlushAsync();
            remaining -= available;
        }
    }

    private static string Quote(string argument)
    {
        // Double backslashes before a quote or the closing delimiter.
        string escaped = Regex.Replace(argument, "(\\\\*)\"", "$1$1\\\"");
        return "\"" + Regex.Replace(escaped, "(\\\\+)$", "$1$1") + "\"";
    }
}

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;

internal sealed class SwiftTreeWindowsCoreBridge : IDisposable
{
    private readonly object gate = new object();
    private readonly Stack<Connection> idle = new Stack<Connection>();
    private readonly HashSet<Connection> connections = new HashSet<Connection>();
    private readonly SemaphoreSlim slots = new SemaphoreSlim(2);
    private readonly Func<string> findExecutable;
    private string executable;
    private bool disposed;

    public SwiftTreeWindowsCoreBridge(Func<string> findExecutable)
    {
        this.findExecutable = findExecutable;
    }

    public CoreResult Execute(string machine, string[] argv, int timeout, bool dedicated = false,
                              CancellationToken cancellation = default(CancellationToken))
    {
        if (!dedicated) slots.Wait(cancellation);
        Connection connection = null;
        bool reusable = false;
        try
        {
            cancellation.ThrowIfCancellationRequested();
            lock (gate)
            {
                if (disposed) return null;
                if (executable == null) executable = findExecutable();
                if (executable == null) return null;
                connection = dedicated || idle.Count == 0 ? new Connection(executable) : idle.Pop();
                connections.Add(connection);
            }
            var response = connection.Execute(machine, argv, timeout);
            reusable = !dedicated;
            return response;
        }
        catch (IOException) { return null; }
        catch (InvalidOperationException) { return null; }
        catch (System.ComponentModel.Win32Exception) { return null; }
        finally
        {
            if (connection != null)
            {
                lock (gate)
                {
                    if (reusable && !disposed) idle.Push(connection);
                    else if (connections.Remove(connection)) connection.Dispose();
                }
            }
            if (!dedicated) slots.Release();
        }
    }

    public void Dispose()
    {
        lock (gate)
        {
            disposed = true;
            foreach (var connection in connections) connection.Dispose();
            connections.Clear();
            idle.Clear();
        }
    }

    private sealed class Connection : IDisposable
    {
        private readonly Process process;
        private readonly StreamWriter input;

        public Connection(string executable)
        {
            process = SwiftTreeWindowsCoreProcess.StartConnect(executable);
            process.ErrorDataReceived += (sender, data) => { };
            process.BeginErrorReadLine();
            input = new StreamWriter(process.StandardInput.BaseStream, new UTF8Encoding(false, true)) { AutoFlush = true };
        }

        public CoreResult Execute(string machine, string[] argv, int timeout)
        {
            input.WriteLine(SwiftTreeWindowsLocalService.Json(new
            {
                jsonrpc = "2.0",
                id = 1,
                method = "machine.exec",
                @params = new { on = machine, argv = argv, timeout = timeout },
            }));
            var line = process.StandardOutput.ReadLine();
            if (line == null) throw new IOException("The Herdr core bridge disconnected.");
            var reply = SwiftTreeWindowsLocalService.ReadJson<CoreReply>(line);
            if (reply == null || reply.id != 1) throw new IOException("Invalid Herdr core response.");
            return reply.result;
        }

        public void Dispose()
        {
            try
            {
                if (!process.HasExited) process.Kill();
            }
            catch (InvalidOperationException) { }
            catch (System.ComponentModel.Win32Exception) { }
            finally
            {
                process.Dispose();
            }
        }
    }

    private sealed class CoreReply
    {
        public int id { get; set; }
        public CoreResult result { get; set; }
    }

    public sealed class CoreResult
    {
        public int? code { get; set; }
        public bool timed_out { get; set; }
        public bool truncated { get; set; }
        public string stdout { get; set; }
        public string stderr { get; set; }
    }
}

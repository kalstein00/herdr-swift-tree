using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

internal sealed class SwiftTreeWindowsFramedCore : IDisposable
{
    private readonly object gate = new object();
    private readonly Func<string> findExecutable;
    private string executable;
    private Connection connection;
    private bool disposed;

    public SwiftTreeWindowsFramedCore(Func<string> findExecutable)
    {
        this.findExecutable = findExecutable;
    }

    public async Task<ExecReply> Exec(
        string machine, string[] argv, int timeout, CancellationToken cancellation, Diagnostic diagnostic = null)
    {
        var reply = await Call("machine.exec", new { on = machine, argv = argv, timeout = timeout }, cancellation, diagnostic);
        if (reply == null) return null;
        var serializer = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        return new ExecReply
        {
            result = reply.result == null ? null : serializer.ConvertToType<SwiftTreeWindowsCoreBridge.CoreResult>(reply.result),
            error = reply.error,
        };
    }

    public async Task<Reply> Call(string method, object parameters, CancellationToken cancellation, Diagnostic diagnostic = null)
    {
        Connection active;
        lock (gate)
        {
            if (disposed || cancellation.IsCancellationRequested) return null;
            if (connection == null || connection.Closed)
            {
                try
                {
                    if (executable == null) executable = findExecutable();
                    if (executable == null)
                    {
                        if (diagnostic != null)
                        {
                            diagnostic.connection = "executable-unavailable";
                            diagnostic.connectionAt = UtcTimestamp();
                        }
                        return null;
                    }
                    connection = new Connection(executable);
                }
                catch
                {
                    if (diagnostic != null)
                    {
                        diagnostic.connection = "process-start-failed";
                        diagnostic.connectionAt = UtcTimestamp();
                    }
                    throw;
                }
            }
            active = connection;
        }
        try { return await active.Call(method, parameters, cancellation); }
        finally { if (diagnostic != null) active.Describe(diagnostic); }
    }

    public void Dispose()
    {
        lock (gate)
        {
            disposed = true;
            if (connection != null) connection.Dispose();
        }
    }

    public sealed class Reply
    {
        public int id { get; set; }
        public object result { get; set; }
        public CoreError error { get; set; }
    }

    public sealed class ExecReply
    {
        public SwiftTreeWindowsCoreBridge.CoreResult result { get; set; }
        public CoreError error { get; set; }
    }

    public sealed class CoreError
    {
        public string message { get; set; }
        public ErrorData data { get; set; }
    }

    public sealed class ErrorData
    {
        public string kind { get; set; }
    }

    public sealed class Diagnostic
    {
        public string connection { get; set; }
        public string connectionAt { get; set; }
        public long? handshakeMs { get; set; }
        public int? connectPid { get; set; }
        public string result { get; set; }
        public int? exitCode { get; set; }
        public string rpcKind { get; set; }

        public void Observe(ExecReply reply)
        {
            if (reply == null || reply.result == null)
            {
                var error = reply == null ? null : reply.error;
                result = error == null ? "no-reply" : "rpc-error";
                rpcKind = error == null || error.data == null ? null : error.data.kind;
                if (rpcKind == "unavailable" && error.message != null)
                {
                    if (error.message.Contains(" is unreachable:")) result = "ssh-unreachable";
                    else if (error.message.StartsWith("still connecting to ", StringComparison.Ordinal)) result = "ssh-connecting";
                    else if (error.message.StartsWith("lost the line to ", StringComparison.Ordinal)) result = "ssh-disconnected";
                }
                return;
            }
            exitCode = reply.result.code;
            result = reply.result.timed_out ? "command-timeout" : reply.result.truncated ? "truncated" :
                reply.result.code == 0 ? "ok" : "exit";
        }
    }

    private static string UtcTimestamp()
    {
        return DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);
    }

    private sealed class Connection : IDisposable
    {
        private readonly object gate = new object();
        private readonly Process process;
        private readonly Stream input;
        private readonly Stream output;
        private readonly int pid;
        private readonly Stopwatch handshake = Stopwatch.StartNew();
        private readonly TaskCompletionSource<bool> ready = NewCompletion<bool>();
        private readonly Dictionary<int, TaskCompletionSource<Reply>> pending =
            new Dictionary<int, TaskCompletionSource<Reply>>();
        private int nextId;
        private volatile bool closed;
        private string handshakeState = "hello-no-reply";
        private string handshakeAt;
        private long handshakeMs;

        public Connection(string executable)
        {
            process = SwiftTreeWindowsCoreProcess.StartConnect(executable);
            pid = process.Id;
            process.ErrorDataReceived += (sender, data) => { };
            process.BeginErrorReadLine();
            input = process.StandardInput.BaseStream;
            output = process.StandardOutput.BaseStream;
            Task.Run((Action)ReadReplies);
        }

        public bool Closed { get { return closed; } }

        public void Describe(Diagnostic diagnostic)
        {
            lock (gate)
            {
                diagnostic.connectPid = pid;
                diagnostic.connection = handshakeState;
                diagnostic.connectionAt = handshakeAt;
                diagnostic.handshakeMs = handshakeMs;
            }
        }

        private void HelloTimeout()
        {
            lock (gate)
            {
                if (ready.Task.IsCompleted) return;
                handshakeState = "hello-timeout";
                Dispose();
            }
        }

        public async Task<Reply> Call(string method, object parameters, CancellationToken cancellation)
        {
            if (!await ready.Task) return null;
            var completion = NewCompletion<Reply>();
            int id;
            lock (gate)
            {
                if (closed || cancellation.IsCancellationRequested) return null;
                id = ++nextId;
                pending.Add(id, completion);
                WriteFrame(new { jsonrpc = "2.0", id = id, method = method, @params = parameters });
            }
            using (cancellation.Register(() => Cancel(id)))
                return await completion.Task;
        }

        private void Cancel(int id)
        {
            lock (gate)
            {
                TaskCompletionSource<Reply> completion;
                if (!pending.TryGetValue(id, out completion)) return;
                pending.Remove(id);
                WriteFrame(new { jsonrpc = "2.0", method = "$/cancelRequest", @params = new { id = id } });
                completion.TrySetResult(null);
            }
        }

        // The plain protocol executes calls serially. Framed control messages permit
        // overlapping calls and cancellation without recycling the Windows process.
        private void ReadReplies()
        {
            try
            {
                using (var deadline = new Timer(_ => HelloTimeout(), null, 8000, Timeout.Infinite))
                {
                    byte[] hello = Encoding.UTF8.GetBytes(
                        "{\"jsonrpc\":\"2.0\",\"id\":0,\"method\":\"hello\",\"params\":{\"framed\":true}}\n");
                    input.Write(hello, 0, hello.Length);
                    input.Flush();
                    var line = new List<byte>();
                    for (int value; (value = output.ReadByte()) != '\n';)
                    {
                        if (value < 0 || line.Count >= 65536) return;
                        line.Add((byte)value);
                    }
                    var reply = SwiftTreeWindowsLocalService.ReadJson<Reply>(Encoding.UTF8.GetString(line.ToArray()));
                    var result = reply == null ? null : reply.result as IDictionary<string, object>;
                    object framed;
                    lock (gate)
                    {
                        if (closed) return;
                        if (reply == null || reply.id != 0 || reply.error != null || result == null ||
                            !result.TryGetValue("framed", out framed) || !Equals(framed, true))
                        {
                            handshakeState = "hello-rejected";
                            return;
                        }
                        handshakeState = "ready";
                        handshakeAt = UtcTimestamp();
                        handshakeMs = handshake.ElapsedMilliseconds;
                        ready.TrySetResult(true);
                    }
                }

                var header = new byte[9];
                while (ReadExactly(header))
                {
                    int length = BitConverter.ToInt32(header, 5);
                    if (length < 0 || length > 16 * 1024 * 1024) return;
                    var bytes = new byte[length];
                    if (!ReadExactly(bytes)) return;
                    if (header[4] != 0 || BitConverter.ToInt32(header, 0) != 0) continue;
                    var reply = SwiftTreeWindowsLocalService.ReadJson<Reply>(Encoding.UTF8.GetString(bytes));
                    lock (gate)
                    {
                        TaskCompletionSource<Reply> completion;
                        if (reply == null || !pending.TryGetValue(reply.id, out completion)) continue;
                        pending.Remove(reply.id);
                        completion.TrySetResult(reply);
                    }
                }
            }
            catch (IOException) { }
            catch (InvalidOperationException) { }
            catch (ArgumentException) { }
            finally { Dispose(); }
        }

        private bool ReadExactly(byte[] bytes)
        {
            int offset = 0;
            while (offset < bytes.Length)
            {
                int count = output.Read(bytes, offset, bytes.Length - offset);
                if (count == 0) return false;
                offset += count;
            }
            return true;
        }

        private void WriteFrame(object message)
        {
            byte[] data = Encoding.UTF8.GetBytes(SwiftTreeWindowsLocalService.Json(message));
            var header = new byte[9];
            Buffer.BlockCopy(BitConverter.GetBytes(data.Length), 0, header, 5, 4);
            try
            {
                input.Write(header, 0, header.Length);
                input.Write(data, 0, data.Length);
                input.Flush();
            }
            catch (IOException) { Dispose(); }
            catch (ObjectDisposedException) { Dispose(); }
        }

        public void Dispose()
        {
            lock (gate)
            {
                if (closed) return;
                closed = true;
                if (!ready.Task.IsCompleted)
                {
                    handshakeAt = UtcTimestamp();
                    handshakeMs = handshake.ElapsedMilliseconds;
                }
                ready.TrySetResult(false);
                foreach (var completion in pending.Values) completion.TrySetResult(null);
                pending.Clear();
                try { if (!process.HasExited) process.Kill(); }
                catch (InvalidOperationException) { }
                catch (System.ComponentModel.Win32Exception) { }
                finally
                {
                    process.Dispose();
                    input.Dispose();
                    output.Dispose();
                }
            }
        }

        private static TaskCompletionSource<T> NewCompletion<T>()
        {
            return new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        }
    }
}

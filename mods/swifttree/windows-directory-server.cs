using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.IO;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

internal static class SwiftTreeWindowsDirectoryServer
{
    public static int Run(string owner, string endpoint)
    {
        int ownerId;
        if (!Int32.TryParse(owner, out ownerId) || ownerId <= 0) return 2;
        string home = Directory.GetParent(Path.GetDirectoryName(endpoint)).FullName;
        using (var core = new SwiftTreeWindowsFramedCore(() => SwiftTreeWindowsCoreProcess.FindExecutable(ownerId, home)))
            return SwiftTreeWindowsLocalService.Run(endpoint, null,
                (client, stream) => Serve(client, stream, core), shared: true);
    }

    private static void Serve(TcpClient client, NetworkStream stream, SwiftTreeWindowsFramedCore core)
    {
        var writeGate = new object();
        Action<byte[]> send = bytes =>
        {
            try
            {
                lock (writeGate) stream.Write(bytes, 0, bytes.Length);
            }
            catch (IOException) { client.Close(); }
            catch (ObjectDisposedException) { }
        };
        using (var reader = new StreamReader(stream, new UTF8Encoding(false, true)))
        using (var heartbeat = new Timer(_ => send(new[] { (byte)'\n' }), null, 10000, 10000))
        {
            var running = new ConcurrentDictionary<int, CancellationTokenSource>();
            var gitScopes = new ConcurrentDictionary<string, GitScope>();
            try
            {
                string line;
                while ((line = reader.ReadLine()) != null)
                {
                    var request = SwiftTreeWindowsDirectory.Deserialize<Request>(line);
                    if (request == null || request.id <= 0) return;
                    if (request.diagnose) request.Diagnostic = new SwiftTreeWindowsFramedCore.Diagnostic();
                    CancellationTokenSource cancellation;
                    if (request.kind == "cancel")
                    {
                        if (running.TryGetValue(request.id, out cancellation)) cancellation.Cancel();
                        continue;
                    }
                    if (request.kind == "git-prepare")
                    {
                        if (String.IsNullOrEmpty(request.scope) || request.cleanup == null ||
                            gitScopes.ContainsKey(request.scope)) return;
                        var scope = new GitScope(request, core);
                        gitScopes.TryAdd(request.scope, scope);
                        Reply(request, async () =>
                        {
                            var reply = await scope.Prepared;
                            if (request.Diagnostic != null) request.Diagnostic.Observe(reply);
                            return FormatExec(reply, FilenameOutput.HeaderAndRecords);
                        }, send);
                        continue;
                    }
                    if (request.kind == "git-release")
                    {
                        GitScope scope;
                        if (String.IsNullOrEmpty(request.scope)) return;
                        gitScopes.TryGetValue(request.scope, out scope);
                        Reply(request, async () =>
                        {
                            if (scope == null)
                            {
                                if (request.Diagnostic != null) request.Diagnostic.result = "skipped";
                                return true;
                            }
                            var reply = await scope.Released.Value;
                            GitScope removed;
                            gitScopes.TryRemove(request.scope, out removed);
                            if (scope.CleanupSkipped)
                            {
                                if (request.Diagnostic != null) request.Diagnostic.result = "skipped";
                                return true;
                            }
                            if (request.Diagnostic != null) request.Diagnostic.Observe(reply);
                            return FormatExec(reply, FilenameOutput.None);
                        }, send);
                        continue;
                    }
                    cancellation = new CancellationTokenSource();
                    if (!running.TryAdd(request.id, cancellation)) return;
                    var token = cancellation.Token;
                    Reply(request, async () =>
                    {
                        try { return await Execute(request, core, token); }
                        finally
                        {
                            CancellationTokenSource removed;
                            running.TryRemove(request.id, out removed);
                        }
                    }, send);
                }
            }
            finally
            {
                foreach (var cancellation in running.Values) cancellation.Cancel();
                var releases = new List<Task>();
                foreach (var scope in gitScopes.Values) releases.Add(scope.Released.Value);
                Task.WhenAll(releases).GetAwaiter().GetResult();
            }
        }
    }

    private static void Reply(Request request, Func<Task<object>> operation, Action<byte[]> send)
    {
        Task.Run(async () =>
        {
            object result = null;
            try { result = await operation(); }
            catch (Exception)
            {
                if (request.Diagnostic != null) request.Diagnostic.result = "worker-error";
            }
            send(request.kind == null
                ? SwiftTreeWindowsLocalService.WireMessage(new { id = request.id, listing = result, diagnostic = request.Diagnostic })
                : SwiftTreeWindowsLocalService.WireMessage(new { id = request.id, result = result, diagnostic = request.Diagnostic }));
        });
    }

    private static async Task<object> Execute(Request request, SwiftTreeWindowsFramedCore core, CancellationToken token)
    {
        if (request.kind == "exec" || request.kind == "search-page")
        {
            var reply = await core.Exec(request.machine, request.argv, request.timeout, token, request.Diagnostic);
            if (request.Diagnostic != null) request.Diagnostic.Observe(reply);
            return FormatExec(reply, request.kind == "search-page" ? FilenameOutput.Records : FilenameOutput.None);
        }
        if (request.kind == "machines")
        {
            var reply = await core.Call("machine.list", new { }, token, request.Diagnostic);
            if (request.Diagnostic != null) request.Diagnostic.result = reply == null ? "no-reply" :
                reply.result == null ? "rpc-error" : "ok";
            return reply == null ? null : reply.result;
        }
        if (String.IsNullOrEmpty(request.folder) || token.IsCancellationRequested) return null;
        return request.machine == null ? ReadLocal(request) : await ReadRemote(request, core, token);
    }

    private enum FilenameOutput { None, HeaderAndRecords, Records }

    private static object FormatExec(SwiftTreeWindowsFramedCore.ExecReply reply, FilenameOutput output)
    {
        if (reply == null) return null;
        if (reply.error != null) return new { error = reply.error.message };
        var result = reply.result;
        if (result == null) return null;
        if (result.timed_out) return new { error = "Remote command timed out." };
        bool filenamePage = result.code == 0 && output != FilenameOutput.None;
        if (filenamePage && result.truncated) return new { error = "Remote filename output was truncated." };
        return new
        {
            code = result.code ?? -1,
            stdout = filenamePage ? DecodeFilenamePage(result.stdout, output == FilenameOutput.HeaderAndRecords) :
                DecodeOutput(result.stdout),
            stderr = DecodeOutput(result.stderr),
        };
    }

    private static string DecodeOutput(string encoded)
    {
        return encoded == null ? "" : Encoding.UTF8.GetString(Convert.FromBase64String(encoded));
    }

    private static string DecodeFilenamePage(string encoded, bool hasHeader)
    {
        var bytes = Convert.FromBase64String(encoded ?? "");
        var utf8 = new UTF8Encoding(false, true);
        var output = new StringBuilder();
        int start = 0;
        if (hasHeader)
        {
            int headerEnd = Array.IndexOf(bytes, (byte)'\n');
            if (headerEnd < 0) throw new FormatException("Missing filename page header.");
            start = headerEnd + 1;
            output.Append(utf8.GetString(bytes, 0, start));
        }
        while (start < bytes.Length)
        {
            int end = Array.IndexOf(bytes, (byte)0, start);
            if (end < 0) throw new FormatException("Incomplete filename record.");
            try
            {
                output.Append(utf8.GetString(bytes, start, end - start)).Append('\0');
            }
            catch (DecoderFallbackException)
            {
                // A substituted character could refer to a different file on Linux.
            }
            start = end + 1;
        }
        return output.ToString();
    }

    private static async Task<object> ReadRemote(Request request, SwiftTreeWindowsFramedCore core, CancellationToken token)
    {
        var reply = await core.Exec(request.machine,
            new[] { "sh", "-c", request.script, "swifttree", request.folder, request.ancestors ?? "" }, 30, token, request.Diagnostic);
        if (request.Diagnostic != null) request.Diagnostic.Observe(reply);
        var result = reply == null ? null : reply.result;
        if (result == null || result.timed_out || result.truncated) return null;
        if (result.code == 43) return new { status = "denied" };
        if (result.code == 44) return new { status = "missing" };
        if (result.code == 45) return new { status = "cycle" };
        if (result.code != 0) return null;
        try
        {
            if (result.stdout != null) return SwiftTreeWindowsDirectory.DecodeLinuxListing(result.stdout);
        }
        catch (FormatException) { }
        catch (DecoderFallbackException) { }
        if (request.Diagnostic != null) request.Diagnostic.result = "invalid-listing";
        return null;
    }

    private sealed class GitScope
    {
        public readonly Task<SwiftTreeWindowsFramedCore.ExecReply> Prepared;
        public readonly Lazy<Task<SwiftTreeWindowsFramedCore.ExecReply>> Released;
        public bool CleanupSkipped { get; private set; }

        public GitScope(Request request, SwiftTreeWindowsFramedCore core)
        {
            // The overlay may leave after Git has started writing its chunks.
            // Let preparation settle before deleting the scope, even without a peer.
            Prepared = core.Exec(request.machine, request.argv, request.timeout, CancellationToken.None, request.Diagnostic);
            Released = new Lazy<Task<SwiftTreeWindowsFramedCore.ExecReply>>(async () =>
            {
                try
                {
                    var reply = await Prepared;
                    if (reply != null && reply.result != null && reply.result.code == 44)
                    {
                        CleanupSkipped = true;
                        return null;
                    }
                }
                catch (Exception) { }
                try { return await core.Exec(request.machine, request.cleanup, 30, CancellationToken.None); }
                catch (Exception) { return null; }
            });
        }
    }

    private static object ReadLocal(Request request)
    {
        try
        {
            return SwiftTreeWindowsDirectory.ReadLocalListing(request.folder, request.reason, request.ancestors);
        }
        catch (UnauthorizedAccessException) { return new { status = "denied" }; }
        catch (DirectoryNotFoundException) { return new { status = "missing" }; }
        catch (FileNotFoundException) { return new { status = "missing" }; }
    }

    private sealed class Request
    {
        public int id { get; set; }
        public bool diagnose { get; set; }
        internal SwiftTreeWindowsFramedCore.Diagnostic Diagnostic;
        public string kind { get; set; }
        public string[] argv { get; set; }
        public string scope { get; set; }
        public string[] cleanup { get; set; }
        public int timeout { get; set; }
        public string folder { get; set; }
        public string reason { get; set; }
        public string machine { get; set; }
        public string script { get; set; }
        public string ancestors { get; set; }
    }
}

using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web;
using Microsoft.Win32.SafeHandles;

internal sealed class SwiftTreeHtmlPreview
{
    public const string Filter = "https://*.swifttree-document.invalid/*";
    private readonly Uri entry;
    private readonly string directory;
    private readonly string machine;
    private readonly SwiftTreeWindowsCoreBridge core;
    private readonly CancellationTokenSource lifetime = new CancellationTokenSource();
    private byte[] source;

    public SwiftTreeHtmlPreview(SwiftTreeWindowsCoreBridge core, string machine, string path, string root)
    {
        this.core = core;
        this.machine = machine;
        bool local = machine == null;
        if (local) path = Path.GetFullPath(path).Replace('\\', '/');
        if (!String.IsNullOrEmpty(root))
            root = (local ? Path.GetFullPath(root).Replace('\\', '/') : root).TrimEnd('/') + "/";
        var comparison = local ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
        directory = !String.IsNullOrEmpty(root) && path.StartsWith(root, comparison)
            ? root : path.Substring(0, path.LastIndexOf('/') + 1);
        string origin = "https://" + Guid.NewGuid().ToString("N") + ".swifttree-document.invalid/";
        string[] relative = path.Substring(directory.Length).Split('/');
        entry = new Uri(origin + String.Join("/", Array.ConvertAll(relative, Uri.EscapeDataString)));
    }

    public string Address { get { return entry.AbsoluteUri; } }

    public bool Owns(string address)
    {
        Uri uri;
        return Uri.TryCreate(address, UriKind.Absolute, out uri)
            && uri.Scheme == entry.Scheme && uri.Authority == entry.Authority;
    }

    public void SetSource(string text)
    {
        source = Encoding.UTF8.GetBytes(text);
    }

    public void Retire() { lifetime.Cancel(); }

    public string ResponseHeaders(string mediaType, string viewer)
    {
        return "Content-Type: " + mediaType + "\r\n"
            + "Cache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nX-DNS-Prefetch-Control: off\r\n"
            + "Content-Security-Policy: default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' blob:; "
            + "style-src 'self' 'unsafe-inline' data:; object-src 'none'; frame-src 'none'; worker-src 'none'; "
            + "form-action 'none'; base-uri 'self'; frame-ancestors " + new Uri(viewer).GetLeftPart(UriPartial.Authority);
    }

    public Resource Open(string address)
    {
        if (lifetime.IsCancellationRequested) return null;
        var uri = new Uri(address);
        if (uri.AbsolutePath == entry.AbsolutePath)
            return source == null ? null : new Resource(new MemoryStream(source, false), "text/html; charset=utf-8");

        string[] segments = uri.AbsolutePath.Substring(1).Split('/');
        for (int i = 0; i < segments.Length; i++)
        {
            string part = Uri.UnescapeDataString(segments[i]);
            if (part.Length == 0 || part == "." || part == ".." || part.IndexOfAny(new[] { '/', '\\', '\0' }) >= 0)
                return null;
            if (machine == null && (part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0
                || part.EndsWith(".") || part.EndsWith(" "))) return null;
            segments[i] = part;
        }

        try
        {
            string name = segments[segments.Length - 1];
            string mediaType = MediaType(name);
            Stream content = machine == null
                ? OpenLocal(Path.Combine(directory, String.Join("\\", segments)))
                : SwiftTreeLinuxPreviewFile.OpenBrowserResource(core, machine, directory,
                    directory + String.Join("/", segments), lifetime.Token);
            return content == null ? null : new Resource(content, mediaType);
        }
        catch (IOException) { return null; }
        catch (UnauthorizedAccessException) { return null; }
        catch (ArgumentException) { return null; }
        catch (FormatException) { return null; }
        catch (InvalidDataException) { return null; }
        catch (OperationCanceledException) { return null; }
    }

    private static string MediaType(string name)
    {
        int suffix = name.LastIndexOf('.');
        string extension = suffix < 0 ? "" : name.Substring(suffix).ToLowerInvariant();
        switch (extension)
        {
            case ".js":
            case ".mjs": return "text/javascript";
            case ".svg": return "image/svg+xml";
            case ".webp": return "image/webp";
            case ".avif": return "image/avif";
            case ".woff": return "font/woff";
            case ".woff2": return "font/woff2";
            default: return extension.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0
                ? "application/octet-stream" : MimeMapping.GetMimeMapping("resource" + extension);
        }
    }

    private FileStream OpenLocal(string path)
    {
        string fullPath = Path.GetFullPath(path);
        if ((File.GetAttributes(fullPath) & (FileAttributes.Directory | FileAttributes.Device)) != 0) return null;
        // Resolve the directory and resource through handles so junctions inside
        // the selected tree work without serving files outside its physical root.
        string root;
        string rootDirectory = Path.GetDirectoryName(Path.GetFullPath(Path.Combine(directory, "_")));
        using (var handle = CreateFile(rootDirectory, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero))
            root = FinalPath(handle);
        if (root == null) return null;
        var content = new FileStream(fullPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        try
        {
            string resolved = FinalPath(content.SafeFileHandle);
            if (resolved != null && resolved.StartsWith(root.TrimEnd('\\') + "\\", StringComparison.Ordinal))
            {
                var result = content;
                content = null;
                return result;
            }
            return null;
        }
        finally { if (content != null) content.Dispose(); }
    }

    private static string FinalPath(SafeFileHandle file)
    {
        if (file.IsInvalid) return null;
        var path = new StringBuilder(32768);
        uint length = GetFinalPathNameByHandle(file, path, (uint)path.Capacity, 0);
        return length > 0 && length < path.Capacity ? path.ToString() : null;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFile(string path, uint access, uint sharing, IntPtr security,
        uint disposition, uint flags, IntPtr template);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFinalPathNameByHandle(SafeFileHandle file, StringBuilder path, uint size, uint flags);

    public sealed class Resource
    {
        public Resource(Stream content, string mediaType) { Content = content; MediaType = mediaType; }
        public Stream Content { get; private set; }
        public string MediaType { get; private set; }
    }
}

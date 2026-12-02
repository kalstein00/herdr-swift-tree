using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text;

internal interface ISwiftTreePreviewFile : IDisposable
{
    string Version { get; }
    bool AtEnd { get; }
    string ReadRange(int limit);
    void VerifyCompletion(string path);
}

internal sealed class SwiftTreePreviewText
{
    public const int PrefixBytes = 64 * 1024;
    public const int PageBytes = 4 * 1024;
    public const int RangeBytes = 256 * 1024;
    public const int ContextColumns = 8192;

    private readonly Decoder decoder = new UTF8Encoding(false, true).GetDecoder();
    private readonly char[] characters;
    private bool atStart = true;

    public SwiftTreePreviewText(int rangeBytes = RangeBytes) { characters = new char[rangeBytes + 2]; }

    public string Decode(byte[] bytes, int offset, int count, bool last, bool stripBom = true)
    {
        int decoded = decoder.GetChars(bytes, offset, count, characters, 0, last);
        if (Array.IndexOf(characters, '\0', 0, decoded) >= 0)
            throw new InvalidDataException("File contains a NUL character.");
        int start = stripBom && atStart && decoded > 0 && characters[0] == '\uFEFF' ? 1 : 0;
        atStart = false;
        return new string(characters, start, decoded - start);
    }

    public static object Page(string decoded, int offset, bool atEnd, string version)
    {
        bool bom = offset == 0 && decoded.StartsWith("\uFEFF", StringComparison.Ordinal);
        string text = bom ? decoded.Substring(1) : decoded;
        string prefixHash = offset == 0 ? Fingerprint(text) : null;
        // Read the boundary again on the next page so the editor gets CRLF together.
        if (!atEnd && text.EndsWith("\r", StringComparison.Ordinal))
            text = text.Substring(0, text.Length - 1);
        int next = offset + Encoding.UTF8.GetByteCount(text) + (bom ? 3 : 0);
        return new { text = text, partial = !atEnd, version = version, prefixHash = prefixHash,
                     nextOffset = !atEnd && next > offset && next < PrefixBytes ? (int?)next : null };
    }

    public static string Fingerprint(string prefix)
    {
        using (var sha = SHA256.Create())
            return Convert.ToBase64String(sha.ComputeHash(Encoding.UTF8.GetBytes(prefix)));
    }

    public static List<string> ReadLines(ISwiftTreePreviewFile file, int first, int last, int matchLine, int matchOffset)
    {
        var lines = new List<string>();
        var row = new StringBuilder();
        int line = 1;
        long column = 0;
        while (!file.AtEnd && line <= last)
        {
            string chunk = file.ReadRange(RangeBytes);
            int start = 0;
            while (start < chunk.Length && line <= last)
            {
                int end = chunk.IndexOf('\n', start);
                int count = (end < 0 ? chunk.Length : end) - start;
                if (line >= first)
                {
                    long offset = line == matchLine ? matchOffset : 0;
                    long from = Math.Max(offset, column);
                    long to = Math.Min(offset + ContextColumns, column + count);
                    if (to > from) row.Append(chunk, start + (int)(from - column), (int)(to - from));
                }
                column += count;
                if (end < 0) break;
                if (line >= first)
                {
                    lines.Add(ContextRow(row));
                    row.Clear();
                }
                line++;
                column = 0;
                start = end + 1;
            }
        }
        if (row.Length > 0 && line >= first && line <= last) lines.Add(ContextRow(row));
        return lines;
    }

    private static string ContextRow(StringBuilder row)
    {
        if (row.Length > 0 && Char.IsHighSurrogate(row[row.Length - 1])) row.Length--;
        return row.ToString();
    }
}

using System.Security.Cryptography;

namespace Fcms.Api.Common;

/// <summary>
/// A temporary password to hand over in person or read out on the phone:
/// three groups of four ("hq7k-3mzp-x2rt"), from letters and digits that
/// cannot be mistaken for each other (no 0/o, 1/l/i). About 62 bits; the
/// person must change it at their first sign-in, and sign-in is rate limited
/// and locks after repeated failures.
/// </summary>
public static class TemporaryPassword
{
    private const string Alphabet = "abcdefghjkmnpqrstuvwxyz23456789";

    public static string Make()
    {
        Span<char> c = stackalloc char[14];
        for (int i = 0, k = 0; i < 14; i++)
        {
            if (i == 4 || i == 9) { c[i] = '-'; continue; }
            c[i] = Alphabet[RandomNumberGenerator.GetInt32(Alphabet.Length)];
            k++;
        }
        return new string(c);
    }

    public static string Hash(string password) => BCrypt.Net.BCrypt.HashPassword(password, 12);
}

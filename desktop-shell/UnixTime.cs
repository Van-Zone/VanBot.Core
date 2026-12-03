using System;

// 目标 CLR 是 4.0（build.ps1 用系统的 v4.0.30319\csc.exe 编译），
// 而 DateTimeOffset.ToUnixTimeMilliseconds / FromUnixTimeSeconds 是 .NET Framework 4.6 才加入的 API。
// 编译机通常装了 4.8，所以能编过；但服务器只带 4.5.1 时会在运行期报
// "找不到方法: Int64 System.DateTimeOffset.ToUnixTimeMilliseconds()"。
// 这里用 4.0 就有的减法换算，避免依赖 4.6 的 API。
internal static class UnixTime
{
    private static readonly DateTimeOffset Epoch = new DateTimeOffset(1970, 1, 1, 0, 0, 0, TimeSpan.Zero);

    public static long NowMs()
    {
        return ToMs(DateTimeOffset.Now);
    }

    public static long ToMs(DateTimeOffset t)
    {
        return (long)(t - Epoch).TotalMilliseconds;
    }

    public static DateTimeOffset FromSeconds(long seconds)
    {
        return Epoch.AddSeconds(seconds);
    }
}

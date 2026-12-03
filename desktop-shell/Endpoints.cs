// 外部服务地址集中在这里，源码里不再散落硬编码域名。
// 留空即关闭对应功能：资源清单为空时不联网取图，市场地址为空时市场页提示未配置。
namespace VanBotDesktop
{
    public static class Endpoints
    {
        // 桌面端图片/视频清单。留空则只用程序内置占位图，不发起网络请求。
        public const string ManifestUrl = "";

        // 自动更新下载地址。留空则检查更新时提示“未配置更新源”。
        public const string DesktopUrl = "";

        // 框架市场的适配器/插件清单。留空时市场页与安装按钮都提示未配置。
        public const string AdapterApi = "";
        public const string PluginApi = "";
    }
}

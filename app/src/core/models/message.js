export class MessageSegment {
    type;
    data;
    capabilities;
    fallback;
    constructor(type, data) {
        this.type = type;
        this.data = data;
    }
    static text(text) {
        return new MessageSegment("text", { text });
    }
    static at(qq) {
        return new MessageSegment("at", { qq: String(qq) });
    }
    static image(file) {
        return new MessageSegment("image", { file });
    }
    static face(id) {
        return new MessageSegment("face", { id: String(id) });
    }
    static reply(id) {
        return new MessageSegment("reply", { id: String(id) });
    }
    static video(file) {
        return new MessageSegment("video", { file });
    }
    static record(file) {
        return new MessageSegment("record", { file });
    }
    static file(data) {
        return new MessageSegment("file", data);
    }
    static forward(id) {
        return new MessageSegment("forward", { id: String(id) });
    }
    static json(data) {
        return new MessageSegment("json", { data });
    }
    static ark(data) {
        return new MessageSegment("ark", data);
    }
    static embed(data) {
        return new MessageSegment("embed", data);
    }
    static music(data) {
        return new MessageSegment("music", data);
    }
    static markdown(data) {
        return new MessageSegment("markdown", data);
    }
    static button(data) {
        return new MessageSegment("button", data);
    }
    // 声明本段依赖的会话能力（供发送降级用）。
    // 例：MessageSegment.image(url).needs("image")
    needs(...caps) {
        this.capabilities = caps;
        return this;
    }
    // 设置能力不支持时的降级段。
    // 例：MessageSegment.image(url).needs("image").fallbackTo(MessageSegment.text("[图片]"))
    fallbackTo(...segs) {
        this.fallback = segs;
        return this;
    }
}

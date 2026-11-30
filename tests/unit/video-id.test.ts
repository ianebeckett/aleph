import { describe, expect, it } from "vitest";
import { getVideoId } from "../../src/video-id";

describe("getVideoId", () => {
    it.each([
        ["extracts the video ID from an absolute watch URL", "https://www.youtube.com/watch?v=8mAITcNt710", "8mAITcNt710"],
        ["extracts the video ID from a relative watch URL with tracking parameters", "/watch?v=8mAITcNt710&pp=card", "8mAITcNt710"],
        ["extracts the video ID regardless of query parameter order", "/watch?pp=preview&v=8mAITcNt710", "8mAITcNt710"],
        ["rejects a channel link", "/@channel", null],
        ["rejects an unsupported Shorts link", "/shorts/8mAITcNt710", null],
        ["rejects a watch URL without a video ID", "/watch?pp=preview", null],
        ["rejects a malformed URL without throwing", "http://[invalid", null],
    ])("%s", (_name, href, expected) => {
        const link = document.createElement("a");
        link.setAttribute("href", href);

        expect(getVideoId(link)).toBe(expected);
    });

    it("ignores an anchor without an href", () => {
        expect(getVideoId(document.createElement("a"))).toBeNull();
    });
});

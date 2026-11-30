import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

describe("content script in Chromium", () => {
    let server: Server;
    let browser: Browser;
    let context: BrowserContext;
    let page: Page;
    let origin: string;
    let logs: unknown[][];
    let pageErrors: string[];
    let externalRequests: string[];

    beforeAll(async () => {
        const [html, bundle] = await Promise.all([
            readFile(new URL("./fixtures/cards.html", import.meta.url)),
            readFile(new URL("../../dist/content.js", import.meta.url)),
        ]);
        server = createServer((request, response) => {
            const pathname = new URL(request.url!, "http://localhost").pathname;
            if (pathname === "/") {
                response.writeHead(200, { "Content-Type": "text/html" });
                response.end(html);
            } else if (pathname === "/content.js") {
                response.writeHead(200, { "Content-Type": "text/javascript" });
                response.end(bundle);
            } else if (pathname === "/thumbnail.svg") {
                response.writeHead(200, { "Content-Type": "image/svg+xml" });
                response.end('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="blue"/></svg>');
            } else if (pathname === "/watch" || pathname === "/@channel") {
                response.writeHead(200, { "Content-Type": "text/html" });
                response.end("<!doctype html><title>Local destination</title><h1>Navigation completed</h1>");
            } else {
                response.writeHead(404);
                response.end();
            }
        });
        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", resolve);
        });
        const address = server.address();
        if (!address || typeof address === "string") throw new Error("Missing fixture server address");
        origin = `http://127.0.0.1:${address.port}`;
        browser = await chromium.launch({ headless: true });
    });

    afterAll(async () => {
        try {
            await browser?.close();
        } finally {
            if (server?.listening) {
                await new Promise<void>((resolve, reject) => {
                    server.close(error => error ? reject(error) : resolve());
                });
            }
        }
    });

    beforeEach(async () => {
        logs = [];
        pageErrors = [];
        externalRequests = [];
        context = await browser.newContext();
        await context.route("**/*", route => {
            const url = route.request().url();
            if (new URL(url).origin === origin) return route.continue();
            externalRequests.push(url);
            return route.abort();
        });
        // Serialize synchronously so captured values survive real navigation.
        await context.addInitScript(() => {
            const originalLog = console.log;
            console.log = (...args) => originalLog(JSON.stringify(args));
        });
        page = await context.newPage();
        page.setDefaultTimeout(5_000);
        page.on("console", message => {
            if (message.type() === "log") logs.push(JSON.parse(message.text()));
        });
        page.on("pageerror", error => pageErrors.push(error.message));
        await page.goto(origin);
    });

    afterEach(async () => {
        try {
            expect(pageErrors).toEqual([]);
            expect(externalRequests).toEqual([]);
        } finally {
            await context?.close();
        }
    });

    function expectCapture(kind: "card" | "preview") {
        const path = kind === "preview" ? "/watch?pp=preview&v=8mAITcNt710" : "/watch?v=8mAITcNt710&pp=card";
        expect(logs).toEqual([
            [`${kind} click`],
            [{
                videoUrl: `${origin}${path}`,
                thumbnailUrl: `${origin}/thumbnail.svg?video=8mAITcNt710`,
                title: "Expected title",
            }],
        ]);
    }

    async function clickAndNavigate(selector: string, path: string) {
        await Promise.all([
            page.waitForURL(`${origin}${path}`),
            page.locator(selector).click(),
        ]);
    }

    it.each([
        ["static thumbnail", "#target .ytLockupViewModelContentImage img"],
        ["title text", "#target h3 span"],
        ["feedback area outside the anchors", "#target yt-touch-feedback-shape"],
    ])("captures a click on the %s before navigation", async (_name, selector) => {
        await clickAndNavigate(selector, "/watch?v=8mAITcNt710&pp=card");
        expectCapture("card");
    });

    it("matches an external preview to its card despite differing URL parameters", async () => {
        await clickAndNavigate("video", "/watch?pp=preview&v=8mAITcNt710");
        expectCapture("preview");
    });

    it.each([
        ["channel avatar", "#target [role=button]"],
        ["channel name", "#target .channel"],
    ])("allows the %s to navigate without capturing video data", async (_name, selector) => {
        await clickAndNavigate(selector, "/@channel");
        expect(logs).toEqual([]);
    });

    it.each([
        ["menu button", "#target button"],
        ["preview control", ".preview-control"],
        ["watch-page control", "#movie_player button"],
        ["area outside all cards", "#outside"],
    ])("ignores the %s, including diagnostic logs", async (_name, selector) => {
        await page.locator(selector).click();
        expect(logs).toEqual([]);
    });

    it("skips a preview whose original card is absent", async () => {
        await page.locator("#target").evaluate(element => element.remove());
        await clickAndNavigate("video", "/watch?pp=preview&v=8mAITcNt710");
        expect(logs).toEqual([]);
    });

    it("skips ambiguous cards with the same video ID", async () => {
        await page.locator("#target").evaluate(element => {
            const duplicate = element.cloneNode(true) as HTMLElement;
            duplicate.id = "duplicate";
            duplicate.querySelector("h3 span")!.textContent = "Different variant";
            element.after(duplicate);
        });
        await clickAndNavigate("video", "/watch?pp=preview&v=8mAITcNt710");
        expect(logs).toEqual([]);
    });

    it("skips a preview without a destination", async () => {
        await page.locator(".ytdVideoPreviewMediaContainerLink").evaluate(element => element.removeAttribute("href"));
        await page.locator("video").click();
        expect(logs).toEqual([]);
    });
});

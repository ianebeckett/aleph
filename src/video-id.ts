function getVideoId(link: HTMLAnchorElement): string | null {
    if (!link.hasAttribute("href")) return null;

    try {
        const url = new URL(link.href);
        return url.pathname === "/watch" ? url.searchParams.get("v") : null;
    } catch {
        return null;
    }
}

export { getVideoId }
export default getVideoId

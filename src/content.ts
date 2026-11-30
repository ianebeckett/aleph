import { getVideoId } from "./video-id";

document.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;

    // Ignore controls and channel avatars
    if (event.target.closest(
        "button, [role='button'], .ytLockupMetadataViewModelAvatar, .ytLockupMetadataViewModelMenuButton"
    )) return;

    const clickedLink = event.target.closest<HTMLAnchorElement>("a");
    if (clickedLink && !getVideoId(clickedLink)) return;

    const previewLink = event.target.closest<HTMLAnchorElement>(
        "a.ytdVideoPreviewMediaContainerLink"
    );
    let card = event.target.closest<HTMLElement>("ytd-rich-item-renderer");

    if (previewLink) {
        const videoId = getVideoId(previewLink);
        if (!videoId) return;

        // The shared preview overlay lives outside the card. Resolve its source
        // only on activation, using the ID rather than tracking query parameters.
        card = null;
        for (const titleLink of document.querySelectorAll<HTMLAnchorElement>(
            "ytd-rich-item-renderer a.ytLockupMetadataViewModelTitle"
        )) {
            if (getVideoId(titleLink) !== videoId) continue;

            const candidate = titleLink.closest<HTMLElement>("ytd-rich-item-renderer");
            // Multiple cards can show the same video with different metadata.
            if (card && card !== candidate) return;
            card = candidate;
        }
    }

    if (!card) return;

    const titleLink = card.querySelector<HTMLAnchorElement>("a.ytLockupMetadataViewModelTitle");
    if (!titleLink) return;

    const thumbnail = card.querySelector<HTMLImageElement>("a.ytLockupViewModelContentImage img");

    const videoUrl = previewLink?.href ?? titleLink.href;
    const thumbnailUrl = thumbnail?.currentSrc || thumbnail?.src;
    const title = titleLink?.textContent?.trim();

    console.log(previewLink ? "preview click" : "card click");
    console.log({ videoUrl, thumbnailUrl, title });
}, { capture: true });

/**
 * Draw the version at the bottom of the favicon, so the tab shows which version is running
 * @param version Version of the server, e.g. "1.5.0". Only the numbers are shown, the icon is too small for a suffix.
 */
export async function showVersionInFavicon(version : string) {
    const number = version.match(/^\d+(\.\d+)*/)?.[0];
    const link = document.querySelector<HTMLLinkElement>("link[rel='icon']");
    if (!number || !link) {
        return;
    }

    try {
        const res = await fetch("/icon.svg");
        if (!res.ok) {
            return;
        }
        const label = `<rect x="0" y="330" width="640" height="310" rx="70" fill="#0d1117"/>
<text x="320" y="582" text-anchor="middle" textLength="600" lengthAdjust="spacingAndGlyphs" font-family="Arial, Helvetica, sans-serif" font-weight="bold" font-size="290" fill="#ffffff">${number}</text>`;
        const svg = (await res.text()).replace("</svg>", label + "</svg>");
        link.href = "data:image/svg+xml," + encodeURIComponent(svg);
    } catch (e) {
        // Keep the default icon
        console.warn("Unable to show the version in the favicon", e);
    }
}

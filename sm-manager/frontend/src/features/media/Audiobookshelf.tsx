import { ExternalLink, Headphones, RotateCw } from "lucide-react";
import { useState } from "react";
import "./audiobookshelf.css";

/** Leave the original web player and its listening session mounted across ST routes. */
export function Audiobookshelf({ url, active }: { url: string; active: boolean }) {
  const [opened, setOpened] = useState(active);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  if (!opened) {
    if (active) setOpened(true);
    return null;
  }
  return (
    <section className="st-books-section" aria-label="Audiobookshelf" hidden={!active}>
      <header className="st-books-toolbar">
        <Headphones size={17} aria-hidden="true" />
        <h1>Audiobookshelf</h1>
        {loading && <span role="status">Loading…</span>}
        <button type="button" aria-label="Reload Audiobookshelf" title="Reload Audiobookshelf"
          onClick={() => {
            setLoading(true);
            setReload(value => value + 1);
          }}>
          <RotateCw size={15} aria-hidden="true" />
        </button>
        <a href={url} target="_blank" rel="noopener noreferrer"
          aria-label="Open Audiobookshelf in a new tab" title="Open Audiobookshelf in a new tab">
          <ExternalLink size={15} aria-hidden="true" />
          <span>Open in new tab</span>
        </a>
      </header>
      <iframe
        key={reload}
        src={url}
        title="Audiobookshelf"
        referrerPolicy="no-referrer"
        allow="autoplay; fullscreen"
        onLoad={() => setLoading(false)}
      />
    </section>
  );
}

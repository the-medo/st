import { useEffect, useRef, useState } from "react";

const slideDuration = 30_000;
type Slide = { id: string; src: string };

export function Gallery() {
  const [slide, setSlide] = useState<Slide | null>(null);
  const [message, setMessage] = useState("Loading photos…");
  const image = useRef<HTMLImageElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout>;
    let current: string | null = null;

    async function advance() {
      try {
        const url = "/api/asset/gallery/next" + (current ? "?previous=" + encodeURIComponent(current) : "");
        const response = await fetch(url, { signal, cache: "no-store" });
        if (!response.ok) throw new Error();
        const photo: { id: string; data?: string } | null = await response.json();
        if (signal.aborted) return;
        if (!photo) {
          current = null;
          setSlide(null);
          setMessage("Add photos to the Faceplate album in Immich.");
        } else if (photo.id !== current) {
          if (!photo.data) throw new Error();
          const next = new Image();
          next.src = "data:image/jpeg;base64," + photo.data;
          await next.decode();
          if (signal.aborted) return;
          if (image.current && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
            await image.current.animate([{ opacity: 1 }, { opacity: 0 }], {
              duration: 350, easing: "ease-in", fill: "forwards",
            }).finished;
          }
          if (signal.aborted) return;
          current = photo.id;
          setSlide({ id: current, src: next.src });
        }
      } catch {
        if (!signal.aborted && !current) setMessage("Immich is unavailable. Retrying shortly.");
      } finally {
        if (!signal.aborted) timer = setTimeout(advance, slideDuration);
      }
    }

    void advance();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);

  return (
    <section className="stage gallery" aria-label="Gallery">
      {slide
        ? <img key={slide.id} ref={image} src={slide.src} alt="Photo from the Faceplate album" />
        : <p role="status">{message}</p>}
      <button className="scene-controls-toggle" aria-label="Faceplate controls" popoverTarget="faceplate-toolbar" />
    </section>
  );
}

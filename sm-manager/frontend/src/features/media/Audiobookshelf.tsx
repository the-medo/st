import { useEffect, useRef, useState, useReducer, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import {
  Bookmark,
  BookmarkPlus,
  Check,
  ChevronDown,
  CloudCheck,
  CloudOff,
  ExternalLink,
  Headphones,
  ListMusic,
  Maximize2,
  Moon,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Search,
  X,
} from "lucide-react";
import { isWorkmode, withWorkmode } from "../../lib/workmode";
import { api, chapter, clock, cover, name, Reader, remaining, type Book, type Title } from "./books";
import "./audiobookshelf.css";

function Sheet({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector("[aria-current=true]")?.scrollIntoView({ block: "center" });
    return () => dialog.close();
  }, []);
  return (
    <dialog
      className="book-dialog"
      ref={ref}
      aria-label={title}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div>
        <header>
          <h2>{title}</h2>
          <button aria-label="Close dialog" onClick={close}>
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

const tabs = ["Listen now", "Library", "Series", "Authors", "Bookmarks"] as const;
type Panel = "Chapters" | "Bookmarks" | "Playback speed" | "Sleep timer" | "Now playing";
export function Audiobookshelf({ url, active }: { url: string; active: boolean }) {
  const [, draw] = useReducer((x) => x + 1, 0);
  const [player] = useState(() => new Reader(draw));
  const [items, setItems] = useState<Title[]>();
  const [picked, setPicked] = useState<Book>();
  const [opening, setOpening] = useState<string>();
  const [message, setMessage] = useState("");
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<(typeof tabs)[number]>("Listen now");
  const [panel, setPanel] = useState<Panel>();
  const [reload, retry] = useReducer((x) => x + 1, 0);
  const [marks, setMarks] = useState<Book[]>([]);
  const choice = useRef(0);
  const route = withWorkmode("/audiobookshelf", isWorkmode(useLocation().search));
  useEffect(() => player.mount(), [player]);
  useEffect(() => {
    if (!active) {
      setPanel(undefined);
      return;
    }
    let current = true;
    function refresh() {
      if (document.hidden) return;
      api<{ books: Title[] }>("library")
        .then(({ books }) => {
          if (!current) return;
          setItems(books);
          setMessage(books.length ? "" : "No audiobooks found.");
        })
        .catch(() => {
          if (current) setMessage("Couldn’t load your library. Check your connection.");
        });
    }
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      current = false;
      window.removeEventListener("focus", refresh);
    };
  }, [active, reload]);
  const book = player.book;
  const pos = player.position;
  const first = items?.find((i) => !i.place.finished) ?? items?.[0];
  const focus =
    book ?? (picked?.id === first?.id && picked?.place.updated === first?.place.updated ? picked : undefined);
  const hero = focus ?? first;
  const fresh =
    book &&
    !player.playing &&
    !player.failed &&
    items?.find((i) => i.id === book.id && i.place.updated > book.place.updated);
  const saved = fresh ? fresh.place.seconds : book ? pos : (hero?.place.seconds ?? 0);
  useEffect(() => {
    if (!active || !hero || focus) return;
    let live = true;
    api<Book>(hero.id)
      .then((result) => {
        if (!live) return;
        setPicked(result);
        setItems((rows) => rows?.map((t) => (t.id === result.id ? result : t)));
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [active, hero, focus]);
  useEffect(() => {
    if (!active || tab !== "Bookmarks") return;
    let live = true;
    api<{ books: Book[] }>("bookmarks")
      .then((r) => {
        if (live) setMarks(r.books);
      })
      .catch(() => {
        if (live) setMessage("Couldn’t open bookmarks.");
      });
    return () => {
      live = false;
    };
  }, [tab, active, book?.bookmarks]);
  async function pick(item: Title) {
    const n = ++choice.current;
    try {
      const result = await api<Book>(item.id);
      if (n !== choice.current) return;
      setMessage("");
      setDetail(result);
    } catch {
      setMessage("Couldn’t open that book. Try again.");
    }
  }
  const [detail, setDetail] = useState<Book>();
  const start = (id: string, at?: number) => {
    setDetail(undefined);
    setPanel(undefined);
    setOpening(id);
    void player.open(id, at);
  };
  const cur = book && chapter(book, pos);
  const at = focus && chapter(focus, saved);
  const percent = hero ? Math.round((saved / hero.duration) * 100) : 0;
  const loading = player.checking;
  const toggle = () => (book ? player.toggle() : hero && start(hero.id));
  const playing = player.playing;
  const playIcon = playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />;
  const transport = (
    <div className="bk-controls">
      <button aria-label="Back 10 seconds" disabled={loading} onClick={() => player.seek(pos - 10)}>
        <RotateCcw />
        <small>10</small>
      </button>
      <button aria-label={playing ? "Pause" : "Play"} disabled={loading} className="bk-play" onClick={toggle}>
        {playIcon}
      </button>
      <button aria-label="Forward 10 seconds" disabled={loading} onClick={() => player.seek(pos + 10)}>
        <RotateCw />
        <small>10</small>
      </button>
    </div>
  );
  const seek = book && (
    <div className="bk-seek">
      <span>{clock(pos)}</span>
      <input
        type="range"
        min={0}
        step={1}
        max={Math.ceil(book.duration)}
        value={Math.floor(pos)}
        aria-label="Book position"
        onChange={(e) => player.seek(Number(e.target.value))}
      />
      <span>−{clock(book.duration - pos)}</span>
    </div>
  );
  const tools = (
    <div className="bk-tools">
      <button aria-label="Playback speed" onClick={() => setPanel("Playback speed")}>
        {player.rate}×
      </button>
      <button aria-label="Add bookmark" onClick={() => void player.mark()}>
        <BookmarkPlus />
      </button>
      <button aria-label="Sleep timer" onClick={() => setPanel("Sleep timer")}>
        <Moon />
        {player.sleep ? player.sleep + "m" : ""}
      </button>
      <button aria-label="Chapters" onClick={() => setPanel("Chapters")}>
        <ListMusic />
      </button>
      <button aria-label="Bookmarks for this book" onClick={() => setPanel("Bookmarks")}>
        <Bookmark />
      </button>
    </div>
  );
  const status = (
    <span className={"bk-sync" + (player.failed ? " warning" : "")} role="status">
      {player.failed ? <CloudOff /> : <CloudCheck />}
      {fresh && !loading
        ? "Saved on Audiobookshelf"
        : player.status || (hero?.place.updated ? "Saved on Audiobookshelf" : "Ready to listen")}
    </span>
  );
  const needle = query.trim().toLowerCase();
  const results = (items ?? []).filter((i) =>
    [i.title, i.author, i.series, i.narrator].some((s) => s.toLowerCase().includes(needle)),
  );
  const highlights = results.filter(
    (item, index, all) =>
      item.id !== hero?.id &&
      all.findIndex((other) => other.title === item.title && other.author === item.author) === index,
  );
  const shelf = (list: Title[]) => (
    <div className="bk-grid">
      {list.map((i) => (
        <button key={i.id} onClick={() => void pick(i)}>
          <img alt="" loading="lazy" src={cover(i)} />
          <strong>{name(i)}</strong>
          <span>{i.author}</span>
          {i.place.seconds > 0 && <progress value={i.place.seconds} max={i.duration} />}
        </button>
      ))}
    </div>
  );
  const field = tab === "Authors" ? "author" : "series";
  const list = (target: Book, marks = false) => {
    const entries = marks
      ? target.bookmarks.map((m) => ({ start: m.time, title: m.title }))
      : target.chapters;
    return entries.length ? (
      entries.map((c, i) => (
        <button
          key={i}
          className="bk-row"
          aria-current={target.id === book?.id && !marks && c.start === cur?.start}
          onClick={() => {
            if (book?.id === target.id && playing) {
              player.seek(c.start);
              setPanel(undefined);
              setDetail(undefined);
            } else start(target.id, c.start);
          }}
        >
          {c.title || "Chapter " + (i + 1)}
          <time>{clock(c.start)}</time>
        </button>
      ))
    ) : (
      <p>No {marks ? "bookmarks" : "chapters"} yet.</p>
    );
  };
  const close = () => {
    setPanel(undefined);
    setDetail(undefined);
  };
  return (
    <>
      <section className="st-books-section" aria-label="Books" hidden={!active}>
        <div className="bk-scroll">
          <div className="bk-page">
            <header>
              <h1>Books</h1>
              {navigator.userAgent.includes("Android") && (
                <a aria-label="Open in S.T. Widgets" href="stwidgets://books">
                  <Headphones />
                </a>
              )}
              <label>
                <Search />
                <input
                  placeholder="Search"
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <a aria-label="Open Audiobookshelf" href={url} target="_blank" rel="noreferrer">
                <ExternalLink />
              </a>
            </header>
            <nav aria-label="Books views">
              {tabs.map((t) => (
                <button
                  key={t}
                  aria-pressed={tab === t && !needle}
                  onClick={() => {
                    setTab(t);
                    setQuery("");
                  }}
                >
                  {t}
                </button>
              ))}
            </nav>
            {message && (
              <p role="alert">
                {message}{" "}
                <button className="bk-link" onClick={retry}>
                  Retry
                </button>
              </p>
            )}
            {player.failed && (tab !== "Listen now" || needle) && (
              <div role="alert" className="bk-status">
                {player.status}
                {opening && (
                  <button className="bk-link" onClick={() => start(opening)}>
                    Retry
                  </button>
                )}
              </div>
            )}
            {!items && !message && <p>Opening your library…</p>}
            {needle ? (
              results.length ? (
                shelf(results)
              ) : (
                <p>No matching books.</p>
              )
            ) : tab === "Listen now" && hero ? (
              <>
                <div className="bk-hero">
                  <img className="bk-blur" alt="" src={cover(hero)} />
                  <button className="bk-art" aria-label="Book details" onClick={() => void pick(hero)}>
                    <img alt="" src={cover(hero)} />
                  </button>
                  <div className="bk-copy">
                    {status}
                    <h2>{name(hero)}</h2>
                    <p>
                      {hero.author}
                      {hero.narrator && <span> · Read by {hero.narrator}</span>}
                    </p>
                    <div className="bk-progress">
                      <strong>
                        {at ? (/^\d+$/.test(at.title) ? "Chapter " : "") + at.title : "Book progress"}
                      </strong>
                      <span>{percent}%</span>
                    </div>
                    <progress value={saved} max={hero.duration} />
                    <div className="bk-progress">
                      <span>{clock(saved)}</span>
                      <span>{remaining(hero.duration - saved)} left</span>
                    </div>
                  </div>
                  <div className="bk-actions">
                    <button className="bk-primary" disabled={loading} onClick={toggle}>
                      {playIcon}
                      {loading
                        ? "Checking…"
                        : playing
                          ? "Pause"
                          : hero.place.finished && !book
                            ? "Play again"
                            : saved
                              ? "Resume at " + clock(saved)
                              : "Play"}
                    </button>
                    {focus && (
                      <button onClick={() => setPanel("Chapters")}>
                        <ListMusic />
                        Chapters
                      </button>
                    )}
                  </div>
                </div>
                {!!highlights.length && (
                  <div className="bk-heading">
                    <h2>On your shelf</h2>
                    <button className="bk-link" onClick={() => setTab("Library")}>
                      View all ›
                    </button>
                  </div>
                )}
                {shelf(highlights.slice(0, 10))}
              </>
            ) : tab === "Authors" || tab === "Series" ? (
              [...new Set(results.map((i) => i[field] || "Other"))].sort().map((key) => (
                <div key={key}>
                  <h2>{key}</h2>
                  {shelf(results.filter((i) => (i[field] || "Other") === key))}
                </div>
              ))
            ) : tab === "Bookmarks" ? (
              marks.length ? (
                marks.map((i) => (
                  <div key={i.id}>
                    <h2>{name(i)}</h2>
                    {list(i, true)}
                  </div>
                ))
              ) : (
                <p>No bookmarks yet.</p>
              )
            ) : (
              shelf(results)
            )}
          </div>
        </div>
      </section>
      {book && (
        <aside className="book-bar" aria-label="Audiobook player">
          <Link
            to={route}
            onClick={() => {
              if (active) setPanel("Now playing");
            }}
          >
            <img alt="" src={cover(book)} />
            <div>
              <strong>{name(book)}</strong>
              <span>{player.failed ? player.status : cur?.title || book.author}</span>
            </div>
          </Link>
          <div>
            {transport}
            {seek}
          </div>
          <div className="bk-right">
            {tools}
            <button aria-label="Expand player" onClick={() => setPanel("Now playing")}>
              <Maximize2 />
            </button>
            <button
              aria-label="Close player"
              onClick={() => {
                setPicked(book);
                player.close();
                retry();
              }}
            >
              <X />
            </button>
          </div>
        </aside>
      )}
      {player.conflict && book ? (
        <Sheet title="Two saved positions" close={() => player.close()}>
          <p>Pick where to resume. Both positions have changed since the last sync.</p>
          <button className="bk-row" onClick={() => start(book.id, player.conflict!.remote.seconds)}>
            Audiobookshelf <time>{clock(player.conflict.remote.seconds)}</time>
          </button>
          <button className="bk-row" onClick={() => start(book.id, player.conflict!.local)}>
            This device <time>{clock(player.conflict.local)}</time>
          </button>
        </Sheet>
      ) : detail && active ? (
        <Sheet title={name(detail)} close={close}>
          <div className="bk-detail">
            <img src={cover(detail)} alt="" />
            <div>
              <strong>{detail.author}</strong>
              <p>{detail.narrator}</p>
              <p>
                {remaining(detail.duration)} · {detail.chapters.length} chapters
              </p>
            </div>
          </div>
          <button className="bk-primary" onClick={() => start(detail.id)} disabled={loading}>
            <Play />
            {detail.place.seconds && !detail.place.finished
              ? "Resume at " + clock(detail.place.seconds)
              : "Play"}
          </button>
          <h3>Chapters</h3>
          {list(detail)}
        </Sheet>
      ) : panel && focus ? (
        <Sheet title={panel} close={close}>
          {panel === "Chapters" || panel === "Bookmarks" ? (
            list(focus, panel === "Bookmarks")
          ) : panel === "Now playing" ? (
            <div className="bk-full">
              <img src={cover(focus)} alt="" />
              <h2>{name(focus)}</h2>
              <p>{cur?.title || focus.author}</p>
              {status}
              {seek}
              {transport}
              {tools}
              <button aria-label="Minimize" onClick={close}>
                <ChevronDown />
              </button>
            </div>
          ) : (
            (panel === "Playback speed"
              ? [0.75, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3]
              : [0, 10, 15, 20, 30, 45, 60]
            ).map((n) => (
              <button
                key={n}
                className="bk-row"
                onClick={() => {
                  if (panel === "Playback speed") player.speed(n);
                  else player.timerMinutes(n);
                  close();
                }}
              >
                {panel === "Playback speed" ? n + "×" : n ? n + " minutes" : "Off"}
                {(panel === "Playback speed" ? player.rate : player.sleep) === n && <Check />}
              </button>
            ))
          )}
        </Sheet>
      ) : null}
    </>
  );
}

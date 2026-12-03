import { useEffect, useRef, useState } from "react";
import type { Theme } from "./themes";

const clockFormat = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function ClockScene({ theme }: { theme: Theme }) {
  const host = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(() => new Date());
  const time = clockFormat.format(now);
  const [ready, setReady] = useState(false);
  const display = useRef<((theme: Theme, time: string) => void) | null>(null);
  const current = useRef({ theme, time });

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function tick() {
      clearTimeout(timer);
      if (document.hidden) return;
      const date = new Date();
      setNow(date);
      timer = setTimeout(tick, 60000 - (date.getTime() % 60000));
    }
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  useEffect(() => {
    current.current = { theme, time };
    display.current?.(theme, time);
  }, [theme, time]);

  useEffect(() => {
    const container = host.current!;
    let disposed = false;
    let cleanup = () => {};
    Promise.all([import("./scenes/room"), import("./scenes/digitalClock")])
      .then(([{ createRoom }, { createDigitalClock }]) => {
        if (disposed) return;
        const exhibit = createDigitalClock();
        cleanup = exhibit.dispose;
        const room = createRoom(container, exhibit);
        cleanup = () => {
          room.dispose();
          exhibit.dispose();
        };
        let finish: Theme | undefined;
        display.current = (next, value) => {
          if (finish !== next) {
            finish = next;
            room.setFinish(next.enclosure);
            exhibit.setFinish(next);
          }
          exhibit.setTime(value);
          room.render();
        };
        display.current(current.current.theme, current.current.time);
        setReady(true);
      })
      .catch(() => {
        if (!disposed) {
          cleanup();
          cleanup = () => {};
          display.current = null;
          setReady(false);
        }
      });
    return () => {
      disposed = true;
      display.current = null;
      cleanup();
    };
  }, []);

  return (
    <div className="scene" ref={host}>
      <time className={ready ? "clock-reading" : "clock-fallback"} dateTime={time}>
        {time}
      </time>
    </div>
  );
}

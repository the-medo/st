// Inserted before the archived release's first script only on the dedicated replay endpoint.
// Older house engines sample both Date.now() and new Date() for all animation and lighting.
(() => {
  const start = new URL(location.href).searchParams.get("at");
  if (parent === window || !start || !Number.isFinite(Number(start))) return;
  const realDate = Date;
  let epoch = Number(start) * 1000, anchor = performance.now(), running = false;
  const now = () => epoch + (running ? performance.now() - anchor : 0);
  window.Date = new Proxy(realDate, {
    construct(target, args, ctor) { return Reflect.construct(target, args.length ? args : [now()], ctor); },
    apply() { return new realDate(now()).toString(); },
    get(target, key, receiver) { return key === "now" ? now : Reflect.get(target, key, receiver); },
  });
  addEventListener("message", event => {
    const m = event.data;
    if (event.source !== parent || event.origin !== location.origin ||
        m?.protocol !== "st.faceplate.property.v1" || m.type !== "clock" ||
        typeof m.playing !== "boolean" || !Number.isFinite(m.epoch)) return;
    epoch = m.epoch * 1000;
    anchor = performance.now();
    running = m.playing;
  });
})();

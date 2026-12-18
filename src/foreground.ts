import { useEffect, useState, type DependencyList } from "react";

const retryEvent = "aihub-retry";
export function retryConnection() {
  window.dispatchEvent(new Event(retryEvent));
}

// One lifetime for each visible period. A restored page can receive both
// pageshow and visibilitychange. Neither should start a second polling loop.
export function whileVisible(start: () => () => void, restartOnNetwork = true) {
  let stop: (() => void) | undefined;
  const pause = () => { stop?.(); stop = undefined; };
  const sync = () => {
    if (document.visibilityState !== "visible") pause();
    else stop ??= start();
  };
  const restart = () => { pause(); sync(); };
  document.addEventListener("visibilitychange", sync);
  document.addEventListener("freeze", pause);
  document.addEventListener("resume", sync);
  window.addEventListener("pagehide", pause);
  window.addEventListener("pageshow", sync);
  if (restartOnNetwork) {
    window.addEventListener("online", restart);
    window.addEventListener(retryEvent, restart);
  }
  sync();
  return () => {
    document.removeEventListener("visibilitychange", sync);
    document.removeEventListener("freeze", pause);
    document.removeEventListener("resume", sync);
    window.removeEventListener("pagehide", pause);
    window.removeEventListener("pageshow", sync);
    window.removeEventListener("online", restart);
    window.removeEventListener(retryEvent, restart);
    pause();
  };
}

export function useVisibleEffect(start: () => void | (() => void), dependencies: DependencyList) {
  useEffect(() => whileVisible(() => start() ?? (() => {})), dependencies);
}

export function useConnectionPhase(unstable: boolean) {
  const [phase, setPhase] = useState<"quiet" | "retrying" | "failed">("quiet");
  useEffect(() => {
    if (!unstable) return;
    return whileVisible(() => {
      const soft = setTimeout(() => setPhase("retrying"), 3000);
      const hard = setTimeout(() => setPhase("failed"), 15000);
      return () => {
        clearTimeout(soft);
        clearTimeout(hard);
        setPhase("quiet");
      };
    }, false);
  }, [unstable]);
  return unstable ? phase : "quiet";
}

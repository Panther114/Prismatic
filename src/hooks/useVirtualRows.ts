import {useLayoutEffect, useState, type RefObject} from "react";

const OVERSCAN = 8;

/** Range of equally high rows that is on screen. `list` may sit below other content of the scroller. */
export function useVirtualRows(
  scroller: RefObject<HTMLElement | null>,
  list: RefObject<HTMLElement | null>,
  count: number,
  rowHeight: number,
) {
  const [range, setRange] = useState({start: 0, end: Math.min(count, 40)});
  useLayoutEffect(() => {
    const view = scroller.current;
    const rows = list.current;
    if (!view || !rows) return;
    const measure = () => {
      const top = view.getBoundingClientRect().top - rows.getBoundingClientRect().top;
      const start = Math.min(count, Math.max(0, Math.floor(top / rowHeight) - OVERSCAN));
      const end = Math.min(count, Math.max(start, Math.ceil((top + view.clientHeight) / rowHeight) + OVERSCAN));
      setRange((current) => (current.start === start && current.end === end ? current : {start, end}));
    };
    measure();
    view.addEventListener("scroll", measure, {passive: true});
    const observer = new ResizeObserver(measure);
    observer.observe(view);
    return () => {
      view.removeEventListener("scroll", measure);
      observer.disconnect();
    };
  }, [scroller, list, count, rowHeight]);
  const end = Math.min(count, range.end);
  const start = Math.min(end, range.start);
  return {start, end, before: start * rowHeight, after: (count - end) * rowHeight};
}

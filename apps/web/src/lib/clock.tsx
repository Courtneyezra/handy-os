import { createContext, useContext, useEffect, useState } from 'react';

/** Where a screen gets the time from. The real clock unless a test says otherwise. */
const ClockContext = createContext<() => Date>(() => new Date());
export const ClockProvider = ClockContext.Provider;

/** The clock itself, for a screen that needs the time at a moment of its own choosing. */
export const useClock = (): (() => Date) => useContext(ClockContext);

/** The time now, kept current: a countdown on screen moves without anything being fetched. */
export function useNow(everyMs = 30_000): Date {
  const clock = useContext(ClockContext);
  const [now, setNow] = useState(clock);
  useEffect(() => {
    const timer = setInterval(() => setNow(clock()), everyMs);
    return () => clearInterval(timer);
  }, [clock, everyMs]);
  return now;
}

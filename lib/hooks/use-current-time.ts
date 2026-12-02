"use client";

import { useEffect, useState } from "react";

export function useCurrentTime(latestDataAt: number): number {
  const [currentTime, setCurrentTime] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setCurrentTime(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  return Math.max(currentTime, latestDataAt);
}

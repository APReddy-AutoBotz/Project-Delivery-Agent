import { useEffect, useState } from "react";

export function useExpiryClock(deadlines: number[]) {
  const [expiryVersion, setExpiryVersion] = useState(0);
  const renderedAt = Date.now();
  const nextExpiry = Math.min(...deadlines.filter((deadline) => deadline > renderedAt));
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const timer = window.setTimeout(() => setExpiryVersion((version) => version + 1),
      Math.min(2_147_483_647, Math.max(0, nextExpiry - Date.now())));
    return () => window.clearTimeout(timer);
  }, [nextExpiry, expiryVersion]);
  return renderedAt;
}

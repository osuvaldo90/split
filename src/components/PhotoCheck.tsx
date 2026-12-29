import { useEffect, useRef } from "react";
import type { PhotoCheckBox } from "../lib/useReceiptScan";

// The quick Cloudflare check before a receipt photo is uploaded (see
// lib/turnstile.ts). Usually nothing shows. The box is for the few people who
// are asked to do something, on whichever tab they are.
export default function PhotoCheck({ containerRef, needsHost }: PhotoCheckBox) {
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The photo buttons can be further down
    if (needsHost) boxRef.current?.scrollIntoView({ block: "center" });
  }, [needsHost]);

  return (
    <div
      ref={boxRef}
      data-testid="photo-check"
      className={
        needsHost
          ? // Cloudflare's box is at least 300px wide, also on a 320px phone
            "mx-2 min-[360px]:mx-4 mt-4 min-[360px]:px-3 py-4 text-center bg-blue-50 border border-blue-100 rounded-lg"
          : undefined
      }
    >
      {needsHost && (
        <p role="alert" className="mb-3 px-3 font-medium text-gray-900">
          Quick check before uploading
        </p>
      )}
      <div ref={containerRef} />
    </div>
  );
}

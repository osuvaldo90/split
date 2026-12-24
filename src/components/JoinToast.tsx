import { useEffect, useState } from "react";

interface JoinToastProps {
  name: string;
  onDismiss: () => void;
}

export default function JoinToast({ name, onDismiss }: JoinToastProps) {
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    // Trigger animation on mount
    requestAnimationFrame(() => setIsVisible(true));

    // Auto-dismiss after 3 seconds
    const timer = setTimeout(() => {
      setIsVisible(false);
      // Wait for fade out animation before calling onDismiss
      setTimeout(onDismiss, 300);
    }, 3000);

    return () => clearTimeout(timer);
  }, [onDismiss]);

  return (
    <div
      className={`fixed top-14 left-1/2 w-max -translate-x-1/2 z-50 transition-all duration-300 ${
        isVisible ? "opacity-100 translate-y-0" : "opacity-0 -translate-y-2"
      }`}
    >
      <div className="flex gap-1 max-w-[calc(100vw-2rem)] bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-100 px-4 py-2 rounded-full text-sm shadow-sm">
        <span className="font-medium truncate" title={name}>
          {name}
        </span>
        <span className="shrink-0">joined</span>
      </div>
    </div>
  );
}

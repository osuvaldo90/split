import { useSpotPicker } from "../lib/useSpotPicker";

interface SpotPickerProps {
  picker: ReturnType<typeof useSpotPicker>;
  // What the joiner has in the name field
  name: string;
}

// On the join forms: the people the host added who haven't joined yet, so the
// joiner can take their spot even if the host spelled their name differently.
export default function SpotPicker({ picker, name }: SpotPickerProps) {
  const { spots, selectedSpot, hostName, toggleSpot } = picker;
  if (spots.length === 0) return null;

  const joinName = name.trim();

  return (
    <div className="space-y-2 text-left" data-testid="spot-picker">
      <p className="text-sm text-gray-700 dark:text-gray-200 break-words">
        Did {hostName ?? "the host"} already add you? Tap your name.
      </p>
      <div className="flex flex-wrap gap-2">
        {spots.map((spot) => {
          const isSelected = spot._id === selectedSpot?._id;
          return (
            <button
              key={spot._id}
              onClick={() => toggleSpot(spot)}
              aria-pressed={isSelected}
              title={spot.name}
              className={`max-w-full min-h-[44px] px-4 py-2 border rounded-full font-medium truncate transition-colors ${
                isSelected
                  ? "bg-blue-500 dark:bg-blue-600 border-blue-500 text-white"
                  : "bg-white dark:bg-gray-900 border-gray-300 dark:border-gray-500 text-gray-700 dark:text-gray-200 hover:border-gray-400"
              }`}
            >
              {spot.name}
            </button>
          );
        })}
      </div>
      {selectedSpot && (
        <p className="text-sm text-gray-600 dark:text-gray-300 break-words">
          You'll take <span className="font-semibold">{selectedSpot.name}</span>
          's spot, with any items claimed for it
          {joinName && joinName !== selectedSpot.name && (
            <>
              , and show up as <span className="font-semibold">{joinName}</span>
            </>
          )}
          .
        </p>
      )}
    </div>
  );
}
